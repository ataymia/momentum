import { arizonaDateKey, isValidCalendarDateKey } from "./date-time";
import type { InventoryLot, Order, WorkspaceData } from "./types";
import { orderAcceptsProduct, orderCasesForProduct, orderLinesFor, productsEquivalent } from "./order-lines";

export const INVENTORY_LEDGER_STORAGE_KEY="momentum-inventory-ledger-v1";
export const LOW_STOCK_MANAGER_APPROVAL_THRESHOLD_CASES=50;
export const WAREHOUSE_REORDER_THRESHOLD_CASES=500;
export type InventoryNodeType="Warehouse"|"Bin"|"Vehicle"|"Employee custody"|"Customer"|"Quality hold"|"Disposed"|"External";
export type InventoryNode={id:string;name:string;type:InventoryNodeType;active:boolean;userId?:string;accountId?:string};
export type MovementType="Receipt"|"Transfer"|"Allocation"|"Release"|"Delivery"|"Return"|"Sample"|"Damage"|"Shrink"|"Adjustment"|"Disposal";
export type InventoryMovement={id:string;lotId:string;product:string;quantity:number;type:MovementType;fromNodeId?:string;toNodeId?:string;relatedOrderId?:string;reason:string;at:string;actorId:string;correctionRequestId?:string};
export type InventoryReservation={id:string;orderId:string;lotId:string;quantity:number;status:"Active"|"Released"|"Fulfilled";createdAt:string;createdBy:string;releasedAt?:string;fulfilledAt?:string};
export type InventoryCount={id:string;nodeId:string;lotId:string;countedQty:number;systemQty:number;variance:number;countedAt:string;countedBy:string;status:"Open"|"Reconciled";reason?:string;reconciledAt?:string;reconciledBy?:string;adjustmentMovementId?:string};
export type InventoryLedgerState={version:1;nodes:InventoryNode[];movements:InventoryMovement[];reservations:InventoryReservation[];counts:InventoryCount[]};

export const warehouseNodeId="node-warehouse-main";
export const holdNodeId="node-quality-hold";
export const disposedNodeId="node-disposed";
const externalNodeId="node-external";
const positiveFiniteQuantity=(value:number)=>Number.isFinite(value)&&value>0;
const nonnegativeFiniteQuantity=(value:number)=>Number.isFinite(value)&&value>=0;
const validTimestamp=(value?:string)=>Boolean(value&&(isValidCalendarDateKey(value)||!Number.isNaN(new Date(value).getTime())));
const movementTypes=new Set<MovementType>(["Receipt","Transfer","Allocation","Release","Delivery","Return","Sample","Damage","Shrink","Adjustment","Disposal"]);
const reservationStatuses=new Set<InventoryReservation["status"]>(["Active","Released","Fulfilled"]);
const countStatuses=new Set<InventoryCount["status"]>(["Open","Reconciled"]);
const uniqueById=<T extends {id:string}>(records:T[])=>{const seen=new Set<string>();return records.filter((record)=>Boolean(record?.id)&&!seen.has(record.id)&&(seen.add(record.id),true));};

export function createInventoryLedgerSeed(data:WorkspaceData):InventoryLedgerState{
  const nodes:InventoryNode[]=[
    {id:warehouseNodeId,name:"Phoenix warehouse",type:"Warehouse",active:true},
    {id:holdNodeId,name:"Quality hold",type:"Quality hold",active:true},
    {id:disposedNodeId,name:"Disposed / written off",type:"Disposed",active:true},
    {id:externalNodeId,name:"Outside source",type:"External",active:true},
    ...data.users.filter((user)=>user.role!=="Customer").map((user)=>({id:`node-user-${user.id}`,name:`${user.name} custody`,type:"Employee custody" as const,active:true,userId:user.id})),
    ...data.accounts.map((account)=>({id:`node-account-${account.id}`,name:`${account.locationName??account.name} customer location`,type:"Customer" as const,active:true,accountId:account.id})),
  ];
  const movements:InventoryMovement[]=data.inventory.flatMap((lot):InventoryMovement[]=>{
    if(lot.status==="Quality hold")return[{id:`opening-${lot.id}`,lotId:lot.id,product:lot.product,quantity:lot.onHand,type:"Receipt",fromNodeId:externalNodeId,toNodeId:holdNodeId,reason:"Opening demo balance on quality hold",at:lot.receivedAt,actorId:"system"}];
    return[{id:`opening-${lot.id}`,lotId:lot.id,product:lot.product,quantity:lot.onHand,type:"Receipt",fromNodeId:externalNodeId,toNodeId:warehouseNodeId,reason:"Opening demo warehouse balance",at:lot.receivedAt,actorId:"system"}];
  }).filter((movement)=>positiveFiniteQuantity(movement.quantity)&&validTimestamp(movement.at));
  return{version:1,nodes,movements,reservations:[],counts:[]};
}
export function normalizeInventoryLedger(input:unknown,data:WorkspaceData):InventoryLedgerState{
  const seed=createInventoryLedgerSeed(data);
  if(!input||typeof input!=="object")return seed;
  const state=input as Partial<InventoryLedgerState>;
  const seedNodeIds=new Set(seed.nodes.map((node)=>node.id));
  // Preserve recorded custody nodes while scoped order/account data is still loading.
  // Otherwise normalizing on a driver session can permanently erase valid movements.
  const nodeTypes=new Set<InventoryNodeType>(["Warehouse","Bin","Vehicle","Employee custody","Customer","Quality hold","Disposed","External"]);
  const storedNodes=uniqueById((Array.isArray(state.nodes)?state.nodes:[]).filter((node):node is InventoryNode=>Boolean(node?.id&&node.name?.trim()&&nodeTypes.has(node.type)&&typeof node.active==="boolean")));
  const storedNodeById=new Map(storedNodes.map((node)=>[node.id,node]));
  const nodes=[
    ...seed.nodes.map((node)=>{const stored=storedNodeById.get(node.id);return stored?{...node,active:stored.active}:node;}),
    ...storedNodes.filter((node)=>!seedNodeIds.has(node.id)),
  ];
  const nodeById=new Map(nodes.map((node)=>[node.id,node]));
  const lotByIdMap=new Map(data.inventory.map((lot)=>[lot.id,lot]));
  const orderById=new Map(data.orders.map((order)=>[order.id,order]));
  const storedMovements=uniqueById((Array.isArray(state.movements)?state.movements:[]).filter((movement):movement is InventoryMovement=>{
    if(!movement?.id||movement.id.startsWith("opening-")||!positiveFiniteQuantity(movement.quantity)||!movementTypes.has(movement.type)||!movement.reason?.trim()||!movement.actorId||!validTimestamp(movement.at))return false;
    const lot=lotByIdMap.get(movement.lotId);
    if(!movement.lotId||typeof movement.product!=="string"||!movement.product.trim()||lot&&!productsEquivalent(movement.product,lot.product))return false;
    const from=movement.fromNodeId?nodeById.get(movement.fromNodeId):undefined;const to=movement.toNodeId?nodeById.get(movement.toNodeId):undefined;
    if(movement.fromNodeId&&!from||movement.toNodeId&&!to||movement.fromNodeId&&movement.fromNodeId===movement.toNodeId)return false;
    if(movement.type==="Adjustment"){if(Boolean(movement.fromNodeId)===Boolean(movement.toNodeId))return false;}else if(!from||!to)return false;
    const order=movement.relatedOrderId?orderById.get(movement.relatedOrderId):undefined;
    if(order&&!orderAcceptsProduct(order,movement.product))return false;
    if(movement.type==="Receipt"&&(from?.type!=="External"||!["Warehouse","Quality hold"].includes(to?.type??"")))return false;
    if(movement.type==="Delivery"){
      if(!movement.relatedOrderId||to?.type!=="Customer"||order&&to.id!==`node-account-${order.accountId}`||["Customer","External","Quality hold","Disposed"].includes(from?.type??""))return false;
    }
    if(movement.type==="Return"&&order&&(from?.id!==`node-account-${order.accountId}`||!["Warehouse","Quality hold"].includes(to?.type??"")))return false;
    if(["Damage","Shrink"].includes(movement.type)&&!["Quality hold","Disposed"].includes(to?.type??""))return false;
    if(movement.type==="Disposal"&&to?.type!=="Disposed")return false;
    return true;
  }));
  // A persisted opening receipt is the provenance for its lot. Keep the
  // normal seed quantity exactly once; do not replace it with a conflicting row.
  const openingReceipts=new Map((Array.isArray(state.movements)?state.movements:[]).filter(m=>m?.id?.startsWith("opening-")).map(m=>[m.id,m]));
  const openingMovements=seed.movements.map(m=>{
    const saved=openingReceipts.get(m.id);
    return saved&&saved.lotId===m.lotId&&saved.product===m.product&&saved.quantity===m.quantity&&
      saved.type==="Receipt"&&saved.fromNodeId===m.fromNodeId&&saved.toNodeId===m.toNodeId&&
      saved.actorId&&saved.reason?.trim()&&validTimestamp(saved.at)?saved:m;
  });
  const movements=[...openingMovements,...storedMovements];
  const movementById=new Map(movements.map((movement)=>[movement.id,movement]));

  const reservations:InventoryReservation[]=[];const reservedByOrder=new Map<string,number>();
  for(const reservation of uniqueById((Array.isArray(state.reservations)?state.reservations:[]).filter((item):item is InventoryReservation=>Boolean(item?.id)))){
    const order=orderById.get(reservation.orderId);const lot=lotByIdMap.get(reservation.lotId);
    if(!reservation.orderId||!reservation.lotId||order&&lot&&!orderAcceptsProduct(order,lot.product)||!positiveFiniteQuantity(reservation.quantity)||order&&reservation.status==="Active"&&reservation.quantity>order.cases||!reservationStatuses.has(reservation.status)||!reservation.createdBy||!validTimestamp(reservation.createdAt))continue;
    if(reservation.status==="Released"&&(!reservation.releasedAt||!validTimestamp(reservation.releasedAt)))continue;
    if(reservation.status==="Fulfilled"&&(!reservation.fulfilledAt||!validTimestamp(reservation.fulfilledAt)))continue;
    if(reservation.status==="Active"&&order){const used=reservedByOrder.get(order.id)??0;if(used+reservation.quantity>order.cases+0.005)continue;reservedByOrder.set(order.id,used+reservation.quantity);}
    reservations.push(reservation);
  }

  const counts=uniqueById((Array.isArray(state.counts)?state.counts:[]).filter((count):count is InventoryCount=>{
    if(!count?.id||!nodeById.has(count.nodeId)||nodeById.get(count.nodeId)?.type==="External"||!lotByIdMap.has(count.lotId)||!nonnegativeFiniteQuantity(count.countedQty)||!nonnegativeFiniteQuantity(count.systemQty)||!Number.isFinite(count.variance)||Math.abs(count.variance-(count.countedQty-count.systemQty))>=0.005||!countStatuses.has(count.status)||!count.countedBy||!validTimestamp(count.countedAt))return false;
    if(count.status==="Reconciled"&&(!count.reason?.trim()||!count.reconciledAt||!count.reconciledBy||!validTimestamp(count.reconciledAt)))return false;
    if(count.status==="Reconciled"&&Math.abs(count.variance)>=0.005){const adjustment=count.adjustmentMovementId?movementById.get(count.adjustmentMovementId):undefined;if(!adjustment||adjustment.type!=="Adjustment"||adjustment.lotId!==count.lotId||adjustment.quantity!==Math.abs(count.variance)||![adjustment.fromNodeId,adjustment.toNodeId].includes(count.nodeId))return false;}
    return true;
  }));
  return{version:1,nodes,movements,reservations,counts};
}
export function nodeLotBalance(state:InventoryLedgerState,nodeId:string,lotId:string){return state.movements.filter((movement)=>movement.lotId===lotId&&positiveFiniteQuantity(movement.quantity)).reduce((balance,movement)=>balance+(movement.toNodeId===nodeId?movement.quantity:0)-(movement.fromNodeId===nodeId?movement.quantity:0),0);}
export function lotBalances(state:InventoryLedgerState,lotId:string){return state.nodes.map((node)=>({node,balance:nodeLotBalance(state,node.id,lotId)})).filter((item)=>item.balance!==0);}
export function lotSystemQuantity(state:InventoryLedgerState,lotId:string){return state.nodes.filter((node)=>node.type!=="External").reduce((sum,node)=>sum+nodeLotBalance(state,node.id,lotId),0);}
export function reservedQuantity(state:InventoryLedgerState,lotId:string){return state.reservations.filter((reservation)=>reservation.lotId===lotId&&reservation.status==="Active"&&positiveFiniteQuantity(reservation.quantity)).reduce((sum,item)=>sum+item.quantity,0);}
export function activeReservedForOrder(state:InventoryLedgerState,orderId:string,lotId?:string){return state.reservations.filter((reservation)=>reservation.orderId===orderId&&reservation.status==="Active"&&positiveFiniteQuantity(reservation.quantity)&&(!lotId||reservation.lotId===lotId)).reduce((sum,item)=>sum+item.quantity,0);}
export function fulfilledForOrder(state:InventoryLedgerState,orderId:string){return state.reservations.filter((reservation)=>reservation.orderId===orderId&&reservation.status==="Fulfilled"&&positiveFiniteQuantity(reservation.quantity)).reduce((sum,item)=>sum+item.quantity,0);}
/** Conservative sell-through gate. Best-by is not a legal expiration rule; undated,
 * malformed or past-date lots need Operations quality review before automatic allocation.
 */
export function lotEligibleForAutomaticAllocation(
 lot:Pick<InventoryLot,"status"|"bestBy">,dateKey=arizonaDateKey(),
):boolean{
 return lot.status!=="Quality hold"&&isValidCalendarDateKey(lot.bestBy)&&
  isValidCalendarDateKey(dateKey)&&lot.bestBy>=dateKey;
}
export function warehouseAvailable(state:InventoryLedgerState,lotId:string){return Math.max(0,nodeLotBalance(state,warehouseNodeId,lotId)-reservedQuantity(state,lotId));}
export function productAvailableSellableCases(state:InventoryLedgerState,data:WorkspaceData,product:string){return data.inventory.filter((lot)=>productsEquivalent(lot.product,product)&&lotEligibleForAutomaticAllocation(lot)).reduce((sum,lot)=>sum+warehouseAvailable(state,lot.id),0);}
export function productInventoryStatus(state:InventoryLedgerState,data:WorkspaceData,product:string){const available=productAvailableSellableCases(state,data,product);return{product,available,requiresManagerApproval:available<LOW_STOCK_MANAGER_APPROVAL_THRESHOLD_CASES,reorderNeeded:available<WAREHOUSE_REORDER_THRESHOLD_CASES};}
export function inventoryProductStatuses(state:InventoryLedgerState,data:WorkspaceData){return [...new Set(data.inventory.map((lot)=>lot.product))].sort().map((product)=>productInventoryStatus(state,data,product));}

export function activeReservedForOrderProduct(state:InventoryLedgerState,data:WorkspaceData,orderId:string,product:string){
  const lotIds=new Set(data.inventory.filter((lot)=>productsEquivalent(lot.product,product)).map((lot)=>lot.id));
  return state.reservations.filter((reservation)=>reservation.orderId===orderId&&reservation.status==="Active"&&lotIds.has(reservation.lotId)).reduce((sum,item)=>sum+item.quantity,0);
}
export function reservationCanCreate(state:InventoryLedgerState,data:WorkspaceData,orderId:string,lotId:string,quantity:number){
  if(!positiveFiniteQuantity(quantity))return false;
  const order=data.orders.find((item)=>item.id===orderId);const lot=data.inventory.find((item)=>item.id===lotId);
  if(!order||!lot||!["Approved","Allocated"].includes(order.status)||!positiveFiniteQuantity(order.cases)||!lotEligibleForAutomaticAllocation(lot))return false;
  const allowedForProduct=orderCasesForProduct(order,lot.product);if(allowedForProduct<=0)return false;
  if(activeReservedForOrderProduct(state,data,orderId,lot.product)+quantity>allowedForProduct)return false;
  if(quantity>warehouseAvailable(state,lotId))return false;
  return true;
}

export function movementCanPost(state:InventoryLedgerState,input:{lotId:string;quantity:number;type:MovementType;fromNodeId?:string;toNodeId?:string;relatedOrderId?:string}){
  if(!positiveFiniteQuantity(input.quantity)||!movementTypes.has(input.type))return false;if(!input.fromNodeId&&!input.toNodeId)return false;if(input.fromNodeId&&input.fromNodeId===input.toNodeId)return false;
  const fromNode=input.fromNodeId?state.nodes.find((node)=>node.id===input.fromNodeId):undefined;const toNode=input.toNodeId?state.nodes.find((node)=>node.id===input.toNodeId):undefined;
  if(input.fromNodeId&&!fromNode)return false;if(input.toNodeId&&!toNode)return false;
  if(input.type!=="Adjustment"&&input.fromNodeId&&fromNode?.type!=="External"){
    const balance=nodeLotBalance(state,input.fromNodeId,input.lotId);if(balance<input.quantity)return false;
    if(input.fromNodeId===warehouseNodeId){const totalReserved=reservedQuantity(state,input.lotId);const thisOrderReserved=input.relatedOrderId?activeReservedForOrder(state,input.relatedOrderId,input.lotId):0;const protectedForOtherOrders=Math.max(0,totalReserved-thisOrderReserved);if(balance-protectedForOtherOrders<input.quantity)return false;}
  }
  return true;
}

export function orderDeliveryQuantity(state:InventoryLedgerState,orderId:string){
  const relevant=state.movements.filter(m=>m.relatedOrderId===orderId&&positiveFiniteQuantity(m.quantity));
  const gross=relevant.filter(m=>m.type==="Delivery").reduce((sum,m)=>sum+m.quantity,0);
  const correctedReturns=relevant.filter(m=>m.type==="Return"&&Boolean(m.correctionRequestId))
    .reduce((sum,m)=>sum+m.quantity,0);
  return Math.max(0,gross-correctedReturns);
}
export function orderLotWarehouseNetOutbound(state:InventoryLedgerState,orderId:string,lotId:string){return Math.max(0,state.movements.filter((movement)=>movement.relatedOrderId===orderId&&movement.lotId===lotId&&positiveFiniteQuantity(movement.quantity)).reduce((sum,movement)=>sum+(movement.fromNodeId===warehouseNodeId?movement.quantity:0)-(movement.toNodeId===warehouseNodeId?movement.quantity:0),0));}
export function orderOutboundQuantity(state:InventoryLedgerState,orderId:string){const lots=[...new Set(state.movements.filter((movement)=>movement.relatedOrderId===orderId).map((movement)=>movement.lotId))];return lots.reduce((sum,lotId)=>sum+orderLotWarehouseNetOutbound(state,orderId,lotId),0);}
export function orderCanAdvanceInventory(state:InventoryLedgerState,order:Order,nextStatus:"Allocated"|"Out for delivery"|"Delivered"){
  if(!positiveFiniteQuantity(order.cases))return false;
  if(nextStatus==="Allocated")return activeReservedForOrder(state,order.id)>=order.cases;
  if(nextStatus==="Out for delivery")return activeReservedForOrder(state,order.id)+fulfilledForOrder(state,order.id)>=order.cases&&orderOutboundQuantity(state,order.id)>=order.cases;
  return orderDeliveryQuantity(state,order.id)>=order.cases;
}
export function lotById(data:WorkspaceData,lotId:string):InventoryLot|undefined{return data.inventory.find((lot)=>lot.id===lotId);}


/** Build a delivery posting only from actual, order-linked transfers into this driver.
 * Active reservations are planning records, not proof that the cases were loaded.
 * The same evidence also permits safe completion when reservations are missing.
 */
export type DeliveryPostingPlan =
  | { ok:true; movements:Array<{lotId:string;quantity:number}> }
  | { ok:false; message:string };

export function planDriverDeliveryPosting(
  ledger:InventoryLedgerState,
  data:WorkspaceData,
  order:Order,
  driverId:string,
):DeliveryPostingPlan {
  const driverNodeId=`node-user-${driverId}`;
  const customerNodeId=`node-account-${order.accountId}`;
  if(!ledger.nodes.some((node)=>node.id===driverNodeId&&node.type==="Employee custody")||
     !ledger.nodes.some((node)=>node.id===customerNodeId&&node.type==="Customer"))
    return {ok:false,message:"The driver's or customer's inventory location is missing. Ask Operations to review the stock ledger."};

  const loads=ledger.movements.filter((movement)=>
    movement.relatedOrderId===order.id&&movement.type==="Transfer"&&
    movement.fromNodeId===warehouseNodeId&&movement.toNodeId===driverNodeId);
  if(!loads.length)
    return {ok:false,message:"No recorded load into this driver's custody was found. Ask Operations to reconcile this order before completing it."};

  const delivered=ledger.movements.filter((movement)=>movement.relatedOrderId===order.id&&movement.type==="Delivery");
  if(delivered.some((movement)=>movement.fromNodeId!==driverNodeId||movement.toNodeId!==customerNodeId))
    return {ok:false,message:"This order has a delivery recorded under a different location or driver. Operations must reconcile it."};

  const byLot=new Map<string,{loaded:number;delivered:number}>();
  for(const movement of loads){
    const entry=byLot.get(movement.lotId)??{loaded:0,delivered:0};
    entry.loaded+=movement.quantity;byLot.set(movement.lotId,entry);
  }
  for(const movement of delivered){
    const entry=byLot.get(movement.lotId);
    if(!entry)return {ok:false,message:"The delivery record does not match the recorded driver load. Operations must reconcile it."};
    entry.delivered+=movement.quantity;
  }
  const lotByIdMap=new Map(data.inventory.map((lot)=>[lot.id,lot]));
  const expectedProducts=[...new Set(orderLinesFor(order).map((line)=>line.product))];
  for(const [lotId,quantity] of byLot){
    const lot=lotByIdMap.get(lotId);
    if(!lot)return {ok:false,message:"A loaded inventory lot is unavailable. Ask Operations to verify the lot record."};
    if(quantity.delivered>quantity.loaded||
      !expectedProducts.some((product)=>productsEquivalent(lot.product,product)))
      return {ok:false,message:"The recorded delivery quantities or SKUs do not match the loaded stock. Operations must review them."};
  }
  for(const product of expectedProducts){
    const required=orderCasesForProduct(order,product);
    let loaded=0;
    for(const [lotId,quantities] of byLot)
      if(productsEquivalent(lotByIdMap.get(lotId)!.product,product))loaded+=quantities.loaded;
    if(loaded!==required)
      return {ok:false,message:`The driver load is missing or has extra cases for ${product} (${loaded} loaded, ${required} ordered). Ask Operations to reconcile it.`};
  }
  const planned:Array<{lotId:string;quantity:number}>=[];
  let working=ledger;
  for(const [lotId,quantity] of byLot){
    const remaining=quantity.loaded-quantity.delivered;
    if(remaining===0)continue;
    const candidate={lotId,quantity:remaining,type:"Delivery" as const,fromNodeId:driverNodeId,toNodeId:customerNodeId,relatedOrderId:order.id};
    if(!movementCanPost(working,candidate))
      return {ok:false,message:"The driver's remaining stock balance does not cover this order. Ask Operations to reconcile driver custody."};
    planned.push({lotId,quantity:remaining});
    working={...working,movements:[{
      id:`preview-${order.id}-${lotId}`,lotId,product:lotByIdMap.get(lotId)!.product,
      quantity:remaining,type:"Delivery",fromNodeId:driverNodeId,toNodeId:customerNodeId,
      relatedOrderId:order.id,reason:"Delivery posting check",at:new Date().toISOString(),actorId:driverId,
    },...working.movements]};
  }
  if(delivered.reduce((total,movement)=>total+movement.quantity,0)+planned.reduce((total,movement)=>total+movement.quantity,0)!==order.cases)
    return {ok:false,message:"The recorded load does not cover the full order. Ask Operations to review the case quantities."};
  return {ok:true,movements:planned};
}

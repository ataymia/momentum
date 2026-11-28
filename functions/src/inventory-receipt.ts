/* eslint-disable max-len,comma-spacing,key-spacing,indent,object-curly-spacing,curly,brace-style,keyword-spacing,arrow-parens,space-before-blocks,operator-linebreak,one-var */
import {createHash,randomUUID} from "node:crypto";
import {getFirestore} from "firebase-admin/firestore";
import {catalog} from "./trusted-order-intake";
import {phoenixDateKey} from "./inventory-lot-quality";

type Row=Record<string,unknown>;
const row=(value:unknown):value is Row=>Boolean(value&&typeof value==="object"&&!Array.isArray(value));
const text=(value:unknown)=>typeof value==="string"?value.trim():"";
const date=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&
 Number.isFinite(Date.parse(value+"T00:00:00.000Z"))&&new Date(value+"T00:00:00.000Z").toISOString().slice(0,10)===value;
const rows=(value:unknown):Row[]=>{
 if(value===undefined)return[];
 if(!Array.isArray(value)||value.some(x=>!row(x)))throw new InventoryReceiptError(409,"Inventory register requires reconciliation.");
 return value;
};
const paths={
 base:"domains/workspace/fields/inventory",
 lots:"domains/commercial/fields/inventoryLots",
 movements:"domains/inventoryLedger/fields/movements",
 nodes:"domains/inventoryLedger/fields/nodes",
 locks:"domains/periodLocks/fields/locks",
 meta:"platform/meta",
};
/** Safe error returned by the existing Quick Add receipt operation. */
export class InventoryReceiptError extends Error{
 /** @param {number} status HTTP status.
  * @param {string} message Operator feedback. */
 constructor(public readonly status:number,message:string){super(message);}
}
/** Append normal catalog lots and opening receipts in one authorized transaction.
 * @param {string} actor Signed-in employee UID.
 * @param {unknown} raw Existing Quick Add inventory fields.
 * @return {Promise<{lots:Row[];replayed:boolean}>} Confirmed original receipt records.
 */
export async function receiveInventoryLots(actor:string,raw:unknown):Promise<{lots:Row[];replayed:boolean}>{
 if(!/^[A-Za-z0-9_-]{1,128}$/.test(actor)||!row(raw)||Object.keys(raw).some(k=>!["lots"].includes(k))||
    !Array.isArray(raw.lots)||raw.lots.length<1||raw.lots.length>20)
  throw new InventoryReceiptError(400,"Choose 1 to 20 valid inventory lots.");
 const day=phoenixDateKey();
 const codes=new Set<string>();
 const lots=raw.lots.map(value=>{
  if(!row(value)||Object.keys(value).some(k=>!["product","lotCode","receivedAt","bestBy","location","cases"].includes(k)))
   throw new InventoryReceiptError(400,"Invalid inventory receipt fields.");
  const sku=catalog.find(item=>item.description===text(value.product));
  const lotCode=text(value.lotCode),normalized=lotCode.toLowerCase();
  const receivedAt=text(value.receivedAt),bestBy=text(value.bestBy),location=text(value.location),cases=value.cases;
  if(!sku||!lotCode||lotCode.length>120||codes.has(normalized)||!date(receivedAt)||!date(bestBy)||
   receivedAt>day||bestBy<receivedAt||location.length<2||location.length>120||
   typeof cases!=="number"||!Number.isSafeInteger(cases)||cases<1||cases>100000)
   throw new InventoryReceiptError(400,"Enter a catalog product, unique lot code, valid dates, location and whole case quantity.");
  codes.add(normalized);
  const id="lot-receipt-"+createHash("sha256").update(normalized).digest("hex").slice(0,32);
  return {id,lotCode,product:sku.description,receivedAt,bestBy,onHand:cases,reserved:0,available:cases,status:"Available",location};
 });
 const db=getFirestore();
 return db.runTransaction(async tx=>{
  const keys=[paths.base,paths.lots,paths.movements,paths.nodes,paths.locks];
  const [access,...snapshots]=await Promise.all([
   tx.get(db.doc("userAccess/"+actor)),...keys.map(path=>tx.get(db.doc(path))),
  ]);
  if(access.data()?.role!=="Administrator"||access.data()?.accountState!=="Active")
   throw new InventoryReceiptError(403,"Active Administrator inventory receiving is required.");
  const [base,existing,movements,nodes,locks]=snapshots.map(snap=>rows(snap.data()?.items));
  if(locks.some(lock=>text(lock.domain)==="Inventory"&&!lock.releasedAt&&
   lots.some(lot=>text(lock.startDate)<=lot.receivedAt&&text(lock.endDate)>=lot.receivedAt)))
   throw new InventoryReceiptError(409,"A receipt date is in a locked inventory period.");
  const additions:Row[]=[],receipts:Row[]=[];
  for(const lot of lots){
   const matches=[...base,...existing].filter(item=>text(item.lotCode).toLowerCase()===lot.lotCode.toLowerCase()||item.id===lot.id);
   const receiptId="opening-"+lot.id;
   const prior=movements.filter(item=>item.id===receiptId);
   if(matches.length||prior.length){
    const saved=matches[0],receipt=prior[0];
    if(matches.length!==1||prior.length!==1||!saved||!receipt||saved.id!==lot.id||
     saved.product!==lot.product||saved.lotCode!==lot.lotCode||saved.receivedAt!==lot.receivedAt||
     saved.bestBy!==lot.bestBy||saved.onHand!==lot.onHand||saved.location!==lot.location||
     receipt.lotId!==lot.id||receipt.quantity!==lot.onHand||receipt.product!==lot.product||
     receipt.type!=="Receipt"||receipt.fromNodeId!=="node-external"||receipt.toNodeId!=="node-warehouse-main")
     throw new InventoryReceiptError(409,"Lot "+lot.lotCode+" already exists or requires reconciliation. No new receipt was posted.");
    continue;
   }
   additions.push(lot);
   receipts.push({id:receiptId,lotId:lot.id,product:lot.product,quantity:lot.onHand,type:"Receipt",
    fromNodeId:"node-external",toNodeId:"node-warehouse-main",reason:"Administrator inventory receipt: "+lot.lotCode,
    at:new Date().toISOString(),actorId:actor});
  }
  if(!additions.length)return{lots,replayed:true};
  const nextNodes=[...nodes];
  for(const required of [{id:"node-external",name:"Outside source",type:"External",active:true},
   {id:"node-warehouse-main",name:"Phoenix warehouse",type:"Warehouse",active:true}]){
   const present=nextNodes.find(n=>n.id===required.id);
   if(present&&(present.type!==required.type||present.active!==true))
    throw new InventoryReceiptError(409,"The existing warehouse receipt node is unavailable.");
   if(!present)nextNodes.push(required);
  }
  const touched=new Map<string,Row[]>([[paths.lots,[...additions,...existing]],[paths.movements,[...receipts,...movements]]]);
  if(nextNodes.length!==nodes.length)touched.set(paths.nodes,nextNodes);
  for(const [path,items] of touched){
   if(Buffer.byteLength(JSON.stringify(items),"utf8")>700000)
    throw new InventoryReceiptError(409,"Inventory register capacity requires reconciliation.");
   tx.set(db.doc(path),{items},{merge:true});
  }
  const version=new Date().toISOString()+"#"+randomUUID().slice(0,6);
  tx.set(db.doc(paths.meta),{versions:Object.fromEntries([...touched.keys()].map(path=>[path.replace(/[^A-Za-z0-9]+/g,"_"),version]))},{merge:true});
  return{lots,replayed:false};
 });
}

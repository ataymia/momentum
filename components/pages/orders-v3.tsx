"use client";
import { AlertCircle, Box, Building2, CheckCircle2, ChevronRight, CircleDollarSign, Copy, FileText, Mail, MapPin, PackageSearch, Pencil, Plus, SlidersHorizontal, Store, Trash2, Truck, UserRound, XCircle } from "lucide-react";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { canAdvanceFulfillment, canCreateOrder, isCustomer } from "../../lib/access";
import { deliveryAddressLabel, hasCompleteDeliveryAddress } from "../../lib/account-address";
import { useCommerce } from "../../lib/commerce-context";
import { useDelivery } from "../../lib/delivery-context";
import { activeReservedForOrder, INVENTORY_LEDGER_STORAGE_KEY, nodeLotBalance, orderCanAdvanceInventory, orderDeliveryQuantity, orderOutboundQuantity, productInventoryStatus, warehouseNodeId } from "../../lib/inventory-ledger";
import { useInventoryLedger } from "../../lib/inventory-ledger-context";
import { canCancelOrder } from "../../lib/order-cancellation";
import { matchingInventoryLots, orderLinesFor } from "../../lib/order-lines";
import { filterOrderWorkspace, type OrderWorkspaceView } from "../../lib/order-workspace-views";
import { inventoryProductSkus,registerLiveTestSkus,activeProductSkus } from "../../lib/product-catalog";
import {listFirestoreCollection,getFirestoreDocument} from "../../lib/firebase-firestore-rest";
import { useFirebaseSessionOptional } from "../../lib/firebase-session-context";
import { firebaseFunctionUrl } from "../../lib/firebase-functions";
import { momentumStorage } from "../../lib/persistence";
import {useRuntimeMode} from "../../lib/runtime-mode";
import {navigateToRoute} from "../../lib/navigation-store";
import { evaluatePartnerPricing } from "../../lib/pricing-engine";
import type { Order, OrderStatus } from "../../lib/types";
import { COMMERCIAL_KEY, useWorkspace } from "../../lib/workspace-context";
import { DELIVERY_STORAGE_KEY } from "../../lib/delivery-engine";
import { Button, Field, Modal, PageHeader, Section, StatusPill, formatDate, formatMoney } from "../ui";
import { OrderAccountPicker } from "../orders/order-account-picker";
import { orderAccountLabel } from "../../lib/order-account-search";
import { AdminDeliveryOverride } from "../orders/admin-delivery-override";
import {AdminDeliveredOrderCorrection} from "../orders/admin-delivered-order-correction";
import { RepSelfDelivery } from "../orders/rep-self-delivery";

const lifecycle:OrderStatus[]=["Draft","Awaiting approval","Approved","Allocated","Out for delivery","Delivered","Paid"];
const fulfillmentNext:Partial<Record<OrderStatus,"Allocated"|"Out for delivery"|"Delivered">>={Approved:"Allocated",Allocated:"Out for delivery","Out for delivery":"Delivered"};
const tone=(status:OrderStatus)=>["Paid","Delivered"].includes(status)?"success" as const:status==="Cancelled"?"danger" as const:status==="Awaiting approval"?"warning" as const:status==="Draft"?"neutral" as const:"info" as const;
type DraftLine={id:string;product:string;cases:number};
const skuOptions=inventoryProductSkus.filter((sku)=>sku.active);
const newLine=(product=skuOptions[0]?.description??"Golden Eagle",cases=10):DraftLine=>({id:`draft-${Date.now()}-${Math.random().toString(36).slice(2,6)}`,product,cases});

export function OrdersPage(){
 const{data,scope,currentUser,createOrder,editOrder,cancelOrder,navigate}=useWorkspace();
 const{ledger,advanceOrderFulfillment,releaseOrderReservationsForEdit}=useInventoryLedger();
 const{commerce}=useCommerce();
 const{state:deliveryState}=useDelivery();
 const firebase=useFirebaseSessionOptional();
 const runtime=useRuntimeMode();
 const demoOrderWrite=runtime.isDemo&&momentumStorage.mode()==="local";
 const[qaSkus,setQaSkus]=useState<Array<{id:string;description:string;shortName:string;casePack:number;active:boolean;testOnly:boolean;environment:string}>>([]);
 const[qaStock,setQaStock]=useState<number|null>(null);
 const[qaBusy,setQaBusy]=useState(false);
 const[visibilityBusy,setVisibilityBusy]=useState(false);
 const[qaNotice,setQaNotice]=useState("");
 const allSkus=activeProductSkus(currentUser?.role==="Administrator");
 const focusId=typeof window!=="undefined"?sessionStorage.getItem("momentum-focus-record"):null;
 const editFocusId=typeof window!=="undefined"?sessionStorage.getItem("momentum-edit-order"):null;
 const focused=scope.orders.find((o)=>o.id===focusId);const focusedAccount=scope.accounts.find((a)=>a.id===focusId);
 const[query,setQuery]=useState("");
 const[view,setView]=useState<OrderWorkspaceView>("Active / Pending");
 const[mobileFiltersOpen,setMobileFiltersOpen]=useState(false);
 const[accountFilter,setAccountFilter]=useState("");
 const[repFilter,setRepFilter]=useState("");
 const[managerFilter,setManagerFilter]=useState("");
 const[placedFrom,setPlacedFrom]=useState("");
 const[placedThrough,setPlacedThrough]=useState("");
 const[dateSort,setDateSort]=useState<"newest"|"oldest">("newest");
 const[resultLimit,setResultLimit]=useState(40);
 const[selectedId,setSelectedId]=useState(focused?.id??scope.orders[0]?.id??"");
 const[open,setOpen]=useState(false);
 const[editingId,setEditingId]=useState<string|null>(null);
 const[detailOpen,setDetailOpen]=useState(false);
 const[cancelOpen,setCancelOpen]=useState(false);
 const[cancelReason,setCancelReason]=useState("");
 const[cancelling,setCancelling]=useState(false);
 const[error,setError]=useState("");
 const[overrideOrderId,setOverrideOrderId]=useState<string|null>(null);
 const[correctionOrderId,setCorrectionOrderId]=useState<string|null>(null);
 const[serverConfirmedDeliveries,setServerConfirmedDeliveries]=useState<string[]>([]);
 useEffect(()=>{if(currentUser?.role!=="Administrator")return;let active=true;
  listFirestoreCollection<{id:string;description:string;shortName:string;casePack:number;active:boolean;testOnly:boolean;environment:string}>("liveTestProducts")
   .then(items=>{if(!active)return;const confirmed=items.filter(x=>x.testOnly&&x.active&&x.environment==="production");
    setQaSkus(confirmed);registerLiveTestSkus(confirmed);})
   .catch(()=>{if(active)setError("Live QA products could not load. Please refresh before testing.");});
  return()=>{active=false};
 },[currentUser?.role]);

 const[submitting,setSubmitting]=useState(false);
 const[accountId,setAccountId]=useState(focusedAccount?.id??(currentUser?.role==="Customer"?scope.accounts[0]?.id:undefined)??"");
 const[accountQuery,setAccountQuery]=useState(focusedAccount?orderAccountLabel(focusedAccount):"");
 const[lines,setLines]=useState<DraftLine[]>([newLine()]);
 const customerMode=isCustomer(currentUser);const canFulfill=canAdvanceFulfillment(currentUser);
 const displayStatus=(order:Order):OrderStatus=>order.status;
 const confirmedIds=useMemo(()=>new Set(serverConfirmedDeliveries),[serverConfirmedDeliveries]);
 const presentedOrders=useMemo(()=>scope.orders.map(order=>confirmedIds.has(order.id)?{...order,status:"Delivered" as const}:order),[scope.orders,confirmedIds]);
 const deliveredTasks=useMemo(()=>new Set(presentedOrders.filter(order=>order.status==="Delivered").map(order=>order.id)),[presentedOrders]);
 const orders=useMemo(()=>filterOrderWorkspace(data,presentedOrders,commerce,deliveredTasks,{
   view,search:query,accountQuery:accountFilter,placedByQuery:repFilter,managerQuery:managerFilter,placedFrom,placedThrough,dateSort,
 }),[data,presentedOrders,commerce,deliveredTasks,view,query,accountFilter,repFilter,managerFilter,placedFrom,placedThrough,dateSort]);
 const selected=orders.find((o)=>o.id===selectedId)??orders[0];
 const editingOrder=editingId?scope.orders.find((o)=>o.id===editingId):undefined;
 const selectedLines=selected?orderLinesFor(selected):[];
 const selectedApproval=selected?scope.approvals.find((approval)=>approval.recordId===selected.id&&["Order","Low stock sale"].includes(approval.type)):undefined;
 const selectedDisplayStatus=selected?displayStatus(selected):undefined;
 const currentIndex=selectedDisplayStatus?lifecycle.indexOf(selectedDisplayStatus):-1;const nextStatus=selected&&selectedDisplayStatus!=="Delivered"?fulfillmentNext[selected.status]??null:null;
 const selectedAccount=selected?scope.accounts.find((a)=>a.id===selected.accountId):undefined;
 const selectedCustomer=selectedAccount?.customerId?(data.customers??[]).find((c)=>c.id===selectedAccount.customerId):undefined;
 const placedBy=selected?data.users.find((u)=>u.id===selected.ownerId):undefined;const cancelledBy=selected?.cancelledBy?data.users.find((u)=>u.id===selected.cancelledBy):undefined;
 const reserved=selected?activeReservedForOrder(ledger,selected.id):0;const outbound=selected?orderOutboundQuantity(ledger,selected.id):0;const delivered=selected?orderDeliveryQuantity(ledger,selected.id):0;const inventoryReady=Boolean(selected&&nextStatus&&orderCanAdvanceInventory(ledger,selected,nextStatus));
 const pricing=accountId?evaluatePartnerPricing(data,accountId):null;
 const testDraft=lines.length===1&&qaSkus.some(s=>s.description===lines[0].product);
 const formPrice=editingOrder?.pricePerCase??(testDraft?0:pricing?.currentPricePerCase);
 useEffect(()=>{if(!selected?.testOnly||!selected.testSkuId)return;
  let active=true;
  getFirestoreDocument<{skuId:string;onHand:number;reserved:number}>("liveTestInventory/"+selected.testSkuId)
   .then(item=>{if(active)setQaStock(item?item.onHand-item.reserved:0);})
   .catch(()=>{if(active)setQaStock(null);});
  return()=>{active=false};
 },[selected?.id,selected?.status,selected?.testSkuId]);
 const requestCases=lines.reduce((s,l)=>s+(Number.isInteger(l.cases)&&l.cases>0?l.cases:0),0);
 const canEdit=(order:Order|undefined)=>Boolean(demoOrderWrite&&order&&currentUser&&["Draft","Awaiting approval","Approved"].includes(order.status)&&(currentUser.role==="Administrator"||(order.ownerId===currentUser.id&&["Sales Representative","Sales Manager","Customer"].includes(currentUser.role))));
 const canCancel=(order:Order|undefined)=>Boolean(order?.testOnly&&currentUser?.role==="Administrator"&&["Approved","Allocated","Out for delivery"].includes(order.status))||canCancelOrder(currentUser,order);
 const openInvoice=(orderId:string)=>{window.sessionStorage.setItem("momentum-focus-record",orderId);navigate("orderCash");};
 const selectedInvoice=selected?commerce.invoices.find((invoice)=>invoice.orderId===selected.id&&invoice.status!=="Void"):undefined;
 const selectedInvoicePaymentIds=new Set(selectedInvoice?commerce.allocations.filter((allocation)=>allocation.invoiceId===selectedInvoice.id).map((allocation)=>allocation.paymentId):[]);
 const selectedHasFinancialActivity=Boolean(selectedInvoice&&(commerce.payments.some((payment)=>selectedInvoicePaymentIds.has(payment.id)&&["Pending","Cleared"].includes(payment.status))||commerce.credits.some((credit)=>credit.invoiceId===selectedInvoice.id&&credit.status!=="Void")));

 const openDraft=(order?:Order)=>{
   if(!demoOrderWrite){
    if(customerMode){setError("Connected customer ordering requires authorized commercial review.");return;}
    navigateToRoute("/sales/orders/new");return;
   }
   const nextId=order?.accountId??focusedAccount?.id??(customerMode?scope.accounts[0]?.id:undefined)??"";
   const nextAccount=scope.accounts.find((account)=>account.id===nextId);
   setEditingId(null);setAccountId(nextId);setAccountQuery(nextAccount?orderAccountLabel(nextAccount):"");
   setLines(order?orderLinesFor(order).map((line)=>newLine(line.product,line.cases)):[newLine()]);
   setError("");setOpen(true);
 };
 const openEditor=(order:Order)=>{if(!canEdit(order))return;setSelectedId(order.id);setEditingId(order.id);setAccountId(order.accountId);const selectedAccount=scope.accounts.find((account)=>account.id===order.accountId);setAccountQuery(selectedAccount?orderAccountLabel(selectedAccount):"");setLines(orderLinesFor(order).map((l)=>newLine(l.product,l.cases)));setError("");setDetailOpen(false);setOpen(true)};
 const closeForm=()=>{if(submitting)return;setOpen(false);setEditingId(null);setError("")};

 useEffect(()=>{if(!focusId&&!editFocusId)return;const handle=window.setTimeout(()=>{const targetId=editFocusId??focusId;const target=scope.orders.find((order)=>order.id===targetId);if(target){setSelectedId(target.id);if(editFocusId&&canEdit(target))openEditor(target);else setDetailOpen(true)}sessionStorage.removeItem("momentum-focus-record");sessionStorage.removeItem("momentum-edit-order")},0);return()=>window.clearTimeout(handle)},[focusId,editFocusId,scope.orders]);

 const submit=async(e:FormEvent)=>{
  e.preventDefault();if(submitting)return;
  if(!demoOrderWrite){setError("A priced order cannot be created in the browser. Use the trusted commercial intake form.");return;}
  if(firebase&&currentUser?.role!=="Customer"&&firebase.access?.accountState!=="Active"){setError(`Your Momentum access is ${firebase.access?.accountState??"not active"}. The order was not submitted.`);return}
  if(!editingOrder&&!scope.accounts.some((account)=>account.id===accountId)){
    setError("Choose a matching CRM account from the suggestions before submitting an order.");return;
  }
  if(!testDraft&&(!formPrice||formPrice<=0)){setError("Current order pricing must be configured before this order can be submitted.");return}
  if(lines.some(l=>qaSkus.some(s=>s.description===l.product))&&!testDraft){setError("QA products cannot be mixed with sellable products. Create a separate internal test order.");return}
  const submissionAccount=scope.accounts.find((account)=>account.id===(editingOrder?.accountId??accountId));
  if(!submissionAccount||!hasCompleteDeliveryAddress(submissionAccount)){setError("Add a complete delivery street address, city / market, and valid ZIP code (five digits or ZIP+4) to this account before submitting an order.");return}
  if(!lines.length||lines.some((l)=>!Number.isInteger(l.cases)||l.cases<1)){setError("Every order line needs a whole-number case quantity of at least 1.");return}
  setSubmitting(true);setError("");
  const lineInput=lines.map((l)=>({...l,inventoryAvailableAtOrder:productInventoryStatus(ledger,data,l.product).available}));
  if(editingOrder){
    if(editingOrder.status==="Approved"&&!releaseOrderReservationsForEdit(editingOrder.id)){setSubmitting(false);setError("This approved order cannot be edited because inventory has already moved, the inventory period is locked, or the reservation could not be safely released.");return}
    const result=editOrder(editingOrder.id,{accountId:editingOrder.accountId,lines:lineInput});
    if(!result.ok){setSubmitting(false);setError(result.message??"Momentum could not save the order changes.");return}
    const confirmed=await momentumStorage.flushAndConfirm(COMMERCIAL_KEY);setSubmitting(false);setSelectedId(editingOrder.id);
    if(!confirmed.ok){setError(`Changes to ${editingOrder.number} are safely queued on this device but Momentum cloud has NOT confirmed them. Do not repeat the edit. ${confirmed.message??"Use the sync indicator and retry after access/connectivity is corrected."}`);return}
    setOpen(false);setEditingId(null);setError("");return;
  }
  const id=createOrder({accountId,lines:lineInput});
  if(!id){setSubmitting(false);setError("Momentum rejected this request. Review the account, pricing, quantities, and permissions. Nothing was silently submitted.");return}
  const confirmed=await momentumStorage.flushAndConfirm(COMMERCIAL_KEY);setSubmitting(false);setSelectedId(id);
  if(!confirmed.ok){setError(`Order ${id} is safely queued on this device but Momentum cloud has NOT confirmed it. Do not submit it again. ${confirmed.message??"Use the sync indicator and retry after access/connectivity is corrected."}`);return}
  setOpen(false);setError("");
 };
 const advance=()=>{if(!selected||!nextStatus)return;if(!advanceOrderFulfillment(selected.id,nextStatus)){setError("Inventory evidence is incomplete for the next fulfillment step. Open Inventory to finish reservations or custody records.");return}setError("")};
 const advanceQa=async()=>{
  if(!selected?.testOnly||!selected.testSkuId||qaBusy||currentUser?.role!=="Administrator")return;
  const token=firebase?.session?.idToken;
  if(!token){setError("Administrator session required to advance live QA order.");return;}
  setQaBusy(true);setError("");setQaNotice("");
  try{
   const requestId="qa-live-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,12);
   const response=await fetch(firebaseFunctionUrl("liveTestProductWorkflow"),{
    method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},
    body:JSON.stringify({action:"advance",orderId:selected.id,skuId:selected.testSkuId,requestId}),
   });
   const result=await response.json().catch(()=>null) as {ok?:boolean;message?:string;status?:string}|null;
   if(!response.ok||result?.ok!==true)throw Error(result?.message??"Live QA order was not advanced.");
   setQaNotice("QA "+selected.number+" advanced to "+result.status+". Virtual stock only; reload if the order view is still syncing.");
  }catch(e){setError(e instanceof Error?e.message:"QA order stage not confirmed.");}
  finally{setQaBusy(false);}
 };
 const changeVisibility=async(order:Order)=>{
  if(visibilityBusy||currentUser?.role!=="Administrator"||!firebase?.session?.idToken)return;
  setVisibilityBusy(true);setError("");
  try{
   const response=await fetch(firebaseFunctionUrl("adminOrderVisibility"),{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+firebase.session.idToken},body:JSON.stringify({orderId:order.id,hidden:!order.hiddenAt})});
   const result=await response.json() as {ok?:boolean;message?:string;hidden?:boolean};
   if(!response.ok||!result.ok||result.hidden!==!order.hiddenAt)throw Error(result.message||"Order visibility not confirmed.");
   await momentumStorage.refreshKeys([COMMERCIAL_KEY]);
   setDetailOpen(false);setView(result.hidden?"Hidden / Canceled":"All Orders");
  }catch(error){setError(error instanceof Error?error.message:"Could not confirm order visibility.");}
  finally{setVisibilityBusy(false);}
 };
 const openCancellation=()=>{if(!selected||!canCancel(selected))return;setCancelReason("");setError("");setCancelOpen(true)};
 const confirmCancellation=async()=>{
  if(!selected||cancelling)return;
  const reason=cancelReason.trim();
  if(reason.length<3){setError("Enter a cancellation reason before cancelling the order.");return}
  if(selected.testOnly){
    if(!selected.testSkuId||!firebase?.session?.idToken){setError("Administrator session required to cancel QA order.");return;}
    setCancelling(true);setError("");
    try{
      const requestId="qa-live-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,12);
      const response=await fetch(firebaseFunctionUrl("liveTestProductWorkflow"),{
        method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+firebase.session.idToken},
        body:JSON.stringify({action:"cancel",orderId:selected.id,skuId:selected.testSkuId,requestId,reason}),
      });
      const result=await response.json().catch(()=>null) as {ok?:boolean;message?:string}|null;
      if(!response.ok||!result?.ok)throw Error(result?.message||"QA cancellation not confirmed.");
      setCancelOpen(false);setDetailOpen(false);
      setQaNotice("Internal QA order cancelled; virtual reservation released without changing physical stock.");
    }catch(e){setError(e instanceof Error?e.message:"QA cancellation failed.");}
    finally{setCancelling(false);}
    return;
  }
  if(selectedHasFinancialActivity){setError("This order has payment or credit activity. Finance must resolve that activity before the order can be cancelled.");return}
  if(selected.status==="Approved"&&currentUser?.role!=="Administrator"&&reserved>0){setError("Inventory is already reserved for this approved order. Ask an Administrator to cancel it so the reservation can be released safely.");return}
  setCancelling(true);setError("");
  if(selected.status==="Approved"&&!releaseOrderReservationsForEdit(selected.id)){setCancelling(false);setError("This approved order cannot be cancelled because inventory has already moved, the inventory period is locked, or the reservation could not be safely released.");return}
  const result=cancelOrder(selected.id,reason);
  if(!result.ok){setCancelling(false);setError(result.message??"Order cancellation failed.");return}
  const commercialConfirmed=await momentumStorage.flushAndConfirm(COMMERCIAL_KEY);
  const inventoryConfirmed=selected.status==="Approved"&&currentUser?.role==="Administrator"?await momentumStorage.flushAndConfirm(INVENTORY_LEDGER_STORAGE_KEY):{ok:true as const,message:undefined};
  setCancelling(false);setCancelOpen(false);setDetailOpen(false);
  if(!commercialConfirmed.ok||!inventoryConfirmed.ok){setError(`${selected.number} is cancelled on this device, but Momentum cloud has not confirmed every cancellation record yet. Do not recreate or cancel it again. ${commercialConfirmed.message??inventoryConfirmed.message??"Use the sync indicator and retry after access/connectivity is corrected."}`);return}
  setError("");
 };

 return <div className="page page--orders">
 <PageHeader title={customerMode?"My orders":"Orders"} actions={canCreateOrder(currentUser)?<Button variant="gold" icon={<Plus size={17}/>} onClick={()=>openDraft()}>{demoOrderWrite?(customerMode?"Place order":"Create order"):"Request commercial review"}</Button>:undefined}/>
 <div className="order-stats"><div><span><FileText size={18}/></span><div><small>Orders in scope</small><strong>{scope.orders.length}</strong></div></div><div><span><CircleDollarSign size={18}/></span><div><small>Open amount</small><strong>{formatMoney(scope.orders.filter(o=>o.paymentStatus!=="Paid"&&o.status!=="Cancelled").reduce((s,o)=>s+o.amount,0))}</strong></div></div><div><span><Truck size={18}/></span><div><small>Delivered cases</small><strong>{scope.orders.filter(o=>!o.testOnly&&["Delivered","Paid"].includes(displayStatus(o))).reduce((s,o)=>s+o.cases,0)}</strong></div></div><div><span><PackageSearch size={18}/></span><div><small>Canonical SKUs</small><strong>{skuOptions.length}</strong></div></div></div>
 <div className="order-workspace-controls">
  <div className="company-tabs" role="tablist" aria-label="Order status views">
   {(["Active / Pending","Delivered","Hidden / Canceled","All Orders"] as OrderWorkspaceView[]).map((next)=><button key={next} type="button" role="tab" aria-selected={view===next} className={view===next?"is-active":""} onClick={()=>{setView(next);setResultLimit(40);setDetailOpen(false)}}>{next}</button>)}
  </div>
  <button type="button" className="device-filter-toggle" aria-expanded={mobileFiltersOpen} aria-controls="device-order-filters" onClick={()=>setMobileFiltersOpen(value=>!value)}><SlidersHorizontal size={18}/>{mobileFiltersOpen?"Hide order filters":"Filter orders"}</button>
  <div id="device-order-filters" className={`order-workspace-filters ${mobileFiltersOpen?"is-device-open":""}`}>
   <label>Customer / account<input type="search" autoComplete="off" placeholder="Type account or customer…" value={accountFilter} onChange={e=>{setAccountFilter(e.target.value);setResultLimit(40)}}/></label>
   <label>Placed by<input type="search" autoComplete="off" placeholder="Type rep name…" value={repFilter} onChange={e=>{setRepFilter(e.target.value);setResultLimit(40)}}/></label>
   <label>Sales Manager<input type="search" autoComplete="off" placeholder="Type manager name…" value={managerFilter} onChange={e=>{setManagerFilter(e.target.value);setResultLimit(40)}}/></label>
   <label>Placed from<input type="date" value={placedFrom} onChange={e=>{setPlacedFrom(e.target.value);setResultLimit(40)}}/></label>
   <label>Placed through<input type="date" min={placedFrom||undefined} value={placedThrough} onChange={e=>{setPlacedThrough(e.target.value);setResultLimit(40)}}/></label>
   <label>Sort<select value={dateSort} onChange={e=>setDateSort(e.target.value as "newest"|"oldest")}><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label>
   <Button type="button" variant="secondary" size="sm" onClick={()=>{setQuery("");setAccountFilter("");setRepFilter("");setManagerFilter("");setPlacedFrom("");setPlacedThrough("");setDateSort("newest");setResultLimit(40)}}>Clear filters</Button>
  </div>
 </div>
 {currentUser&&["Sales Representative","Administrator"].includes(currentUser.role)&&<RepSelfDelivery/>}
 <div className="orders-layout"><Section className="orders-list" title={`Order register · ${orders.length}`}><label className="table-search order-search"><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search order, account, SKU, or status…"/></label><div className="order-table order-table--head"><span>Order</span><span>Customer</span><span>Placed by</span><span>Cases</span><span>Amount</span><span>Status</span><span/></div><div className="order-table-body">{orders.slice(0,resultLimit).map(o=>{const a=scope.accounts.find(x=>x.id===o.accountId);return <button className={`order-table ${selected?.id===o.id?"is-selected":""}`} key={o.id} onClick={()=>{setSelectedId(o.id);setDetailOpen(true)}}><span><strong>{o.number}</strong><small>Placed {formatDate(o.placedAt,{month:"short",day:"numeric",year:"numeric"})} · {orderLinesFor(o).length===1?orderLinesFor(o)[0].product:`${orderLinesFor(o).length} SKUs`}</small></span><span><strong>{a?.name}</strong><small>{a?.locationName??a?.location}</small></span><span><strong>{data.users.find((user)=>user.id===o.ownerId)?.name??o.ownerId}</strong><small>Order creator</small></span><span>{o.cases}</span><span>{formatMoney(o.amount)}</span><span><StatusPill tone={tone(displayStatus(o))}>{displayStatus(o)}</StatusPill></span><ChevronRight size={16}/></button>})}{orders.length===0&&<div className="review-empty"><p>No orders match these filters.</p></div>}{orders.length>resultLimit&&<Button type="button" variant="secondary" onClick={()=>setResultLimit(n=>n+40)}>Show more orders</Button>}</div></Section>
 {selected&&<Section className="order-detail" title={selected.number} action={<StatusPill tone={tone(selectedDisplayStatus??selected.status)}>{selectedDisplayStatus??selected.status}</StatusPill>}><div className="order-detail__body"><div className="order-price-card"><div><span>Order total</span><strong>{formatMoney(selected.amount)}</strong><small>{selected.cases} total cases · {selectedLines.length} SKU{selectedLines.length===1?"":"s"} · Placed by {placedBy?.name??selected.ownerId}</small></div><span><FileText size={24}/></span></div><div className="order-detail-actions"><Button size="sm" onClick={()=>setDetailOpen(true)}>View full order</Button>{currentUser?.role==="Administrator"&&firebase?.session&&["Delivered","Paid","Cancelled"].includes(selected.status)&&<Button size="sm" variant="secondary" disabled={visibilityBusy} onClick={()=>void changeVisibility(selected)}>{selected.hiddenAt?"Unhide order":"Hide order"}</Button>}{currentUser?.role==="Administrator"&&!selected.testOnly&&firebase?.session&&["Approved","Allocated","Out for delivery","Paid"].includes(selected.status)&&!deliveryState.overrides.some((e)=>e.orderId===selected.id)&&<Button size="sm" variant="secondary" onClick={()=>setOverrideOrderId(selected.id)}>Admin delivery override</Button>}{currentUser?.role==="Administrator"&&selectedInvoice&&<Button size="sm" variant="secondary" onClick={()=>openInvoice(selected.id)}>Invoice & payments</Button>}{currentUser?.role==="Administrator"&&!selected.testOnly&&firebase?.session&&["Delivered","Paid"].includes(selected.status)&&<Button size="sm" variant="secondary" icon={<Pencil size={14}/>} onClick={()=>setCorrectionOrderId(selected.id)}>Correct delivered order / invoice</Button>}{canEdit(selected)&&<Button size="sm" variant="secondary" icon={<Pencil size={14}/>} onClick={()=>openEditor(selected)}>{selected.status==="Draft"?"Edit and resubmit":"Edit order"}</Button>}{canCancel(selected)&&<Button size="sm" variant="danger" icon={<XCircle size={14}/>} onClick={openCancellation}>Cancel order</Button>}{canCreateOrder(currentUser)&&selected.status!=="Cancelled"&&<Button size="sm" variant="secondary" icon={<Copy size={14}/>} onClick={()=>openDraft(selected)}>Copy / reorder</Button>}</div><div className="company-request-list">{selectedLines.map(l=><article key={l.id}><span><Box size={16}/></span><div><small>Order line</small><strong>{l.cases} cases · {l.product}</strong><p>{formatMoney(l.pricePerCase)} / case · {formatMoney(l.amount)}</p></div></article>)}</div>{selected.status!=="Cancelled"&&<div className="order-lifecycle">{lifecycle.map((s,i)=><div className={i<=currentIndex?"is-complete":""} key={s}><span>{i<currentIndex?<CheckCircle2 size={14}/>:i+1}</span><small>{s}</small></div>)}</div>}<dl className="order-facts"><div><dt>Reserved</dt><dd>{reserved}/{selected.cases}</dd></div><div><dt>Outbound custody</dt><dd>{outbound}/{selected.cases}</dd></div><div><dt>Delivered</dt><dd>{delivered}/{selected.cases}</dd></div><div><dt>Payment</dt><dd>{selected.paymentStatus}</dd></div></dl>
 {selected.status==="Cancelled"?<div className="order-approval-callout"><XCircle size={20}/><div><strong>Order cancelled</strong><p>{selected.cancellationReason}</p></div></div>:selected.status==="Awaiting approval"?<div className="order-approval-callout"><Store size={20}/><div><strong>Awaiting Administrator review</strong><p>Review, approve, or return this order from My Work.</p></div>{currentUser?.role==="Administrator"&&<Button size="sm" onClick={()=>navigate("work")}>Review</Button>}</div>:selected.status==="Draft"?<div className="order-approval-callout"><AlertCircle size={20}/><div><strong>Returned for edits</strong><p>{selectedApproval?.returnReason?`Correction requested: ${selectedApproval.returnReason}`:"Correct the same order and resubmit it for Administrator approval."}</p></div>{canEdit(selected)&&<Button size="sm" onClick={()=>openEditor(selected)}>Edit and resubmit</Button>}</div>:nextStatus&&selected.testOnly&&currentUser?.role==="Administrator"?<Button size="lg" disabled={qaBusy} onClick={()=>void advanceQa()}>Advance internal QA to {nextStatus.toLowerCase()}</Button>:nextStatus&&canFulfill&&inventoryReady?<Button size="lg" onClick={advance}>Move to {nextStatus.toLowerCase()}</Button>:nextStatus&&canFulfill?<div className="order-approval-callout"><PackageSearch size={20}/><div><strong>Inventory evidence required</strong><p>Reserve the exact SKU mix and complete custody evidence before moving forward.</p></div><Button size="sm" variant="secondary" onClick={()=>navigate("inventory")}>Open inventory</Button></div>:null}{selected.testOnly&&<p role="status">Internal QA order · $0 · Virtual cases available: {qaStock??"Loading"} · No real inventory or customer billing.</p>}{qaNotice&&<p className="form-notice" role="status">{qaNotice}</p>}{error&&<p className="form-error" role="alert">{error}</p>}</div></Section>}</div>
 {selected&&<Modal open={detailOpen} title={`${selected.number} · full order`} description="Customer, delivery, product, payment and order-control details." onClose={()=>setDetailOpen(false)} wide footer={<><Button variant="ghost" onClick={()=>setDetailOpen(false)}>Close</Button>{currentUser?.role==="Administrator"&&firebase?.session&&["Delivered","Paid","Cancelled"].includes(selected.status)&&<Button variant="secondary" disabled={visibilityBusy} onClick={()=>void changeVisibility(selected)}>{selected.hiddenAt?"Unhide order":"Hide order"}</Button>}{currentUser?.role==="Administrator"&&selectedInvoice&&<Button variant="secondary" onClick={()=>openInvoice(selected.id)}>Record payment</Button>}{canEdit(selected)&&<Button variant="secondary" icon={<Pencil size={15}/>} onClick={()=>openEditor(selected)}>{selected.status==="Draft"?"Edit and resubmit":"Edit order"}</Button>}{canCancel(selected)&&<Button variant="danger" icon={<XCircle size={15}/>} onClick={openCancellation}>Cancel order</Button>}</>}><div className="order-full-detail"><div className="company-rule-facts"><div><span>Status</span><strong>{selectedDisplayStatus??selected.status}</strong><small>{selected.paymentStatus}</small></div><div><span>Total</span><strong>{formatMoney(selected.amount)}</strong><small>{selected.cases} cases</small></div><div><span>Placed</span><strong>{selected.placedAt}</strong><small>{placedBy?.name??selected.ownerId}</small></div><div><span>Terms</span><strong>{selectedCustomer?.paymentTerms??"COD"}</strong><small>{selected.priceBasis}</small></div></div>
 <Section title="Company & delivery location"><div className="company-request-list"><article><span><Building2 size={17}/></span><div><small>Company</small><strong>{selectedCustomer?.name??selectedAccount?.name??"Unknown customer"}</strong><p>{selectedAccount?.locationName??selectedAccount?.name}</p></div></article><article><span><MapPin size={17}/></span><div><small>Delivery address</small><strong>{selectedAccount?deliveryAddressLabel(selectedAccount):"Address unavailable"}</strong><p>{selectedAccount?.notes||"No location note."}</p></div></article><article><span><UserRound size={17}/></span><div><small>Primary contact</small><strong>{selectedAccount?.contactName||"Not recorded"}{selectedAccount?.contactRole?` · ${selectedAccount.contactRole}`:""}</strong><p>{selectedAccount?.phone||"No phone"}{selectedAccount?.email?` · ${selectedAccount.email}`:""}</p></div></article>{selectedCustomer&&(selectedCustomer.accountsPayableContactName||selectedCustomer.billingContactName)&&<article><span><Mail size={17}/></span><div><small>Billing / A/P</small><strong>{selectedCustomer.accountsPayableContactName??selectedCustomer.billingContactName}</strong><p>{selectedCustomer.accountsPayablePhone??selectedCustomer.billingPhone??""}{(selectedCustomer.accountsPayableEmail??selectedCustomer.billingEmail)?` · ${selectedCustomer.accountsPayableEmail??selectedCustomer.billingEmail}`:""}</p></div></article>}</div></Section>
 <Section title="Products"><div className="company-request-list">{selectedLines.map(l=><article key={l.id}><span><Box size={16}/></span><div><strong>{l.product}</strong><p>{l.cases} cases · {formatMoney(l.pricePerCase)} / case · {formatMoney(l.amount)}</p></div></article>)}</div></Section>
 {selected.status==="Cancelled"&&<Section title="Cancellation"><div className="form-callout"><XCircle size={17}/><p><strong>{selected.cancellationReason}</strong><br/>{selected.cancelledAt?new Date(selected.cancelledAt).toLocaleString():""}{cancelledBy?` · ${cancelledBy.name}`:""}</p></div></Section>}</div></Modal>}
 {selected&&<Modal open={cancelOpen} title={`Cancel ${selected.number}`} description="Cancel this order before fulfillment starts. The cancellation stays in order history." onClose={()=>{if(!cancelling)setCancelOpen(false)}} footer={<><Button variant="ghost" disabled={cancelling} onClick={()=>setCancelOpen(false)}>Keep order</Button><Button variant="danger" disabled={cancelling||cancelReason.trim().length<3||selectedHasFinancialActivity} icon={<XCircle size={15}/>} onClick={()=>void confirmCancellation()}>{cancelling?"Confirming with cloud…":"Confirm cancellation"}</Button></>}><div className="form-grid"><Field label="Cancellation reason" className="field--full"><textarea autoFocus rows={4} value={cancelReason} onChange={(event)=>setCancelReason(event.target.value)} placeholder="Example: Entered under the wrong account"/></Field>{selectedHasFinancialActivity?<div className="form-callout field--full"><AlertCircle size={17}/><p>This order has payment or credit activity. Finance must resolve that activity before cancellation.</p></div>:<div className="form-callout field--full"><XCircle size={17}/><p>Cancellation is final for this order record. Any pending order approval is closed, safe pre-fulfillment inventory reservations are released, and the reason, person, and time are retained in history.</p></div>}{error&&<p className="form-error field--full" role="alert">{error}</p>}</div></Modal>}
 <AdminDeliveredOrderCorrection order={correctionOrderId?scope.orders.find(item=>item.id===correctionOrderId)??null:null} onClose={()=>setCorrectionOrderId(null)} onSaved={()=>setError("")}/>
 <AdminDeliveryOverride order={overrideOrderId?scope.orders.find((item)=>item.id===overrideOrderId)??null:null} onClose={()=>setOverrideOrderId(null)} onSaved={(_message,id)=>{setServerConfirmedDeliveries(current=>current.includes(id)?current:[...current,id]);setView("Delivered");setSelectedId(id);setError("");}}/>
 <Modal open={open} title={editingOrder?`Edit ${editingOrder.number}`:"Create order request"} description={editingOrder?(editingOrder.status==="Approved"&&currentUser?.role==="Administrator"?"Update this approved order before fulfillment begins. The Administrator amendment remains approved.":"Update the same order record. The revised order will return to Administrator approval before fulfillment."):"Add as many Golden Eagle SKUs as the customer needs. There is no 10-case maximum. One Administrator approval covers the complete order."} onClose={closeForm} wide footer={<><Button variant="ghost" onClick={closeForm}>Cancel</Button><Button type="submit" form="order-v3-form" disabled={submitting}>{submitting?"Confirming with cloud…":editingOrder?(editingOrder.status==="Draft"?"Save and resubmit":"Save changes"):"Submit order"}</Button></>}><form id="order-v3-form" className="form-grid" onSubmit={submit}><Field label="Customer account" className="field--full">{customerMode?
  <select value={accountId} disabled={Boolean(editingOrder)} onChange={e=>setAccountId(e.target.value)}>{scope.accounts.map(a=><option key={a.id} value={a.id}>{a.name} · {a.locationName??a.location}</option>)}</select>:
  <OrderAccountPicker accounts={scope.accounts} query={accountQuery} selectedId={accountId} disabled={Boolean(editingOrder)} onQueryChange={(value)=>{setAccountQuery(value);setAccountId("");}} onChoose={(account)=>{setAccountId(account.id);setAccountQuery(orderAccountLabel(account));setError("");}}/>
}</Field>{editingOrder&&<div className="form-callout field--full"><Pencil size={17}/><p><strong>Editing the existing order.</strong><br/>Order number, creating rep, sales credit, and prior approval history stay attached to this record. Editing stops once fulfillment begins.</p></div>}{lines.map((line,index)=><div className="field--full form-grid" key={line.id}><Field label={`Product ${index+1}`}><select value={line.product} onChange={e=>setLines(rows=>rows.map(r=>r.id===line.id?{...r,product:e.target.value}:r))}>{allSkus.map(s=><option value={s.description} key={s.id}>{s.description}{s.testOnly?" [INTERNAL QA $0]":""}</option>)}</select></Field><Field label="Cases"><input type="number" min="1" step="1" required value={line.cases} onChange={e=>setLines(rows=>rows.map(r=>r.id===line.id?{...r,cases:Number(e.target.value)}:r))}/></Field><div className="field--full"><small>{productInventoryStatus(ledger,data,line.product).available} currently available sellable cases</small>{lines.length>1&&<Button type="button" size="sm" variant="ghost" icon={<Trash2 size={14}/>} onClick={()=>setLines(rows=>rows.filter(r=>r.id!==line.id))}>Remove line</Button>}</div></div>)}<div className="field--full"><Button type="button" variant="secondary" icon={<Plus size={15}/>} onClick={()=>setLines(rows=>[...rows,newLine()])}>Add another product</Button></div><div className="order-preview"><Box size={20}/><div><span>{editingOrder?"Revised total":"Request total"}</span><strong>{requestCases} cases · {testDraft?"$0.00 · INTERNAL QA":formPrice?formatMoney(requestCases*formPrice):"Pricing setup required"}</strong></div></div>{error&&<p className="form-error field--full" role="alert">{error}</p>}</form></Modal></div>
}

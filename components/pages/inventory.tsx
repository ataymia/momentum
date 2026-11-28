"use client";

import { Boxes, CalendarClock, CheckCircle2, ChevronRight, ClipboardCheck, PackageOpen, Plus, ShieldAlert, Warehouse } from "lucide-react";
import { FormEvent, Suspense, lazy, useEffect, useState } from "react";
import { arizonaDateKey, isValidCalendarDateKey } from "../../lib/date-time";
import { holdNodeId, nodeLotBalance, warehouseAvailable } from "../../lib/inventory-ledger";
import { GOLDEN_EAGLE_SKUS } from "../../lib/product-catalog";
import { useInventoryLedger } from "../../lib/inventory-ledger-context";
import type { InventoryLot } from "../../lib/types";
import { COMMERCIAL_KEY, useWorkspace } from "../../lib/workspace-context";
import { INVENTORY_LEDGER_STORAGE_KEY } from "../../lib/inventory-ledger";
import { momentumStorage } from "../../lib/persistence";
import { currentFirebaseSession } from "../../lib/firebase-auth-rest";
import { firebaseFunctionUrl } from "../../lib/firebase-functions";
import { Button, Field, Modal, PageHeader, Section, StatusPill, formatDate } from "../ui";

const LiveQaSkuManager=lazy(()=>import("../inventory/live-qa-sku-manager").then(m=>({default:m.LiveQaSkuManager})));

const companyCustodyTypes=new Set(["Warehouse","Bin","Vehicle","Employee custody","Quality hold"]);
const quickProducts=GOLDEN_EAGLE_SKUS.filter((sku)=>sku.active).map((sku)=>sku.description);
type QuickInventoryRow={product:string;cases:string;lotCode:string;bestBy:string};
const freshQuickRows=():QuickInventoryRow[]=>quickProducts.map((product)=>({product,cases:"",lotCode:"",bestBy:""}));

export function InventoryPage() {
  const { data, scope, currentUser, importInventoryLots } = useWorkspace();
  const { ledger, resolveQualityHold }=useInventoryLedger();
  const focusId=typeof window!=="undefined"?window.sessionStorage.getItem("momentum-focus-record"):null;
  const quickIntent=typeof window!=="undefined"?window.sessionStorage.getItem("momentum-inventory-intent"):null;
  const focusedLot=scope.inventory.find((lot)=>lot.id===focusId);
  const [selectedLotId, setSelectedLotId] = useState(focusedLot?.id??scope.inventory[0]?.id ?? "");
  const [holdOpen,setHoldOpen] = useState(false); const [decision,setDecision] = useState<"Release"|"Retain">("Retain"); const [reason,setReason] = useState(""); const [error,setError] = useState("");
  const [quickOpen,setQuickOpen]=useState(quickIntent==="quick-add");
  const [qaOpen,setQaOpen]=useState(false);
  const [quickRows,setQuickRows]=useState<QuickInventoryRow[]>(freshQuickRows);
  const [receivedAt,setReceivedAt]=useState(arizonaDateKey());
  const [receiptLocation,setReceiptLocation]=useState("Phoenix warehouse");
  const [quickError,setQuickError]=useState("");
  const [quickNotice,setQuickNotice]=useState("");
  const [quickBusy,setQuickBusy]=useState(false);
  useEffect(()=>{if(focusId)window.sessionStorage.removeItem("momentum-focus-record");if(quickIntent)window.sessionStorage.removeItem("momentum-inventory-intent")},[focusId,quickIntent]);
  const selectedLot = scope.inventory.find((lot) => lot.id === selectedLotId) ?? scope.inventory[0];
  const companyQtyFor=(lotId:string)=>ledger.nodes.filter((node)=>companyCustodyTypes.has(node.type)).reduce((sum,node)=>sum+nodeLotBalance(ledger,node.id,lotId),0);
  const availableFor=(lotId:string,status:string)=>status==="Quality hold"?0:warehouseAvailable(ledger,lotId);
  const onHand = scope.inventory.reduce((sum, lot) => sum + companyQtyFor(lot.id), 0);
  const available = scope.inventory.reduce((sum, lot) => sum + availableFor(lot.id,lot.status), 0);
  const reserved = ledger.reservations.filter((reservation)=>reservation.status==="Active"&&scope.inventory.some((lot)=>lot.id===reservation.lotId)).reduce((sum,reservation)=>sum+reservation.quantity,0);
  const held = scope.inventory.reduce((sum,lot)=>sum+Math.max(0,nodeLotBalance(ledger,holdNodeId,lot.id)),0);
  const selectedCustody=selectedLot?ledger.nodes.map((node)=>({node,qty:nodeLotBalance(ledger,node.id,selectedLot.id)})).filter(({node,qty})=>node.type!=="External"&&qty>0):[];
  const submitHold = (event: FormEvent) => { event.preventDefault(); if (!selectedLot || !resolveQualityHold(selectedLot.id,decision,reason)) { setError("The hold decision could not be recorded. Use a reason of at least eight characters and confirm the inventory period is open and the held cases are present in custody."); return; } setHoldOpen(false); setReason(""); setError(""); };

  const openQuickAdd=()=>{
    setQuickRows(freshQuickRows());
    setReceivedAt(arizonaDateKey());
    setReceiptLocation("Phoenix warehouse");
    setQuickError("");
    setQuickNotice("");
    setQuickOpen(true);
  };
  const updateQuickRow=(index:number,patch:Partial<QuickInventoryRow>)=>setQuickRows((rows)=>rows.map((row,rowIndex)=>rowIndex===index?{...row,...patch}:row));
  const submitQuickAdd=async(event:FormEvent)=>{
    event.preventDefault();
    if(quickBusy)return;
    setQuickError("");
    if(currentUser?.role!=="Administrator"){setQuickError("Only an Administrator can use quick inventory receipt.");return;}
    if(!isValidCalendarDateKey(receivedAt)){setQuickError("Choose a valid received date.");return;}
    const location=receiptLocation.trim();
    if(location.length<2){setQuickError("Enter the warehouse or custody location receiving these cases.");return;}

    const existingCodes=new Set(data.inventory.map((lot)=>lot.lotCode.trim().toLowerCase()));
    const batchCodes=new Set<string>();
    const records:InventoryLot[]=[];
    let totalCases=0;
    const stamp=Date.now();

    for(let index=0;index<quickRows.length;index+=1){
      const row=quickRows[index];
      if(!row.cases.trim())continue;
      const quantity=Number(row.cases);
      if(!Number.isInteger(quantity)||quantity<=0){setQuickError(`${row.product||`Row ${index+1}`}: cases must be a whole number greater than zero.`);return;}
      const product=row.product.trim();
      if(!product){setQuickError(`Row ${index+1}: enter a product name.`);return;}
      const lotCode=row.lotCode.trim();
      if(!lotCode){setQuickError(`${product}: enter the actual lot code or an internal receipt code before adding stock.`);return;}
      const normalizedCode=lotCode.toLowerCase();
      if((momentumStorage.mode()==="local"&&existingCodes.has(normalizedCode))||batchCodes.has(normalizedCode)){setQuickError(`${product}: lot code ${lotCode} already exists or is repeated in this receipt.`);return;}
      if(!isValidCalendarDateKey(row.bestBy)){setQuickError(`${product}: enter the best-by date printed for this lot.`);return;}
      if(row.bestBy<receivedAt){setQuickError(`${product}: best-by date cannot be earlier than the received date.`);return;}
      batchCodes.add(normalizedCode);
      totalCases+=quantity;
      records.push({
        id:`lot-manual-${stamp}-${index}`,
        lotCode,
        product,
        receivedAt,
        bestBy:row.bestBy,
        onHand:quantity,
        reserved:0,
        available:quantity,
        status:"Available",
        location,
      });
    }

    if(!records.length){setQuickError("Enter a case quantity for at least one product.");return;}
    if(momentumStorage.mode()==="local"){
      const imported=importInventoryLots(records);
      if(imported!==records.length){setQuickError("Receipt not fully accepted. Review lot codes and dates before retrying.");return;}
      setSelectedLotId(records[0].id);
      setQuickNotice(totalCases+" cases added to local demonstration inventory.");
      setQuickOpen(false);return;
    }
    setQuickBusy(true);
    try{
      const session=await currentFirebaseSession();
      if(!session||session.uid!==currentUser.id)throw Error("Administrator session unavailable. Sign in again.");
      const response=await fetch(firebaseFunctionUrl("receiveWarehouseInventory"),{
        method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+session.idToken},
        body:JSON.stringify({lots:records.map(r=>({product:r.product,lotCode:r.lotCode,receivedAt:r.receivedAt,bestBy:r.bestBy,location:r.location,cases:r.onHand}))}),
      });
      const result=await response.json().catch(()=>null) as {ok?:boolean;lots?:InventoryLot[];replayed?:boolean;message?:string}|null;
      if(!response.ok||!result?.ok||!Array.isArray(result.lots)||result.lots.length!==records.length)
        throw Error(result?.message||"Receipt not confirmed. Keep the same lot codes and retry only after reviewing Inventory.");
      const sync=await momentumStorage.refreshKeys([COMMERCIAL_KEY,INVENTORY_LEDGER_STORAGE_KEY]);
      setSelectedLotId(result.lots[0].id);
      setQuickNotice((result.replayed?"Existing receipt confirmed: ":"Receipt saved: ")+totalCases+" cases across "+records.length+" lots."+(!sync.ok?" Reload Inventory to refresh your device. Do not create another receipt.":""));
      setQuickOpen(false);
    }catch(e){setQuickError(e instanceof Error?e.message:"Inventory receipt not confirmed.");}
    finally{setQuickBusy(false);}
  };

  return (
    <div className="page page--inventory">
      <PageHeader eyebrow="Supply chain" title="Inventory" actions={currentUser?.role==="Administrator"?<><Button variant="gold" icon={<Plus size={17}/>} onClick={openQuickAdd}>Quick add inventory</Button><Button variant="secondary" onClick={()=>setQaOpen(true)}>Live QA products</Button></>:undefined}/>
      {quickNotice&&<div className="form-callout"><CheckCircle2 size={17}/><p>{quickNotice}</p></div>}
      <div className="inventory-kpis">
        <div><span><Boxes size={19} /></span><div><small>Company custody</small><strong>{onHand} cases</strong></div></div>
        <div><span><CheckCircle2 size={19} /></span><div><small>Warehouse available</small><strong>{available} cases</strong></div></div>
        <div><span><ClipboardCheck size={19} /></span><div><small>Reserved</small><strong>{reserved} cases</strong></div></div>
        <div><span><ShieldAlert size={19} /></span><div><small>Quality hold custody</small><strong>{held} cases</strong></div></div>
      </div>
      <Section title="Lot inventory" description="Quantity comes from recorded custody movements and reservations. Select a lot to review its physical position and disposition." className="lot-panel">
        <div className="lot-table lot-table--head"><span>Lot</span><span>Status</span><span>Company custody</span><span>Available</span><span>Best by</span><span /></div>
        {scope.inventory.map((lot) => (
          <button key={lot.id} className={`lot-table ${selectedLot?.id === lot.id ? "is-selected" : ""}`} onClick={() => setSelectedLotId(lot.id)}>
            <span><strong>{lot.lotCode}</strong><small>{lot.product}</small></span>
            <span><StatusPill tone={lot.status === "Available" ? "success" : lot.status === "Quality hold" ? "danger" : "warning"}>{lot.status}</StatusPill></span>
            <span>{companyQtyFor(lot.id)}</span><span>{availableFor(lot.id,lot.status)}</span><span>{formatDate(lot.bestBy, { month:"short", year:"numeric" })}</span><ChevronRight size={16} />
          </button>
        ))}
        {selectedLot && (
          <div className="lot-detail">
            <div><Warehouse size={19} /><span><small>Current custody</small><strong>{selectedCustody.length?selectedCustody.map(({node,qty})=>`${node.name}: ${qty} cs`).join(" · "):"No active custody balance"}</strong></span></div>
            <div><PackageOpen size={19} /><span><small>Product</small><strong>{selectedLot.product}</strong></span></div>
            <div><CalendarClock size={19} /><span><small>Received</small><strong>{formatDate(selectedLot.receivedAt)}</strong></span></div>
            {selectedLot.status === "Quality hold" && currentUser && ["Administrator","Operations"].includes(currentUser.role) && <button onClick={() => setHoldOpen(true)}><ShieldAlert size={16} /> Resolve hold</button>}
            {selectedLot.holdDecision && <div className="lot-decision"><ShieldAlert size={16}/><span><small>Latest disposition review</small><strong>{selectedLot.holdDecision}</strong></span></div>}
          </div>
        )}
      </Section>
      {qaOpen&&<Suspense fallback={<p>Loading QA catalog…</p>}><LiveQaSkuManager open={qaOpen} onClose={()=>setQaOpen(false)}/></Suspense>}
      <Modal open={quickOpen} title="Quick add inventory" description="Administrator-only opening receipt. Enter only quantities physically in company custody. Lot code and best-by date are required so inventory stays auditable and usable for fulfillment." onClose={()=>{if(!quickBusy)setQuickOpen(false)}} footer={<><Button variant="ghost" disabled={quickBusy} onClick={()=>setQuickOpen(false)}>Cancel</Button><Button type="submit" disabled={quickBusy} form="quick-inventory-form" variant="primary">{quickBusy?"Saving receipt…":"Add inventory"}</Button></>}>
        <form id="quick-inventory-form" className="form-grid" onSubmit={submitQuickAdd}>
          <Field label="Received date"><input type="date" required value={receivedAt} onChange={(event)=>setReceivedAt(event.target.value)}/></Field>
          <Field label="Receiving location"><input required value={receiptLocation} onChange={(event)=>setReceiptLocation(event.target.value)} placeholder="Phoenix warehouse"/></Field>
          <div className="field--full form-callout"><Boxes size={17}/><p>Leave Cases blank for any product you are not receiving. Product names come from the verified Golden Eagle SKU master. Historical purchase-order quantities are reference only and never load into current on-hand inventory.</p></div>
          {quickRows.map((row,index)=><div key={`${row.product}-${index}`} className="field--full form-grid">
            <Field label="Product"><select value={row.product} onChange={(event)=>updateQuickRow(index,{product:event.target.value})}>{quickProducts.map((product)=><option value={product} key={product}>{product}</option>)}</select></Field>
            <Field label="Cases"><input type="number" min="1" step="1" value={row.cases} onChange={(event)=>updateQuickRow(index,{cases:event.target.value})} placeholder="0"/></Field>
            <Field label="Lot / receipt code"><input value={row.lotCode} onChange={(event)=>updateQuickRow(index,{lotCode:event.target.value})} placeholder="Printed lot or internal receipt code"/></Field>
            <Field label="Best by"><input type="date" value={row.bestBy} onChange={(event)=>updateQuickRow(index,{bestBy:event.target.value})}/></Field>
          </div>)}
          {quickError&&<p className="form-error field--full" role="alert">{quickError}</p>}
        </form>
      </Modal>
      <Modal open={holdOpen} title={`Review ${selectedLot?.lotCode ?? "quality hold"}`} description="Retaining the hold leaves custody in Quality Hold. Releasing it records the physical move from Quality Hold to Warehouse and then makes the lot sellable." onClose={() => setHoldOpen(false)} footer={<><Button variant="ghost" onClick={() => setHoldOpen(false)}>Cancel</Button><Button type="submit" form="hold-form" variant={decision === "Release" ? "primary" : "secondary"}>Record decision</Button></>}>
        <form id="hold-form" className="form-grid" onSubmit={submitHold}><Field label="Disposition"><select value={decision} onChange={event => setDecision(event.target.value as "Release"|"Retain")}><option value="Retain">Retain hold</option><option value="Release">Release hold</option></select></Field><Field label="Cases currently held"><input value={selectedLot?Math.max(0,nodeLotBalance(ledger,holdNodeId,selectedLot.id)):0} disabled/></Field><Field label="Reason and evidence reviewed" className="field--full"><textarea rows={4} required value={reason} onChange={event => { setReason(event.target.value); setError(""); }} placeholder="Why is this disposition appropriate?"/></Field>{selectedLot?.holdReason && <div className="form-callout field--full"><ShieldAlert size={17}/><p>Hold reason: {selectedLot.holdReason}</p></div>}{error && <p className="form-error field--full" role="alert">{error}</p>}</form>
      </Modal>
    </div>
  );
}

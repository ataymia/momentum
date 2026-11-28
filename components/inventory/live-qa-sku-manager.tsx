"use client";
import {useEffect,useState} from "react";
import {currentFirebaseSession} from "../../lib/firebase-auth-rest";
import {getFirestoreDocument,listFirestoreCollection} from "../../lib/firebase-firestore-rest";
import {firebaseFunctionUrl} from "../../lib/firebase-functions";
import {useFirebaseSessionOptional} from "../../lib/firebase-session-context";
import {useWorkspace} from "../../lib/workspace-context";
import {registerLiveTestSkus} from "../../lib/product-catalog";
import {Button,Field,Modal} from "../ui";

type QaProduct={id:string;description:string;shortName:string;casePack:number;active:boolean;testOnly:boolean;environment:string};
type QaStock={skuId:string;onHand:number;reserved:number};
const nonce=()=>("qa-live-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,12));

export function LiveQaSkuManager({open,onClose}:{open:boolean;onClose:()=>void}){
 const {currentUser,scope}=useWorkspace();
 const firebase=useFirebaseSessionOptional();
 const [products,setProducts]=useState<QaProduct[]>([]);
 const [selected,setSelected]=useState("");
 const [description,setDescription]=useState("QA Live Test Product");
 const [shortName,setShortName]=useState("QA Test");
 const [casePack,setCasePack]=useState(24);
 const [cases,setCases]=useState(20);
 const [stock,setStock]=useState<QaStock|null>(null);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState("");
 const [error,setError]=useState("");
 const load=async()=>{
  if(!open||currentUser?.role!=="Administrator")return;
  try{
   const records=(await listFirestoreCollection<QaProduct>("liveTestProducts"))
    .filter(item=>item.testOnly&&item.environment==="production"&&item.active);
   setProducts(records);
   registerLiveTestSkus(records);
   setSelected(old=>records.some(x=>x.id===old)?old:records[0]?.id??"");
  }catch{setError("Live QA catalog unavailable. Verify access and Firestore rules.")}
 };
 useEffect(()=>{
  if(!open||currentUser?.role!=="Administrator")return;
  let cancelled=false;
  listFirestoreCollection<QaProduct>("liveTestProducts")
   .then(records=>{
    if(cancelled)return;
    const verified=records.filter(item=>item.testOnly&&item.environment==="production"&&item.active);
    setProducts(verified);registerLiveTestSkus(verified);
    setSelected(old=>verified.some(x=>x.id===old)?old:verified[0]?.id??"");
   })
   .catch(()=>{if(!cancelled)setError("Live QA catalog unavailable. Verify access and Firestore rules.");});
  return()=>{cancelled=true;};
 },[open,currentUser?.role]);
 useEffect(()=>{
  if(!open||!selected)return;
  let active=true;
  getFirestoreDocument<QaStock>("liveTestInventory/"+selected)
   .then(next=>{if(active)setStock(next);})
   .catch(()=>{if(active)setError("Could not read virtual QA cases.")});
  return()=>{active=false};
 },[selected,open]);
 const submit=async(action:"createSku"|"receive")=>{
  if(busy)return;
  setError("");setMessage("");
  const token=firebase?.session?.idToken;
  if(!token){setError("An active Administrator session is required.");return;}
  const skuId=action==="createSku"?nonce():selected;
  if(action==="createSku"&&(!description.trim()||!shortName.trim()||!Number.isInteger(casePack)||casePack<1)){
   setError("Enter a test-only product name, short label and case pack.");return;
  }
  if(action==="receive"&&(!Number.isInteger(cases)||cases<1||cases>10000)){
   setError("Virtual cases must be 1 to 10,000.");return;
  }
  setBusy(true);
  try{
   const response=await fetch(firebaseFunctionUrl("liveTestProductWorkflow"),{
    method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},
    body:JSON.stringify({action,skuId,requestId:nonce(),
     ...(action==="createSku"?{description:description.trim(),shortName:shortName.trim(),casePack,testOnly:true}:
      {cases})}),
   });
   const result=await response.json().catch(()=>null) as {ok?:boolean;onHand?:number;message?:string}|null;
   if(!response.ok||!result?.ok)throw Error(result?.message||"QA action was not confirmed.");
   if(action==="createSku"){await load();setSelected(skuId);setMessage("Live QA SKU added to the production order selector. No real stock was received.");}
   else{setStock(old=>old?{...old,onHand:result.onHand??old.onHand}:old);
    setMessage("Virtual QA cases added. Physical warehouse inventory is unchanged.");}
  }catch(e){setError(e instanceof Error?e.message:"Live QA action failed.");}
  finally{setBusy(false);}
 };
 const seedFixtures=async()=>{
  if(busy||currentUser?.role!=="Administrator")return;
  setBusy(true);setError("");setMessage("");
  const fixtures=[
   {skuId:"qa-live-workflow-fixture-a",description:"QA Workflow Fixture A",shortName:"QA Fixture A"},
   {skuId:"qa-live-workflow-fixture-b",description:"QA Workflow Fixture B",shortName:"QA Fixture B"},
  ];
  try{
   const request=async(payload:Record<string,unknown>)=>{
    const session=await currentFirebaseSession();
    if(!session||session.uid!==firebase?.session?.uid)throw Error("Administrator session changed. Sign in again.");
    const response=await fetch(firebaseFunctionUrl("liveTestProductWorkflow"),{
     method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+session.idToken},
     body:JSON.stringify(payload),
    });
    const receipt=await response.json().catch(()=>null) as {ok?:boolean;message?:string}|null;
    if(!response.ok||receipt?.ok!==true)throw Error(receipt?.message||"QA fixture action not confirmed.");
   };
   const balances:string[]=[];
   for(const fixture of fixtures){
    const path="liveTestProducts/"+fixture.skuId;
    let product=await getFirestoreDocument<QaProduct>(path);
    if(!product){
     await request({action:"createSku",...fixture,casePack:24,testOnly:true,requestId:fixture.skuId+"-create"});
     product=await getFirestoreDocument<QaProduct>(path);
    }
    if(!product||product.id!==fixture.skuId||product.description!==fixture.description||
      product.shortName!==fixture.shortName||product.casePack!==24||!product.active||
      product.testOnly!==true||product.environment!=="production")
      throw Error("Existing fixture does not match the expected isolated QA SKU. Nothing further was added.");
    // Stable receipt IDs are enforced by the existing trusted receive transaction.
    // A retry after failure or later use does not refill or double these quantities.
    await request({action:"receive",skuId:fixture.skuId,cases:100,requestId:fixture.skuId+"-opening-100"});
    const saved=await getFirestoreDocument<QaStock>("liveTestInventory/"+fixture.skuId);
    if(!saved||saved.skuId!==fixture.skuId||!Number.isInteger(saved.onHand)||!Number.isInteger(saved.reserved))
      throw Error("Fixture receipt sent but virtual stock readback not verified. Retry this same setup, not a manual receipt.");
    balances.push(fixture.shortName+": "+saved.onHand+" virtual cases, "+saved.reserved+" reserved");
   }
   await load();setSelected(fixtures[0].skuId);
   setStock(await getFirestoreDocument<QaStock>("liveTestInventory/"+fixtures[0].skuId));
   setMessage("Verified: "+balances.join("; ")+". Opening receipts are repeat-safe. No physical inventory changed.");
  }catch(e){setError((e instanceof Error?e.message:"Fixture setup incomplete.")+" You may safely retry the same setup.");}
  finally{setBusy(false);}
 };
 const advance=async(orderId:string)=>{
  if(busy||!selected)return;
  const token=firebase?.session?.idToken;
  if(!token){setError("Administrator session required.");return;}
  setBusy(true);setError("");setMessage("");
  try{
   const response=await fetch(firebaseFunctionUrl("liveTestProductWorkflow"),{
    method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},
    body:JSON.stringify({action:"advance",skuId:selected,orderId,requestId:nonce()}),
   });
   const result=await response.json().catch(()=>null) as {ok?:boolean;status?:string;message?:string;onHand?:number}|null;
   if(!response.ok||result?.ok!==true)throw Error(result?.message||"Virtual fulfillment not saved.");
   setMessage("QA order advanced to "+result.status+". Refresh Orders to see its saved status.");
   const updated=await getFirestoreDocument<QaStock>("liveTestInventory/"+selected);
   setStock(updated);
  }catch(e){setError(e instanceof Error?e.message:"QA fulfillment failed.");}
  finally{setBusy(false);}
 };
 const testOrders=scope.orders.filter(order=>order.testOnly===true&&order.testSkuId===selected);
 if(currentUser?.role!=="Administrator")return null;
 return <Modal open={open} title="Live QA products and virtual cases"
  description="These SKUs are test-only, priced at $0, and never enter physical inventory, receivables or commissions. The current connected commercial intake excludes them."
  wide onClose={()=>{if(!busy)onClose()}}
  footer={<Button variant="ghost" disabled={busy} onClick={onClose}>Close</Button>}>
   <div className="form-grid">
    <div className="field--full"><strong>Workflow QA stock setup</strong><p>Create two isolated QA fixtures, each with a single opening receipt of 100 virtual cases. Repeated setup never adds another opening receipt. The connected commercial intake currently excludes QA SKUs, so this is not full order-to-cash testing.</p><Button type="button" disabled={busy} onClick={()=>void seedFixtures()}>Set up 200 virtual QA cases</Button></div>
    <div className="field--full"><strong>Create live internal test SKU</strong></div>
    <Field label="Product name"><input maxLength={120} value={description} onChange={e=>setDescription(e.target.value)}/></Field>
    <Field label="Short label"><input maxLength={48} value={shortName} onChange={e=>setShortName(e.target.value)}/></Field>
    <Field label="Units per case"><input type="number" min="1" max="1000" value={casePack} onChange={e=>setCasePack(Number(e.target.value))}/></Field>
    <Button type="button" disabled={busy} onClick={()=>void submit("createSku")}>Create live QA SKU</Button>
    <div className="field--full"><strong>Virtual stock only</strong></div>
    <Field label="Test product"><select value={selected} onChange={e=>setSelected(e.target.value)}>
      {products.map(product=><option key={product.id} value={product.id}>{product.description} (QA only)</option>)}
    </select></Field>
    <Field label="Virtual cases to add"><input type="number" min="1" max="10000" value={cases} onChange={e=>setCases(Number(e.target.value))}/></Field>
    <div className="field--full"><p>Virtual on-hand: {stock?.onHand??"Not loaded"} cases. Reserved: {stock?.reserved??0} cases.</p></div>
    <Button type="button" disabled={busy||!selected} onClick={()=>void submit("receive")}>Add virtual test cases</Button>
    <div className="field--full"><strong>Live order pipeline tests</strong><p>Existing internal QA orders can advance using virtual fulfillment. Creating a new connected QA order and testing invoice/payment handoffs require a separate authorized test pathway.</p>
      {testOrders.map(order=><div className="form-callout" key={order.id}>
       <p>{order.number} · {order.cases} virtual cases · {order.status} · $0</p>
       {["Approved","Allocated","Out for delivery"].includes(order.status)&&
        <Button disabled={busy} size="sm" onClick={()=>void advance(order.id)}>
         {order.status==="Approved"?"Reserve virtual cases":order.status==="Allocated"?"Move virtual cases out for delivery":"Confirm virtual delivery"}
        </Button>}
      </div>)}
    </div>
    {error&&<p className="form-error field--full" role="alert">{error}</p>}
    {message&&<p className="form-notice field--full" role="status">{message}</p>}
   </div>
 </Modal>;
}

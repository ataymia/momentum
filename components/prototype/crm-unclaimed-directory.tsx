"use client";
import {useMemo,useRef,useState} from "react";
import {canClaimUnassignedProspect} from "../../lib/access";
import {useWorkspace} from "../../lib/workspace-context";
import {useCrm} from "../../lib/crm-context";
import {useRuntimeMode} from "../../lib/runtime-mode";
import {useFirebaseSessionOptional} from "../../lib/firebase-session-context";
import {changeConnectedCrmLead} from "../../lib/firebase-crm-lead";
import {momentumStorage} from "../../lib/persistence";
import {navigateToRoute} from "../../lib/navigation-store";
import type {Account} from "../../lib/types";

const pageSize=50;
const leadStage=(a:Account)=>["Prospect","Qualified","Sampled"].includes(a.stage);
type View="leads"|"accounts"|"contacts";

export function CrmUnclaimedDirectory(){
  const {scope,currentUser,claimUnassignedProspect}=useWorkspace();
  const {crm}=useCrm();
  const {isDemo}=useRuntimeMode();
  const firebase=useFirebaseSessionOptional();
  const [view,setView]=useState<View>("accounts"),[query,setQuery]=useState(""),[page,setPage]=useState(1);
  const [busy,setBusy]=useState(""),[notice,setNotice]=useState("");
  const requests=useRef(new Map<string,string>());
  const pool=useMemo(()=>scope.accounts.filter(a=>!a.ownerId),[scope.accounts]);
  const contacts=useMemo(()=>{
    const byLocation=new Map<string,string[]>(),byCustomer=new Map<string,string[]>();
    for(const contact of crm.contacts){
      if(!contact.active)continue;
      const index=contact.locationId?byLocation:byCustomer;
      const id=contact.locationId??contact.customerId;
      const value=[contact.name,contact.role,contact.email,contact.phone].filter(Boolean).join(" · ");
      index.set(id,[...(index.get(id)??[]),value]);
    }
    return new Map(pool.map(a=>[a.id,[...new Set([
      ...[a.contactName].filter(Boolean),...(byLocation.get(a.id)??[]),
      ...(a.customerId?byCustomer.get(a.customerId)??[]:[])
    ])]]));
  },[pool,crm.contacts]);
  const [sort,setSort]=useState<"business"|"location"|"contacts"|"stage"|"orders"|"cases"|"last">("cases");
  const [ascending,setAscending]=useState(false);
  const [history,setHistory]=useState("all");
  const summaries=useMemo(()=>{
    const byId=new Map<string,{count:number;cases:number;last:string}>();
    for(const o of scope.orders){
      if(o.testOnly||!["Approved","Allocated","Out for delivery","Delivered","Paid"].includes(o.status))continue;
      const prior=byId.get(o.accountId)??{count:0,cases:0,last:""};
      byId.set(o.accountId,{count:prior.count+1,cases:prior.cases+o.cases,last:o.placedAt>prior.last?o.placedAt:prior.last});
    }
    return byId;
  },[scope.orders]);
  const records=useMemo(()=>{
    const q=query.trim().toLowerCase();
    return pool.filter(a=>(view!=="leads"||(leadStage(a)&&!summaries.has(a.id)&&!a.lifetimeCases))&&(history==="all"||(history==="ordered"?summaries.has(a.id):!summaries.has(a.id)))&&(view!=="contacts"||Boolean(contacts.get(a.id)?.length))&&
      (!q||[a.name,a.locationName,a.location,a.streetAddress,a.postalCode,a.phone,a.email,...(contacts.get(a.id)??[])].join(" ").toLowerCase().includes(q)))
      .sort((a,b)=>{
        const value=(item:Account):string|number=>{
          const h=summaries.get(item.id);
          if(sort==="orders")return h?.count??0;
          if(sort==="cases")return h?.cases??0;
          if(sort==="last")return h?.last??"";
          if(sort==="location")return item.location;
          if(sort==="contacts")return (contacts.get(item.id)??[]).join(" ");
          if(sort==="stage")return (h||item.lifetimeCases>0)&&leadStage(item)?"Historical customer":item.stage;
          return item.name;
        };
        const x=value(a),y=value(b),cmp=typeof x==="number"&&typeof y==="number"?x-y:String(x).localeCompare(String(y),undefined,{numeric:true});
        return (ascending?1:-1)*cmp||a.name.localeCompare(b.name)||a.id.localeCompare(b.id);
      });
  },[pool,contacts,view,query,history,summaries,sort,ascending]);
  const header=(key:typeof sort,label:string)=><th aria-sort={sort===key?(ascending?"ascending":"descending"):"none"}><button type="button" onClick={()=>{setAscending(sort===key?!ascending:key==="business"||key==="location"||key==="stage"||key==="contacts");setSort(key);setPage(1);}}>{label}{sort===key?(ascending?" ↑":" ↓"):""}</button></th>;
  const totalPages=Math.max(1,Math.ceil(records.length/pageSize)),currentPage=Math.min(page,totalPages);
  const visible=records.slice((currentPage-1)*pageSize,currentPage*pageSize);
  const claim=async(account:Account)=>{
    if(busy||!currentUser||!canClaimUnassignedProspect(currentUser,account))return;
    setBusy(account.id);setNotice("");
    try{
      if(isDemo&&momentumStorage.mode()==="local"){
        if(!claimUnassignedProspect(account.id))throw new Error("Claim rejected. Refresh and review the record.");
      }else{
        if(!firebase?.session)throw new Error("Sign in with an active sales account.");
        const requestId=requests.current.get(account.id)??crypto.randomUUID().replaceAll("-","");
        requests.current.set(account.id,requestId);
        const receipt=await changeConnectedCrmLead(firebase.session,{
          action:"Transfer",accountId:account.id,expectedOwnerId:"",targetUid:currentUser.id,
          reason:"Representative claimed unassigned CRM record",
        },requestId);
        if(!receipt.readbackVerified)throw new Error("Claim receipt returned, but ownership is not yet verified. Refresh before trying again.");
        const refreshed=await momentumStorage.refreshKeys(["momentum-demo-workspace-v5","momentum-crm-v1","momentum-commercial-controls-v1"]);
        if(!refreshed.ok)throw new Error("Claim saved and verified, but this workspace has not synchronized. Refresh before trying again.");
      }
      requests.current.delete(account.id);
      setNotice(account.name+" is now assigned to you. Open it in your regular CRM directory.");
    }catch(error){
      setNotice(error instanceof Error?error.message:"Claim not confirmed. Refresh the CRM before retrying.");
      if(!isDemo)await momentumStorage.refreshKeys(["momentum-demo-workspace-v5","momentum-crm-v1","momentum-commercial-controls-v1"]).catch(()=>undefined);
    }finally{setBusy("");}
  };
  return <main className="prototype-workspace">
    <header className="prototype-heading"><h1>Unclaimed CRM</h1>
      <p>Find unassigned legacy businesses and their linked contacts without cluttering your assigned CRM directories. Claim a record once to bring its original business and contacts into your workspace.</p></header>
    <section className="prototype-panel">
      <nav className="prototype-controls" aria-label="Unclaimed record types">
        {([["leads","Unclaimed leads"],["contacts","Unclaimed contacts"],["accounts","Unclaimed accounts"]] as const).map(([key,label])=><button key={key} type="button" aria-pressed={view===key} onClick={()=>{setView(key);setPage(1);}}>{label}</button>)}
      </nav>
      <div className="prototype-controls"><label>Search unclaimed CRM <input value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}} placeholder="Business, contact, address, ZIP or phone"/></label>
        <label>Order history <select value={history} onChange={e=>{setHistory(e.target.value);setPage(1);}}><option value="all">All</option><option value="ordered">Has qualifying orders</option><option value="none">No qualifying orders recorded</option></select></label><button type="button" onClick={()=>{setQuery("");setHistory("all");setPage(1);}}>Clear filters</button></div>
      <p className="prototype-note">{records.length.toLocaleString()} matching business locations · Page {currentPage} of {totalPages}</p>
      {notice&&<p role="status">{notice}</p>}
      <div className="prototype-table-scroll"><table className="prototype-table"><thead><tr>{header("business","Business")}{header("location","Location")}{header("contacts","Contacts")}{header("stage","Stage")}{header("orders","Orders")}{header("cases","Cases ordered")}{header("last","Last order") }<th>Assignment</th></tr></thead>
        <tbody>{visible.map(a=><tr key={a.id}>
          <td><button type="button" className="prototype-link" onClick={()=>navigateToRoute("/sales/customers/"+encodeURIComponent(a.id))}>{a.name}</button>{a.locationName&&a.locationName!==a.name&&<small> · {a.locationName}</small>}</td>
          <td>{[a.streetAddress,a.location,a.postalCode].filter(Boolean).join(" · ")}</td>
          <td>{(contacts.get(a.id)??[]).join("; ")||"Not recorded"}</td>
          <td>{(summaries.has(a.id)||a.lifetimeCases>0)&&leadStage(a)?"Historical customer":a.stage}</td><td>{summaries.get(a.id)?.count??0}</td><td>{summaries.get(a.id)?.cases??0}</td><td>{summaries.get(a.id)?.last.slice(0,10)||"—"}</td>
          <td>{canClaimUnassignedProspect(currentUser,a)?<button type="button" disabled={Boolean(busy)} onClick={()=>void claim(a)}>{busy===a.id?"Claiming…":"Claim for myself"}</button>:<button type="button" onClick={()=>navigateToRoute("/sales/customers/"+encodeURIComponent(a.id))}>Review record</button>}</td>
        </tr>)}</tbody></table></div>
      {!records.length&&<p className="prototype-empty">No unclaimed records match this view.</p>}
      <div className="prototype-controls"><button type="button" disabled={currentPage<=1} onClick={()=>setPage(currentPage-1)}>Previous</button><span>Page {currentPage} of {totalPages}</span><button type="button" disabled={currentPage>=totalPages} onClick={()=>setPage(currentPage+1)}>Next</button></div>
      <p className="prototype-note">Claiming preserves the original account, linked contacts and historical sales credit. Order totals include approved through paid orders, excluding drafts, pending approval, cancellations and tests. Historical customers retain their saved lifecycle and previous sales credit.</p>
    </section>
  </main>;
}

"use client";

import {useEffect,useMemo,useState} from "react";
import {ArrowUpDown,Search} from "lucide-react";
import {useWorkspace} from "../../lib/workspace-context";
import {accountLifecycleIndex,customerDirectoryRows,sortCustomerDirectory,type CustomerSort} from "../../lib/crm-account-lifecycle";
import {arizonaDateKey} from "../../lib/date-time";
import {SidebarRouteLink} from "../navigation/sidebar-route-link";
import {downloadCsv} from "../../lib/browser-export";

const pageSize=50;
const columns=["business","location","contact","stage","representative","orders","cases","firstOrder","lastOrder","created"] as const;

export function CrmCustomersDirectory(){
  const {scope,data,currentUser}=useWorkspace();
  const [query,setQuery]=useState(""),[stage,setStage]=useState("all"),[rep,setRep]=useState("all");
  const [from,setFrom]=useState(""),[through,setThrough]=useState("");
  const [sort,setSort]=useState<CustomerSort>("lastOrderDate"),[ascending,setAscending]=useState(false);
  const [page,setPage]=useState(1),[asOf,setAsOf]=useState(arizonaDateKey);
  useEffect(()=>{const timer=setInterval(()=>setAsOf(arizonaDateKey()),60_000);return()=>clearInterval(timer);},[]);
  const history=useMemo(()=>accountLifecycleIndex(scope.orders,asOf),[scope.orders,asOf]);
  const customers=useMemo(()=>customerDirectoryRows(scope.accounts,history,currentUser),[scope.accounts,history,currentUser]);
  const names=useMemo(()=>new Map(data.users.map(u=>[u.id,u.name])),[data.users]);
  const records=useMemo(()=>sortCustomerDirectory(customers.filter(({account:a,history:h})=>
    (stage==="all"||h.stage===stage)&&(rep==="all"||a.ownerId===rep)&&
    (!from||Boolean(h.lastOrderDate&&h.lastOrderDate>=from))&&(!through||Boolean(h.lastOrderDate&&h.lastOrderDate<=through))&&
    [a.name,a.locationName,a.location,a.streetAddress,a.postalCode,a.contactName,a.email,a.phone,a.mobilePhone,names.get(a.ownerId)].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  ),sort,ascending,names),[customers,stage,rep,from,through,query,sort,ascending,names]);
  const pages=Math.max(1,Math.ceil(records.length/pageSize)),currentPage=Math.min(page,pages);
  const visible=records.slice((currentPage-1)*pageSize,currentPage*pageSize);
  const ownerIds=[...new Set(customers.map(r=>r.account.ownerId))].sort((a,b)=>(names.get(a)??"Unassigned").localeCompare(names.get(b)??"Unassigned"));
  const heading=(field:CustomerSort,label:string)=><th scope="col" aria-sort={sort===field?(ascending?"ascending":"descending"):"none"}><button type="button" aria-label={"Sort customers by "+label} onClick={()=>{if(sort===field)setAscending(v=>!v);else{setSort(field);setAscending(true);}setPage(1);}}>{label} <ArrowUpDown size={14}/>{sort===field?(ascending?" ↑":" ↓"):""}</button></th>;
  if(!currentUser||!["Administrator","Sales Manager","Sales Representative"].includes(currentUser.role))return <div className="prototype-empty">Employee sales access is required.</div>;
  return <div className="prototype-workspace"><header className="prototype-heading"><h1>Customers</h1><p>Accounts with submitted sales orders, including inactive customers. Open any business to review its existing account profile.</p></header>
    <section className="prototype-panel" aria-label="Customer directory">
      <div className="prototype-metrics"><div><small>Customers in scope</small><strong>{customers.length}</strong></div><div><small>Active customers</small><strong>{customers.filter(r=>r.history.stage==="Customer").length}</strong></div><div><small>Inactive (90+ days)</small><strong>{customers.filter(r=>r.history.stage==="Inactive").length}</strong></div></div>
      <div className="prototype-controls">
        <label className="prototype-search"><Search size={16}/><input type="search" aria-label="Search customers" placeholder="Business, address, contact, ZIP or rep" value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}}/></label>
        <label>Stage <select aria-label="Filter customers by stage" value={stage} onChange={e=>{setStage(e.target.value);setPage(1);}}><option value="all">All customers</option><option>Customer</option><option>Inactive</option></select></label>
        <label>Representative <select aria-label="Filter customers by representative" value={rep} onChange={e=>{setRep(e.target.value);setPage(1);}}><option value="all">All accessible representatives</option>{ownerIds.map(id=><option key={id} value={id}>{names.get(id)??"Unassigned"}</option>)}</select></label>
        <label>Last order from <input type="date" value={from} onChange={e=>{setFrom(e.target.value);setPage(1);}}/></label>
        <label>Through <input type="date" value={through} onChange={e=>{setThrough(e.target.value);setPage(1);}}/></label>
        <button type="button" onClick={()=>{setQuery("");setStage("all");setRep("all");setFrom("");setThrough("");setSort("lastOrderDate");setAscending(false);setPage(1);}}>Clear filters</button>
        <button type="button" disabled={!records.length} onClick={()=>downloadCsv("momentum-visible-customers.csv",records.map(({account:a,history:h})=>({business:a.name,location:a.location,contact:a.contactName,stage:h.stage,representative:names.get(a.ownerId)??"Unassigned",orders:h.orderCount,cases:h.totalCases,firstOrder:h.firstOrderDate??"",lastOrder:h.lastOrderDate??"",created:a.createdAt??""})),columns)}>Download filtered customers CSV</button>
      </div>
      <p role="status" className="prototype-note">{records.length} matching customer records · Page {currentPage} of {pages}</p>
      <div className="prototype-table-scroll"><table className="prototype-table"><thead><tr>{heading("name","Business")}{heading("location","Location")}{heading("contactName","Contact")}{heading("stage","Stage")}{heading("ownerId","Assigned rep")}{heading("orderCount","Orders")}{heading("totalCases","Cases ordered")}{heading("firstOrderDate","First order")}{heading("lastOrderDate","Last order")}{heading("createdAt","Account created")}</tr></thead>
        <tbody>{visible.map(({account:a,history:h})=><tr key={a.id}><td><SidebarRouteLink path={"/sales/customers/"+encodeURIComponent(a.id)} active={false} className="prototype-link">{a.name}</SidebarRouteLink></td><td>{a.location}{a.streetAddress&&<small className="prototype-description">{a.streetAddress} {a.postalCode}</small>}</td><td>{a.contactName||"Not recorded"}</td><td>{h.stage}</td><td>{names.get(a.ownerId)??"Unassigned"}</td><td>{h.orderCount}</td><td>{h.totalCases}</td><td>{h.firstOrderDate}</td><td>{h.lastOrderDate}</td><td>{a.createdAt?.slice(0,10)||"Not recorded"}</td></tr>)}</tbody>
      </table></div>
      {!records.length&&<div className="prototype-empty">No customers match the current filters.</div>}
      <div className="prototype-controls"><button type="button" disabled={currentPage<=1} onClick={()=>setPage(currentPage-1)}>Previous</button><span>Page {currentPage} of {pages}</span><button type="button" disabled={currentPage>=pages} onClick={()=>setPage(currentPage+1)}>Next</button></div>
      <p className="prototype-note">Stages and counts use sales orders, not payment status. Draft, cancelled and test-only sales are excluded. Inactive begins 90 Arizona calendar days after the last submitted sales order. Even one case counts.</p>
    </section>
  </div>;
}

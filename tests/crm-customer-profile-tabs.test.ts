import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
// Functions are CommonJS; use the same module boundary the Functions build uses.
const {canAccessCommentThread,validCommentText}=createRequire(import.meta.url)("../functions/src/crm-comment-policy.ts") as typeof import("../functions/src/crm-comment-policy");
import {readFileSync} from "node:fs";
import {recordRouteMatch} from "../lib/navigation-route-contract";
import {canVisitRoute} from "../lib/navigation-route-registry";
import type {WorkspaceUser} from "../lib/types";


const hub=()=>readFileSync("components/prototype/operations-hub.tsx","utf8");
const sections=()=>readFileSync("components/prototype/crm-customer-record-sections.tsx","utf8");

test("customer profile provides Overview, Comments, Transactions, Mails, Statements, Locations, Documents, Reps, and Activity",()=>{
 const source=hub();
 for(const key of ["overview","comments","transactions","mails","statements","locations","documents","representatives","activity"]){
   assert.match(source,new RegExp('key:"'+key+'"'));
 }
 assert.match(source,/tab==="documents"&&<CrmCustomerDocuments/);
 assert.match(source,/tab==="representatives"&&<CrmCustomerRepresentatives/);
 assert.match(source,/tab==="activity"&&<CrmCustomerActivity/);
});

test("internal activity is per visible location, excludes seeded mirrors and blocks customer login",()=>{
 const s=sections();
 assert.match(s,/canonicalActivities\.filter\(a=>a\.accountId&&ids\.has\(a\.accountId\)\)/);
 assert.match(s,/crm\.interactions\.filter\(item=>ids\.has\(item\.locationId\)&&!canonicalIds\.has\(item\.id\)\)/);
 assert.match(s,/currentUser\.role==="Customer"/);
 assert.match(s,/downloadCsv\("momentum-customer-activity\.csv"/);
 assert.match(s,/Customer activity from/);
 assert.match(s,/Customer activity through/);
});

test("document tab accurately distinguishes missing attachments from verification without fake downloads",()=>{
 const s=sections();
 assert.match(s,/taxDocumentType/);
 assert.match(s,/taxExemptionStatus/);
 assert.match(s,/onboardingPackageStatus/);
 assert.match(s,/No authenticated document vault/);
 assert.match(s,/does not create, sign, verify or download documents/);
 assert.doesNotMatch(s,/getDownloadURL\(|uploadBytes\(|document\.fileURL/);
});

test("rep history is scoped, historical and separate from current owner and order credit",()=>{
 const s=sections();
 assert.match(s,/crm\.responsibilityHistory\.filter\(event=>ids\.has\(event\.locationId\)\)/);
 assert.match(s,/a\.originatorId/);
 assert.match(s,/a\.ownerId/);
 assert.match(s,/a\.closerId/);
 assert.match(s,/Transfers cannot rewrite old orders/);
 assert.doesNotMatch(s,/transferAccountResponsibility\(/);
});

test("customer Documents, Representatives and Activity tabs have authorized deep-link routes",()=>{
 const source=hub();
 const admin:WorkspaceUser={id:"test",email:"admin@example.invalid",name:"Admin",firstName:"Admin",initials:"AD",title:"Admin",role:"Administrator",team:"Operations",accent:"#246"};
 const customer:WorkspaceUser={...admin,role:"Customer"};
 for(const section of ["documents","representatives","activity"]){
   const url="/sales/customers/account-1/"+section;
   assert.equal(recordRouteMatch(url)?.page,"accounts");
   assert.equal(canVisitRoute(admin,url),true);
   assert.equal(canVisitRoute(customer,url),false);
   assert.match(source,new RegExp('key:"'+section+'"'));
 }
});

test("customer Documents lists issued invoice records only from authorized finance projections",()=>{
 const source=hub(),details=sections();
 assert.match(source,/invoices=\{finance\?\.invoices\?\?\[\]\}/);
 assert.match(source,/invoiceReadAuthorized=\{finance!==null\}/);
 assert.match(details,/Invoices and transaction documents/);
 assert.match(details,/Open invoice/);
 assert.match(details,/customerPath\+"\/transactions"/);
 assert.match(details,/Connected financial documents require an authenticated, customer-scoped server read/);
});

test("R23/R76 customer history keeps sortable records usable on narrow screens",()=>{
 const source=hub();
 assert.match(source,/prototype-table-scroll"><table className="prototype-table"><thead><tr>\{transactionHeader\("number","Order"\)/);
 assert.match(source,/prototype-table-scroll"><table className="prototype-table"><thead><tr>\{locationHeader\("location","Location"\)/);
 assert.match(source,/transactionHeader\("payment","Order payment label"\)/);
 assert.match(source,/Recorded on the order, not processor-verified/);
});

test("account comments permit only active assigned sales, direct managers and admin",()=>{
 const active=(role:string)=>({role,accountState:"Active"});
 const owner={...active("Sales Representative"),managerId:"mgr",team:"Sales"};
 assert.equal(canAccessCommentThread("rep",active("Sales Representative"),"rep"),true);
 assert.equal(canAccessCommentThread("rep",active("Sales Representative"),"other"),false);
 assert.equal(canAccessCommentThread("mgr",active("Sales Manager"),"rep",owner),true);
 assert.equal(canAccessCommentThread("mgr",active("Sales Manager"),"rep",{...owner,managerId:"other"}),false);
 assert.equal(canAccessCommentThread("mgr",active("Sales Manager"),"rep",{...owner,accountState:"Suspended"}),false);
 assert.equal(canAccessCommentThread("admin",active("Administrator"),""),true);
 for(const role of ["Customer","Operations","Delivery Driver","Marketing","Warehouse"])
  assert.equal(canAccessCommentThread("rep",active(role),"rep"),false);
 assert.equal(canAccessCommentThread("rep",{role:"Sales Representative",accountState:"Suspended"},"rep"),false);
 assert.equal(validCommentText("   "),false);
 assert.equal(validCommentText("visit\nfollow up"),true);
 assert.equal(validCommentText("a".repeat(4001)),false);
});
test("comments tab connects authenticated append-only server history and composer",()=>{
 assert.match(hub(),/tab==="comments"&&<CrmCustomerComments/);
 const ui=readFileSync("components/prototype/crm-customer-comments.tsx","utf8");
 const server=readFileSync("functions/src/crm-account-comments.ts","utf8");
 const entry=readFileSync("functions/src/index.ts","utf8");
 assert.match(ui,/Post comment/);
 assert.match(ui,/addAccountComment\(session,account.id,text,retry.current.id\)/);
 assert.match(server,/canAccessCommentThread\(uid,actor,ownerId,owner\)/);
 assert.match(server,/tx.create\(ref,comment\)/);
 assert.match(server,/prior.exists/);
 assert.match(entry,/export const crmAccountComments=onRequest/);
});

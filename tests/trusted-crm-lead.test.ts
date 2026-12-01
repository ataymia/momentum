import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

test("connected lead workflows require server decisions, provenance and readback",()=>{
 const server=readFileSync("functions/src/trusted-crm-lead.ts","utf8");
 const index=readFileSync("functions/src/index.ts","utf8");
 const client=readFileSync("lib/firebase-crm-lead.ts","utf8");
 const screen=readFileSync("components/prototype/operations-hub.tsx","utf8");
 assert.match(index,/export const changeCrmLead=onRequest/);
 assert.match(index,/verifyIdToken\(token,true\)/);
 for(const marker of ["db.runTransaction","crmLeadChangeRequests","crmLeadEvents",
   "expectedStage","expectedOwnerId","Historical order credit and distribution rights unchanged"])
   assert(server.includes(marker),marker);
 assert(client.includes("getFirestoreSnapshot"));
 assert(client.includes("readbackVerified"));
 assert(screen.includes("changeConnectedCrmLead"));
 assert(screen.includes('momentumStorage.refreshKeys(["momentum-demo-workspace-v5","momentum-crm-v1"])'));
 assert(screen.includes("demoLeadWrite"));
});

test("unclaimed CRM is separately routed, paginated and source-verified",()=>{
 const screen=readFileSync("components/prototype/crm-unclaimed-directory.tsx","utf8");
 const directory=readFileSync("components/prototype/operations-hub.tsx","utf8");
 const contacts=readFileSync("components/prototype/crm-contacts-experience.tsx","utf8");
 const nav=readFileSync("lib/navigation-route-registry.ts","utf8");
 assert(screen.includes("scope.accounts.filter(a=>!a.ownerId)"));
 assert(screen.includes("const pageSize=50"));
 assert(screen.includes('expectedOwnerId:"",targetUid:currentUser.id'));
 assert(screen.includes("if(!receipt.readbackVerified)"));
 assert(directory.includes("sortAccountsDirectory(assigned"));
 assert(contacts.includes("new Set(assigned.map(a=>a.id))"));
 assert(nav.includes('path: "/crm/unclaimed"'));
});

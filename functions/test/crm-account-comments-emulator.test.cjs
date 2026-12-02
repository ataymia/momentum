/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";
const {test,after}=require("node:test");
const assert=require("node:assert/strict");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {randomUUID}=require("node:crypto");
if(!process.env.FIRESTORE_EMULATOR_HOST)throw new Error("Comments test requires an isolated emulator");
const app=initializeApp({projectId:"momentum-rules-test"}),db=getFirestore(app);
const {accountComments,CrmCommentError}=require("../lib/crm-account-comments.js");
const s=randomUUID().replaceAll("-","").slice(0,12);
const ids=Object.fromEntries(["admin","manager","rep","other","customer","account","foreign","legacy"].map(k=>[k,k+"-"+s]));
const requestId="comments-request-"+s;
const list={action:"List",accountId:ids.account};
const add={action:"Add",accountId:ids.account,text:"Buyer requested a follow-up.\nReturn Tuesday.",requestId};
const active=role=>({role,accountState:"Active"});
const deny=(p,status)=>assert.rejects(p,e=>e instanceof CrmCommentError&&e.status===status);
after(async()=>{await deleteApp(app);});
test("comments persist and reload, remain private, and preserve account data",async()=>{
 const accounts=db.doc("domains/workspace/fields/accounts");
 const original=[
  {id:ids.account,ownerId:ids.rep,notes:"Original notes",customerId:"customer-"+s},
  {id:ids.foreign,ownerId:ids.other},
  {id:ids.legacy,ownerId:ids.rep,notes:"Legacy account without parent"},
 ];
 await Promise.all([
  db.doc("userAccess/"+ids.admin).set(active("Administrator")),
  db.doc("userAccess/"+ids.manager).set({...active("Sales Manager"),team:"Sales"}),
  db.doc("userAccess/"+ids.rep).set({...active("Sales Representative"),team:"Sales",managerId:ids.manager}),
  db.doc("userAccess/"+ids.other).set(active("Sales Representative")),
  db.doc("userAccess/"+ids.customer).set(active("Customer")),
  accounts.set({items:original}),
 ]);
 await deny(accountComments(ids.other,list),403);
 await deny(accountComments(ids.customer,list),403);
 await deny(accountComments(ids.other,add),403);
 await deny(accountComments(ids.customer,add),403);
 await deny(accountComments(ids.rep,{...add,accountId:ids.foreign}),403);
 await deny(accountComments(ids.rep,{...add,authorId:ids.admin}),400);
 await deny(accountComments(ids.rep,{...add,text:"  "}),400);
 const first=await accountComments(ids.rep,add);
 assert.equal(first.comment.authorId,ids.rep);
 assert.equal(first.comment.accountId,ids.account);
 assert.equal(first.comment.text,add.text);
 assert.equal(first.replayed,false);
 assert.equal((await accountComments(ids.rep,add)).replayed,true);
 await deny(accountComments(ids.rep,{...add,text:"Different text"}),409);
 await accountComments(ids.manager,{...add,text:"Manager follow-up"});
 await accountComments(ids.admin,{...add,text:"Admin follow-up"});
 const history=await accountComments(ids.rep,list);
 assert.equal(history.comments.length,3);
 assert.equal((await accountComments(ids.manager,list)).comments.length,3);
 assert.equal((await accountComments(ids.admin,list)).comments.length,3);
 await accountComments(ids.rep,{...add,accountId:ids.legacy});
 assert.equal((await accountComments(ids.rep,{...list,accountId:ids.legacy})).comments.length,1);
 assert.deepEqual((await accounts.get()).data().items,original);
 await db.doc("userAccess/"+ids.rep).update({accountState:"Suspended"});
 await deny(accountComments(ids.rep,list),403);
 await deny(accountComments(ids.manager,list),403);
 await deny(accountComments(ids.rep,add),403);
});

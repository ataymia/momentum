import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
const require=createRequire(new URL("../functions/package.json",import.meta.url));
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");

test("Quick Add appends normal catalog lots and matching opening movements exactly once",async()=>{
 assert.ok(process.env.FIRESTORE_EMULATOR_HOST,"Firestore emulator required.");
 const mod=await import(new URL("../functions/src/inventory-receipt.ts",import.meta.url).href);
 const receive=(mod.default??mod).receiveInventoryLots as (actor:string,raw:unknown)=>Promise<{lots:Array<{id:string;product:string;onHand:number}>;replayed:boolean}>;
 const app=initializeApp({projectId:"momentum-rules-test"});
 const db=getFirestore(app);
 const admin="receipt-admin",rep="receipt-rep";
 const base=db.doc("domains/workspace/fields/inventory");
 const lots=db.doc("domains/commercial/fields/inventoryLots");
 const moves=db.doc("domains/inventoryLedger/fields/movements");
 const nodes=db.doc("domains/inventoryLedger/fields/nodes");
 const locks=db.doc("domains/periodLocks/fields/locks");
 const existing={id:"receipt-real-existing",product:"Golden Eagle Original",lotCode:"EXISTING-LOT",onHand:17};
 const movement={id:"opening-receipt-real-existing",lotId:existing.id,quantity:17,type:"Receipt",product:existing.product,fromNodeId:"node-external",toNodeId:"node-warehouse-main"};
 const raw={lots:[
  {product:"Test Drink One",lotCode:"TEST-RECEIPT-ONE",receivedAt:"2026-01-01",bestBy:"2028-01-01",location:"Phoenix warehouse",cases:100},
  {product:"Test Drink Two",lotCode:"TEST-RECEIPT-TWO",receivedAt:"2026-01-01",bestBy:"2028-01-01",location:"Phoenix warehouse",cases:100},
 ]};
 try{
  await Promise.all([
   db.doc("userAccess/"+admin).set({role:"Administrator",accountState:"Active"}),
   db.doc("userAccess/"+rep).set({role:"Sales Representative",accountState:"Active"}),
   base.set({items:[existing]}),lots.set({items:[]}),moves.set({items:[movement]}),
   nodes.set({items:[]}),locks.set({items:[]}),
  ]);
  await assert.rejects(()=>receive(rep,raw),/Administrator/);
  const result=await receive(admin,raw);
  assert.equal(result.replayed,false);
  assert.equal(result.lots.length,2);
  assert.deepEqual((await base.get()).data()?.items,[existing]);
  const savedLots=(await lots.get()).data()?.items;
  const savedMoves=(await moves.get()).data()?.items;
  assert.equal(savedLots.length,2);
  assert.equal(savedMoves.length,3);
  assert.deepEqual(savedMoves.find((r:{id:string})=>r.id===movement.id),movement);
  for(const lot of result.lots){
   const receipt=savedMoves.find((r:{lotId:string})=>r.lotId===lot.id);
   assert.equal(receipt.quantity,100);
   assert.equal(receipt.product,lot.product);
   assert.equal(receipt.actorId,admin);
   assert.equal(receipt.toNodeId,"node-warehouse-main");
  }
  assert.equal((await receive(admin,raw)).replayed,true);
  assert.deepEqual((await moves.get()).data()?.items,savedMoves);
  await assert.rejects(()=>receive(admin,{lots:[{...raw.lots[0],cases:101}]}),/already exists|reconciliation/);
  await assert.rejects(()=>receive(admin,{lots:[{...raw.lots[0],product:"Unknown drink"}]}),/catalog product/);
  assert.deepEqual((await moves.get()).data()?.items,savedMoves);
 }finally{await deleteApp(app);}
});

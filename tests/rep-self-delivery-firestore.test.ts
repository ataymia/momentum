import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
// The server package is installed after the app's postinstall build. Load it
// only when the emulator test runs, not as a root application dependency.
const require=createRequire(new URL("../functions/package.json",import.meta.url));
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");

test("server self-delivery atomically verifies rep, approval, exact custody, signature and no duplicate posting",async()=>{
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST,"Run only against the Firestore emulator.");
  const path=new URL("../functions/src/rep-self-delivery.ts",import.meta.url).href;
  const deliveryModule=await import(path);
  const exportsObject=deliveryModule.default??deliveryModule;
  const commit=exportsObject.commitRepSelfDelivery as (uid:string,body:unknown)=>Promise<{
    taskStatus:string;orderStatus:string;cloudConfirmed:boolean;replayed?:boolean;
  }>;
  const app=initializeApp({projectId:"momentum-rules-test"});
  const db=getFirestore(app);
  const rep="rep-self-owner",stranger="rep-self-stranger",orderId="order-rep-self-1";
  const prefix="domains/";
  try{
    await Promise.all([
      db.doc("userAccess/"+rep).set({role:"Sales Representative",accountState:"Active"}),
      db.doc("userAccess/"+stranger).set({role:"Sales Representative",accountState:"Active"}),
      db.doc(prefix+"commercial/fields/orders").set({items:[{
        id:orderId,number:"GE-REP-001",ownerId:rep,accountId:"acct-rep-1",
        status:"Approved",cases:4,lines:[{product:"Golden Eagle Original",cases:4}],
        paymentStatus:"Not invoiced",amount:96,
      },{
        id:"order-rep-unapproved",number:"GE-REP-002",ownerId:rep,accountId:"acct-rep-1",
        status:"Awaiting approval",cases:4,
        lines:[{product:"Golden Eagle Original",cases:4}],
      }]}),
      db.doc(prefix+"workspace/fields/accounts").set({items:[{id:"acct-rep-1",ownerId:rep,name:"Arizona Store",locationName:"Location 1"}]}),
      db.doc(prefix+"workspace/fields/inventory").set({items:[{
        id:"lot-self-1",product:"Golden Eagle Original",
        bestBy:"2027-12-01",receivedAt:"2026-09-01",status:"Available",
      }]}),
      db.doc(prefix+"inventoryLedger/fields/nodes").set({items:[
        {id:"node-warehouse-main",type:"Warehouse",active:true,name:"Warehouse"},
        {id:"node-user-"+rep,type:"Employee custody",active:true,userId:rep,name:"Rep stock"},
        {id:"node-account-acct-rep-1",type:"Customer",active:true,accountId:"acct-rep-1",name:"Store"},
        {id:"node-external",type:"External",active:true,name:"External"},
      ]}),
      db.doc(prefix+"inventoryLedger/fields/movements").set({items:[{
        id:"opening-self-1",lotId:"lot-self-1",product:"Golden Eagle Original",
        quantity:12,type:"Receipt",fromNodeId:"node-external",
        toNodeId:"node-warehouse-main",reason:"Received",actorId:"system",
      }]}),
      db.doc(prefix+"inventoryLedger/fields/reservations").set({items:[]}),
      db.doc(prefix+"delivery/fields/tasks").set({items:[]}),
      db.doc(prefix+"delivery/fields/overrides").set({items:[]}),
      db.doc(prefix+"periodLocks/fields/locks").set({items:[]}),
    ]);
    await assert.rejects(()=>commit(stranger,{action:"claim",orderId}),/Only orders placed by you/);
    await assert.rejects(()=>commit(rep,{action:"claim",orderId:"order-rep-unapproved"}),/Only currently approved/);
    const claimed=await commit(rep,{action:"claim",orderId});
    assert.equal(claimed.taskStatus,"Accepted");
    await assert.rejects(()=>commit(rep,{action:"depart",orderId}),/Load the exact inventory/);
    const lotRef=db.doc(prefix+"workspace/fields/inventory");
    const originalLot=(await lotRef.get()).data()?.items[0];
    await lotRef.set({items:[{...originalLot,bestBy:"2000-01-01"}]});
    await assert.rejects(()=>commit(rep,{action:"pack",orderId}),/Not enough available sellable/);
    await lotRef.set({items:[originalLot]});
    const packed=await commit(rep,{action:"pack",orderId});
    assert.equal(packed.orderStatus,"Allocated");
    const loaded=await commit(rep,{action:"load",orderId});
    assert.equal(loaded.taskStatus,"Loaded");
    assert.equal((await commit(rep,{action:"load",orderId})).replayed,true);
    const departed=await commit(rep,{action:"depart",orderId});
    assert.equal(departed.orderStatus,"Out for delivery");
    await assert.rejects(()=>commit(rep,{action:"complete",orderId,signature:{recipientName:"",strokes:[]}}),/Invalid recipient signature|handwritten signature|required/);
    const signature={recipientName:"Store Receiver",strokes:[[[50,60],[120,110],[210,65]]]};
    await lotRef.set({items:[{...originalLot,bestBy:"2000-01-01"}]});
    await assert.rejects(()=>commit(rep,{action:"complete",orderId,signature}),/quality clearance/);
    await lotRef.set({items:[originalLot]});
    const delivered=await commit(rep,{action:"complete",orderId,signature});
    assert.equal(delivered.orderStatus,"Delivered");
    assert.equal(delivered.taskStatus,"Delivered");
    const verified=await commit(rep,{action:"status",orderId});
    assert.equal(verified.cloudConfirmed,true);
    const again=await commit(rep,{action:"complete",orderId,signature});
    assert.equal(again.replayed,true);
    const taskSnap=await db.doc(prefix+"delivery/fields/tasks").get();
    const task=taskSnap.data()?.items.find((row:{orderId:string})=>row.orderId===orderId);
    assert.equal(task.driverId,rep);
    assert.equal(task.signature.recipientName,"Store Receiver");
    assert.equal(JSON.parse(task.signature.strokesJson)[0].length,3);
    assert.equal(task.history[0].type,"Delivered");
    assert.equal(task.history[0].actorId,rep);
    const movementSnap=await db.doc(prefix+"inventoryLedger/fields/movements").get();
    const deliveryMovements=movementSnap.data()?.items.filter((row:{relatedOrderId:string;type:string})=>
      row.relatedOrderId===orderId&&row.type==="Delivery")||[];
    assert.equal(deliveryMovements.length,1);
    assert.equal(deliveryMovements[0].quantity,4);
    assert.equal(deliveryMovements[0].fromNodeId,"node-user-"+rep);
    assert.equal(deliveryMovements[0].toNodeId,"node-account-acct-rep-1");
    const reservationsSnap=await db.doc(prefix+"inventoryLedger/fields/reservations").get();
    assert.equal(reservationsSnap.data()?.items[0].status,"Fulfilled");
    const ordersSnap=await db.doc(prefix+"commercial/fields/orders").get();
    const savedOrder=ordersSnap.data()?.items.find((row:{id:string})=>row.id===orderId);
    assert.equal(savedOrder.status,"Delivered");
    assert.equal(savedOrder.paymentStatus,"Not invoiced");
    await assert.rejects(()=>commit(stranger,{action:"complete",orderId,signature}),/Only orders placed by you/);
    // Production-equivalent ordinary receipt, administrator self-delivery and reversible visibility.
    const admin="admin-self-owner",adminOrder="order-admin-self-1";
    const receipt=exportsObject.commitQuickInventoryReceipt as (uid:string,body:unknown)=>Promise<{lotIds:string[]}>;
    const visibility=exportsObject.commitAdminOrderVisibility as (uid:string,body:unknown)=>Promise<{hidden:boolean}>;
    await db.doc("userAccess/"+admin).set({role:"Administrator",accountState:"Active"});
    const receiptBody={requestId:"receipt-emulator-0001",lots:["Test Drink 1","Test Drink 2"].map(product=>({
      product,lotCode:"15",receivedAt:"2025-01-01",bestBy:"2099-12-31",
      location:"Phoenix warehouse",onHand:1000,
    }))};
    await assert.rejects(()=>receipt(rep,receiptBody),/Active administrator/);
    const received=await receipt(admin,receiptBody);
    assert.equal(received.lotIds.length,2);
    assert.deepEqual((await receipt(admin,receiptBody)).lotIds,received.lotIds);
    const additional={requestId:"receipt-emulator-0002",lots:receiptBody.lots.map(l=>({...l,onHand:200}))};
    assert.deepEqual((await receipt(admin,additional)).lotIds,received.lotIds);
    assert.deepEqual((await receipt(admin,additional)).lotIds,received.lotIds);
    await assert.rejects(()=>receipt(admin,{...additional,lots:additional.lots.map(l=>({...l,onHand:201}))}),/different details/);
    await assert.rejects(()=>receipt(admin,{requestId:"receipt-emulator-0003",lots:additional.lots.map(l=>({...l,bestBy:"2098-12-31"}))}),/already has best-by/);
    const extra=await db.doc(prefix+"commercial/fields/inventoryLots").get();
    assert.equal(extra.data()?.items.filter((l:{id:string})=>received.lotIds.includes(l.id)).length,2);
    const orderRef=db.doc(prefix+"commercial/fields/orders");
    const existingOrders=(await orderRef.get()).data()?.items??[];
    await orderRef.set({items:[...existingOrders,{
      id:adminOrder,number:"GE-ADMIN-001",ownerId:rep,accountId:"acct-rep-1",
      status:"Approved",cases:2,lines:[{product:"Test Drink 1",cases:1},{product:"Test Drink 2",cases:1}],
      paymentStatus:"Not invoiced",amount:0.02,pricePerCase:0.01,
    }]});
    await assert.rejects(()=>visibility(admin,{orderId:adminOrder,hidden:true}),/Finish or cancel/);
    assert.equal((await commit(admin,{action:"claim",orderId:adminOrder})).taskStatus,"Accepted");
    await assert.rejects(()=>commit(rep,{action:"pack",orderId:adminOrder}),/Another delivery person/);
    for(const action of ["pack","load","depart"])await commit(admin,{action,orderId:adminOrder});
    assert.equal((await commit(admin,{action:"complete",orderId:adminOrder,signature})).orderStatus,"Delivered");
    const allMoves=(await db.doc(prefix+"inventoryLedger/fields/movements").get()).data()?.items??[];
    for(const lotId of received.lotIds){
      const posted=allMoves.filter((m:{lotId:string;type:string;relatedOrderId?:string})=>m.lotId===lotId);
      const receipts=posted.filter((m:{type:string})=>m.type==="Receipt");
      assert.equal(receipts.length,2);
      assert.equal(receipts.reduce((sum:number,m:{quantity:number})=>sum+m.quantity,0),1200);
      assert.equal(posted.find((m:{type:string})=>m.type==="Delivery").quantity,1);
    }
    await assert.rejects(()=>visibility(rep,{orderId:adminOrder,hidden:true}),/Active administrator/);
    assert.equal((await visibility(admin,{orderId:adminOrder,hidden:true})).hidden,true);
    const hidden=(await orderRef.get()).data()?.items.find((o:{id:string})=>o.id===adminOrder);
    assert.equal(hidden.status,"Delivered");assert.equal(hidden.amount,0.02);
    assert.equal(hidden.ownerId,rep);assert.equal(hidden.hiddenBy,admin);
    assert.equal((await visibility(admin,{orderId:adminOrder,hidden:false})).hidden,false);
    assert.equal((await orderRef.get()).data()?.items.find((o:{id:string})=>o.id===adminOrder).hiddenAt,undefined);

  }finally{await deleteApp(app);}
});

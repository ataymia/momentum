import assert from "node:assert/strict";
import test from "node:test";
import {accountLifecycle,accountLifecycleIndex,customerDirectoryRows,sortCustomerDirectory} from "../lib/crm-account-lifecycle";
import {canVisitRoute,canShowModuleInMenu,routeLabel} from "../lib/navigation-route-registry";
import {evaluateSalesRepAccountBonuses} from "../lib/bonus-engine";
import {acquisitionBonusConsolidationHolds,acquisitionBonusHeldAccountIds} from "../lib/acquisition-bonus-consolidation";
import {earnedBonusesForMonth,type PayrollState} from "../lib/payroll-engine";
import type {Account,Order,WorkspaceData,WorkspaceUser} from "../lib/types";

const account=(id:string,extra:Partial<Account>={}):Account=>({id,name:"Store "+id,location:"Phoenix",stage:"Prospect",ownerId:"rep",streetAddress:"101 Market Street Suite 100",postalCode:"85018",...extra} as Account);
const order=(id:string,accountId:string,extra:Partial<Order>={}):Order=>({id,number:"GE-"+id,accountId,cases:10,product:"Golden Eagle",status:"Delivered",placedAt:"2026-12-29",ownerId:"rep",creditedRepId:"rep",paymentStatus:"Paid",paidAt:"2026-12-29",...extra} as Order);
const person=(role:WorkspaceUser["role"],id="rep")=>({id,role,team:role==="Customer"?"Customer":"Sales"} as WorkspaceUser);
const data=(accounts:Account[],orders:Order[])=>({accounts,orders,users:[person("Sales Representative")],activities:[],customers:[]} as unknown as WorkspaceData);
const asOf=new Date("2027-01-25T18:00:00Z");

test("order-derived lifecycle ignores stale stage, draft, cancelled and both forms of test orders",()=>{
 const orders=[order("first","a"),order("next","a",{placedAt:"2026-12-30",cases:25,status:"Awaiting approval"}),order("aged","b",{placedAt:"2026-10-01"}),order("draft","c",{status:"Draft"}),order("cancel","c",{status:"Cancelled"}),order("test","c",{testOnly:true}),order("test-sku","c",{product:"Test Drink 1"}),order("future","c",{placedAt:"2027-02-01"})];
 const history=accountLifecycleIndex([...orders,orders[0]],"2026-12-30");
 assert.deepEqual(accountLifecycle(history,"a"),{stage:"Customer",orderCount:2,totalCases:35,firstOrderDate:"2026-12-29",lastOrderDate:"2026-12-30"});
 assert.equal(accountLifecycle(history,"b").stage,"Inactive","90 days exactly is inactive");
 assert.equal(accountLifecycle(history,"c").stage,"Prospect");
 assert.equal(accountLifecycle(accountLifecycleIndex([order("reactivate","b",{placedAt:"2026-12-30"}),orders[2]],"2026-12-30"),"b").stage,"Customer");
});
test("any real submitted order makes a customer independently of payment or bonus qualification",()=>{
 const tiny=order("small","a",{cases:1,status:"Awaiting approval",paymentStatus:"Not invoiced",paidAt:undefined});
 const zero=order("legacy-zero","b",{cases:0,status:"Approved",paymentStatus:"Open",paidAt:undefined});
 const history=accountLifecycleIndex([tiny,zero],"2026-12-30");
 assert.equal(accountLifecycle(history,"a").stage,"Customer");
 assert.equal(accountLifecycle(history,"a").orderCount,1);
 assert.equal(accountLifecycle(history,"a").totalCases,1);
 assert.equal(accountLifecycle(history,"b").stage,"Customer");
 assert.equal(accountLifecycle(history,"b").totalCases,0);
 assert.equal(evaluateSalesRepAccountBonuses(data([account("a")],[tiny]),asOf).some(s=>s.status==="Earned"),false);
});
test("customer directory is per location and owner scoped, admins see unassigned historical customers",()=>{
 const accounts=[account("a",{stage:"Prospect",customerId:"shared"}),account("b",{ownerId:"other",stage:"Placed",customerId:"shared"}),account("c",{ownerId:"",stage:"Opening order"}),account("d",{stage:"Reordered",customerId:"shared"})];
 const history=accountLifecycleIndex([order("1","a"),order("2","b"),order("3","c"),order("4","a",{placedAt:"2027-01-01"})],"2027-01-01");
 assert.deepEqual(customerDirectoryRows(accounts,history,person("Administrator")).map(r=>r.account.id),["a","b","c"]);
 assert.deepEqual(customerDirectoryRows(accounts,history,person("Sales Representative")).map(r=>r.account.id),["a"]);
 assert.deepEqual(customerDirectoryRows(accounts,history,person("Customer")),[]);
 const rows=customerDirectoryRows(accounts,history,person("Administrator"));
 assert.equal(sortCustomerDirectory(rows,"orderCount",false,new Map())[0].account.id,"a");
 assert.equal(sortCustomerDirectory(rows,"lastOrderDate",false,new Map())[0].account.id,"a");
 assert.equal(routeLabel("/sales/customers"),"Accounts");
 assert.equal(routeLabel("/crm/customers"),"Customers");
 for(const role of ["Administrator","Sales Manager","Sales Representative"] as const)assert(canShowModuleInMenu(person(role),"/crm/customers"));
 for(const role of ["Customer","Warehouse","Marketing"] as const)assert(!canVisitRoute(person(role),"/crm/customers"));
});
test("new same-parent same-building locations pool exactly one opening and sustained bonus",()=>{
 const d=data([account("a",{customerId:"verified"}),account("b",{customerId:"verified",streetAddress:"101 Market St Ste 200"}),account("c",{customerId:"verified",streetAddress:"202 Market St"})],[
  order("open","a"),order("follow","b",{cases:30,placedAt:"2027-01-05",paidAt:"2027-01-06"}),order("separate","c",{placedAt:"2027-01-10",paidAt:"2027-01-11"})
 ]);
 const all=evaluateSalesRepAccountBonuses(d,asOf);
 const group=all.filter(x=>x.accountId==="a");
 assert.equal(group.length,2);
 assert.deepEqual(group[0].linkedAccountIds,["a","b"]);
 assert.deepEqual(group.map(x=>x.status),["Earned","Earned"]);
 assert.equal(group[1].observedCases,40);
 assert.deepEqual(group[1].evidenceOrderIds,["open","follow"]);
 assert.equal(group[1].earnedDate,"2027-01-06");
 assert.equal(all.filter(x=>x.accountId==="b").length,0);
 assert.equal(all.filter(x=>x.accountId==="c").length,2);
 assert.deepEqual(acquisitionBonusConsolidationHolds(d),[]);
});
test("unverified building or duplicate cross-parent order identity cannot produce a payable award",()=>{
 const d=data([account("a",{customerId:"first"}),account("b",{customerId:"second",streetAddress:"101 Market St Suite 200"})],[order("a","a"),order("b","b",{number:"GE-a"})]);
 assert.deepEqual([...acquisitionBonusHeldAccountIds(d)].sort(),["a","b"]);
 assert.ok(acquisitionBonusConsolidationHolds(d).some(h=>h.reason==="Unverified common building"));
 assert.ok(acquisitionBonusConsolidationHolds(d).some(h=>h.reason==="Duplicate order identity"));
});
test("a draft cannot set the opening date and unpaid opening cannot unlock a sustained bonus",()=>{
 const d=data([account("a")],[order("draft","a",{status:"Draft",cases:1,placedAt:"2026-12-01"}),order("open","a",{paymentStatus:"Open",paidAt:undefined}),order("follow","a",{cases:40,placedAt:"2027-01-05",paidAt:"2027-01-06"})]);
 const signals=evaluateSalesRepAccountBonuses(d,asOf);
 assert.equal(signals[0].windowStart,"2026-12-29");
 assert.deepEqual(signals.map(s=>s.status),["Awaiting payment","Tracking"]);
 assert.equal(signals[1].observedCases,40);
});
test("released source alias prevents another opening payout after grouping, without rewriting released payroll",()=>{
 const d=data([account("a",{customerId:"verified"}),account("b",{customerId:"verified",streetAddress:"101 Market St #200"})],[order("open","a"),order("later","b",{placedAt:"2026-12-30",paidAt:"2026-12-30"})]);
 const state={runs:[{status:"Released",lines:[{sourceBonusIds:["bonus-b-opening"]}]}]} as unknown as PayrollState;
 assert.equal(earnedBonusesForMonth({runs:[]} as unknown as PayrollState,d,"2026-12",asOf).length,1);
 const results=earnedBonusesForMonth(state,d,"2026-12",asOf);
 assert.equal(results.some(x=>x.signal.milestone==="Opening order"),false);
 assert.deepEqual(state.runs[0].lines[0].sourceBonusIds,["bonus-b-opening"]);
});

import type {Account,Order,WorkspaceUser} from "./types";
import {addCalendarDays,arizonaDateKey,isValidCalendarDateKey} from "./date-time";
import {INTERNAL_PRODUCT_SKUS} from "./product-catalog";
import {compareDirectoryValues,type DirectorySortType} from "./crm-directory-sort";

export const CRM_ACCOUNT_STAGES=["Prospect","Customer","Inactive"] as const;
export type CrmAccountStage=typeof CRM_ACCOUNT_STAGES[number];
export const INACTIVE_AFTER_DAYS=90;
export type AccountLifecycle={stage:CrmAccountStage;orderCount:number;totalCases:number;firstOrderDate?:string;lastOrderDate?:string};
const prospect:AccountLifecycle={stage:"Prospect",orderCount:0,totalCases:0};
const internalProducts=new Set(INTERNAL_PRODUCT_SKUS.flatMap(s=>[s.id,s.description,s.shortName]).map(s=>s.trim().toLowerCase()));

export function isInternalTestOrder(order:Order):boolean{
  return Boolean(order.testOnly||order.testSkuId||(order.lines?.length?order.lines.every(line=>internalProducts.has(line.product.trim().toLowerCase())):internalProducts.has((order.product??"").trim().toLowerCase())));
}

/** Customer membership depends on a submitted real order, not a quantity or payment threshold. */
export function isSubmittedCustomerOrder(order:Order):boolean{
  return !isInternalTestOrder(order)&&["Awaiting approval","Approved","Allocated","Out for delivery","Delivered","Paid"].includes(order.status);
}

/** Only actual submitted sales, not drafts, cancellations, internal test drinks or QA.
 * Mixed sellable/test lines do not inflate the case count. Hidden sales still count. */
export function commercialOrderCases(order:Order):number{
  if(isInternalTestOrder(order)||order.status==="Draft"||order.status==="Cancelled")return 0;
  if(order.lines?.length)return order.lines.reduce((sum,line)=>sum+(!internalProducts.has(line.product.trim().toLowerCase())&&Number.isSafeInteger(line.cases)&&line.cases>0?line.cases:0),0);
  if(internalProducts.has((order.product??"").trim().toLowerCase()))return 0;
  return Number.isSafeInteger(order.cases)&&order.cases>0?order.cases:0;
}

export function commercialOrderDate(value:string):string|undefined{
  if(isValidCalendarDateKey(value))return value;
  if(!/^\d{4}-\d{2}-\d{2}T/.test(value)||!isValidCalendarDateKey(value.slice(0,10))||!Number.isFinite(Date.parse(value)))return undefined;
  return arizonaDateKey(value);
}

/** Read-only projection from reconciled, already authorized orders. Never infer
 * customer status from a legacy stage, billing parent, invoice or rep assignment. */
export function accountLifecycleIndex(orders:readonly Order[],asOf=arizonaDateKey()):ReadonlyMap<string,AccountLifecycle>{
  const history=new Map<string,AccountLifecycle>();
  const seen=new Set<string>();
  const inactiveCutoff=addCalendarDays(asOf,-INACTIVE_AFTER_DAYS);
  for(const order of orders){
    const cases=commercialOrderCases(order),date=commercialOrderDate(order.placedAt);
    if(!isSubmittedCustomerOrder(order)||!date||date>asOf||!order.id||!order.accountId||seen.has(order.id))continue;
    seen.add(order.id);
    const row=history.get(order.accountId)??{...prospect};
    row.orderCount++;
    row.totalCases+=cases;
    if(!row.firstOrderDate||date<row.firstOrderDate)row.firstOrderDate=date;
    if(!row.lastOrderDate||date>row.lastOrderDate)row.lastOrderDate=date;
    row.stage=row.lastOrderDate<=inactiveCutoff?"Inactive":"Customer";
    history.set(order.accountId,row);
  }
  return history;
}

export const accountLifecycle=(index:ReadonlyMap<string,AccountLifecycle>,id:string)=>index.get(id)??prospect;
export type CustomerDirectoryRow={account:Account;history:AccountLifecycle};
export type CustomerSort="name"|"location"|"contactName"|"stage"|"ownerId"|"orderCount"|"totalCases"|"firstOrderDate"|"lastOrderDate"|"createdAt";
export function customerDirectoryRows(accounts:readonly Account[],history:ReadonlyMap<string,AccountLifecycle>,user:WorkspaceUser|null):CustomerDirectoryRow[]{
  if(!user||!["Administrator","Sales Manager","Sales Representative"].includes(user.role))return [];
  // The supplied accounts are already scoped by workspace access. Reps must not
  // get unassigned legacy prospects or customers associated only via old orders.
  return accounts.filter(a=>user.role!=="Sales Representative"||a.ownerId===user.id)
    .flatMap(account=>{const row=accountLifecycle(history,account.id);return row.orderCount?[{account,history:row}]:[];});
}

export function sortCustomerDirectory(rows:readonly CustomerDirectoryRow[],sort:CustomerSort,ascending:boolean,names:ReadonlyMap<string,string>):CustomerDirectoryRow[]{
  const type:DirectorySortType=sort==="orderCount"||sort==="totalCases"?"number":sort.endsWith("Date")||sort==="createdAt"?"date":sort==="stage"?"stage":"natural";
  const value=({account,history}:CustomerDirectoryRow)=>{
    if(sort==="ownerId")return names.get(account.ownerId);
    if(sort==="stage"||sort==="orderCount"||sort==="totalCases"||sort==="firstOrderDate"||sort==="lastOrderDate")return history[sort];
    return account[sort];
  };
  return [...rows].sort((a,b)=>compareDirectoryValues(value(a),value(b),type,ascending,a.account.id,b.account.id));
}

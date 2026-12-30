import type { Order, WorkspaceData } from "./types";
import {arizonaDateKey} from "./date-time";
import {commercialOrderCases,commercialOrderDate} from "./crm-account-lifecycle";
import {acquisitionBonusGroups} from "./acquisition-bonus-consolidation";

export const SALES_REP_ACCOUNT_BONUS_RULE = {
  openingOrderCases: 10,
  openingBonusAmount: 25,
  sustainedAccountCases: 40,
  sustainedBonusAmount: 25,
  windowDays: 90,
  countingBasisLabel: "Settled payments only; the second milestone is 40 total cases within 90 days of the first order, including the qualifying opening order",
};

export type BonusMilestoneStatus = "Not started" | "Awaiting payment" | "Tracking" | "Earned" | "Window expired" | "Not qualified";
export type BonusMilestone = { id:string; accountId:string; repId:string; milestone:"Opening order"|"Sustained account"; amount:number; thresholdCases:number; observedCases:number; status:BonusMilestoneStatus; windowStart?:string; windowEnd?:string; evidenceOrderIds:string[]; linkedAccountIds?:string[]; earnedDate?:string; ruleNote:string };
const dateAtNoon=(value:string)=>new Date(`${value}T12:00:00`);
const dateKey=(date:Date)=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
const addDays=(value:string,days:number)=>{const date=dateAtNoon(value);date.setDate(date.getDate()+days);return dateKey(date);};

export function orderFirstSettlementDate(data:WorkspaceData,order:Order){
  if(order.firstSettledAt)return commercialOrderDate(order.firstSettledAt);
  if(order.paidAt)return commercialOrderDate(order.paidAt);
  const auditSettlement=data.activities
    .filter((activity)=>activity.accountId===order.accountId&&activity.title==="Payment cleared"&&activity.detail.split(/[^a-zA-Z0-9_-]+/).includes(order.number))
    .sort((a,b)=>a.at.localeCompare(b.at))[0];
  if(auditSettlement)return commercialOrderDate(auditSettlement.at);
  // Never invent a cash settlement timestamp from a Paid display flag or order date.
  // Historical orders without trusted settlement evidence stay pending review.
  return undefined;
}

/** A credited case is eligible only when the entire order is reported Paid AND
 * a settlement timestamp is recorded. The first partial cash application alone
 * does not qualify 100% of an order's cases. Use the final paid date when known.
 */
export function orderQualifyingPaidDate(data:WorkspaceData,order:Order){
  if(order.paymentStatus!=="Paid"||!commercialOrderCases(order))return undefined;
  const date=order.paidAt?commercialOrderDate(order.paidAt):orderFirstSettlementDate(data,order);
  const placed=commercialOrderDate(order.placedAt);
  return date&&placed&&date>=placed?date:undefined;
}

export function evaluateSalesRepAccountBonuses(data:WorkspaceData,asOf=new Date()):BonusMilestone[]{
  const rule=SALES_REP_ACCOUNT_BONUS_RULE;const repIds=new Set(data.users.filter((user)=>user.role==="Sales Representative").map((user)=>user.id));const asOfKey=arizonaDateKey(asOf);const signals:BonusMilestone[]=[];
  const allByAccount=new Map<string,Order[]>();
  for(const order of data.orders){
    const date=commercialOrderDate(order.placedAt);
    if(!commercialOrderCases(order)||!date||date>asOfKey)continue;
    const list=allByAccount.get(order.accountId)??[];
    list.push(order);allByAccount.set(order.accountId,list);
  }
  for(const group of acquisitionBonusGroups(data)){
    const linkedAccountIds=group.map(a=>a.id).sort();
    const seenIds=new Set<string>(),seenNumbers=new Set<string>(),seenIntakes=new Set<string>();
    const allOrders=group.flatMap(a=>allByAccount.get(a.id)??[])
      .sort((a,b)=>a.placedAt.localeCompare(b.placedAt)||a.id.localeCompare(b.id))
      .filter(order=>{
        const number=order.number?.trim().toLowerCase();
        if(seenIds.has(order.id)||number&&seenNumbers.has(number)||order.sourceIntakeId&&seenIntakes.has(order.sourceIntakeId))return false;
        seenIds.add(order.id);if(number)seenNumbers.add(number);if(order.sourceIntakeId)seenIntakes.add(order.sourceIntakeId);
        return true;
      });
    const firstOrder=allOrders[0];
    // Stable historical source ID: anchor on the account that actually opened the group.
    const account=group.find(a=>a.id===firstOrder?.accountId)??[...group].sort((a,b)=>a.id.localeCompare(b.id))[0];
    // Explicit order attribution always wins. If the credited UID is missing from
    // the directory, hold rather than reassigning historical earnings to today's owner.
    const creditedRepId=firstOrder?.creditedRepId;
    const historicalRepId=creditedRepId
      ? (repIds.has(creditedRepId)?creditedRepId:undefined)
      : firstOrder&&repIds.has(firstOrder.ownerId)?firstOrder.ownerId
      : account.originatorId&&repIds.has(account.originatorId)?account.originatorId
      : !firstOrder&&repIds.has(account.ownerId)?account.ownerId:undefined;
    if(!historicalRepId)continue;
    if(!firstOrder){signals.push({id:`bonus-${account.id}-opening`,accountId:account.id,repId:historicalRepId,linkedAccountIds,milestone:"Opening order",amount:rule.openingBonusAmount,thresholdCases:rule.openingOrderCases,observedCases:0,status:"Not started",evidenceOrderIds:[],ruleNote:`The first order must be at least ${rule.openingOrderCases} cases and its payment must settle before the opening bonus is earned.`});signals.push({id:`bonus-${account.id}-sustained`,accountId:account.id,repId:historicalRepId,linkedAccountIds,milestone:"Sustained account",amount:rule.sustainedBonusAmount,thresholdCases:rule.sustainedAccountCases,observedCases:0,status:"Not started",evidenceOrderIds:[],ruleNote:`A qualifying opening order starts the ${rule.windowDays}-day window. The account must reach ${rule.sustainedAccountCases} total settled cases in that window, including the opening order.`});continue;}
    const windowStart=commercialOrderDate(firstOrder.placedAt)!;const windowEnd=addDays(windowStart,rule.windowDays);const openingCases=commercialOrderCases(firstOrder);const openingQualified=openingCases>=rule.openingOrderCases;const openingSettlement=orderQualifyingPaidDate(data,firstOrder);const expired=asOfKey>windowEnd;
    const settledOrdersInWindow=allOrders.filter((order)=>{const settledAt=orderQualifyingPaidDate(data,order);const orderedAt=commercialOrderDate(order.placedAt)!;return orderedAt>=windowStart&&orderedAt<=windowEnd&&Boolean(settledAt&&settledAt<=windowEnd&&settledAt<=asOfKey);});
    const totalSettledCases=settledOrdersInWindow.reduce((sum,order)=>sum+commercialOrderCases(order),0);
    signals.push({id:`bonus-${account.id}-opening`,accountId:account.id,repId:historicalRepId,linkedAccountIds,milestone:"Opening order",amount:rule.openingBonusAmount,thresholdCases:rule.openingOrderCases,observedCases:openingCases,status:!openingQualified?"Not qualified":openingSettlement&&openingSettlement<=asOfKey?"Earned":"Awaiting payment",windowStart,windowEnd,earnedDate:openingQualified&&openingSettlement&&openingSettlement<=asOfKey?openingSettlement:undefined,evidenceOrderIds:[firstOrder.id],ruleNote:openingQualified?`Opening order met the ${rule.openingOrderCases}-case threshold. The $${rule.openingBonusAmount} becomes earned when that order's full payment settles. Released payroll is not rewritten by this tracking projection. Attribution is locked to the historical opening-order representative.`:`The first order was below ${rule.openingOrderCases} cases, so it does not qualify as the bonus-eligible opening order.`});
    const openingSettledInWindow=Boolean(openingSettlement&&openingSettlement<=windowEnd&&openingSettlement<=asOfKey);
    const sustainedStatus:BonusMilestoneStatus=!openingQualified?"Not qualified":totalSettledCases>=rule.sustainedAccountCases&&openingSettledInWindow?"Earned":expired?"Window expired":"Tracking";
    let cumulative=0;let sustainedEarnedDate:string|undefined;
    if(sustainedStatus==="Earned"){
      for(const order of [...settledOrdersInWindow].sort((a,b)=>orderQualifyingPaidDate(data,a)!.localeCompare(orderQualifyingPaidDate(data,b)!)||a.id.localeCompare(b.id))){
        cumulative+=commercialOrderCases(order);
        if(cumulative>=rule.sustainedAccountCases){const thresholdDate=orderQualifyingPaidDate(data,order)!;sustainedEarnedDate=openingSettlement!>thresholdDate?openingSettlement:thresholdDate;break;}
      }
    }
    signals.push({id:`bonus-${account.id}-sustained`,accountId:account.id,repId:historicalRepId,linkedAccountIds,milestone:"Sustained account",amount:rule.sustainedBonusAmount,thresholdCases:rule.sustainedAccountCases,observedCases:totalSettledCases,status:sustainedStatus,windowStart,windowEnd,earnedDate:sustainedEarnedDate,evidenceOrderIds:settledOrdersInWindow.map((order)=>order.id),ruleNote:openingQualified?`${totalSettledCases}/${rule.sustainedAccountCases} total cases, including the qualifying opening order, have full payments that settled inside the ${rule.windowDays}-day window beginning ${windowStart}. A 10-case opening order therefore needs 30 more settled cases to earn the second $${rule.sustainedBonusAmount}. Released payroll is not rewritten by this tracking projection. Attribution remains with the historical opening-account representative unless a future approved compensation rule says otherwise.`:`The sustained-account bonus cannot qualify because the first order was below the ${rule.openingOrderCases}-case opening threshold.`});
  }
  return signals;
}

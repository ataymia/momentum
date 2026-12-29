import {
  invoicePaidAmount,
  type CommerceState,
} from "./commerce-engine";
import {isInternalTestOrder} from "./crm-account-lifecycle";
import type {Order, WorkspaceData} from "./types";

/**
 * All historical Momentum sales are eligible for a commission eligibility review.
 * These entries are NOT payables: invoice payment evidence alone cannot prove
 * Qualifying Net Collected Sales exclusions or already-released payroll.
 */
export type CommissionBacklogEntry={
  orderId:string;
  orderNumber:string;
  placedAt:string;
  accountId:string;
  invoiceId?:string;
  creditedRepresentativeId?:string;
  collectedEvidenceCents:number;
  invoiceGrossCents:number;
  reviewStatus:
    |"Missing invoice"
    |"Uncollected"
    |"Attribution review"
    |"Cancelled payment review"
    |"Invoice identity review"
    |"Order identity review"
    |"Collected; exclusions and payroll consumption unverified";
  eligibleSinceLaunch:true;
  /** Never render as authorized earnings or payable commissions. */
  payableCents:0;
};

const cents=(value:number)=>Number.isFinite(value) && value>0?
  Math.round(value*100):0;
const eligibleRep=(data:WorkspaceData,order:Order)=>{
  const id=order.creditedRepId??order.ownerId;
  return data.users.some((u)=>u.id===id&&u.role==="Sales Representative")?
    id:undefined;
};

/** No date cutoff: include old and backlogged orders since launch. */
export function reviewSalesCommissionBacklog(
  data:WorkspaceData,
  commerce:CommerceState,
):CommissionBacklogEntry[]{
  const invoiceByOrder=new Map<string,CommerceState["invoices"]>();
  for(const invoice of commerce.invoices){
    if(invoice.status==="Void"||invoice.supersededByInvoiceId)continue;
    const list=invoiceByOrder.get(invoice.orderId)??[];
    list.push(invoice);invoiceByOrder.set(invoice.orderId,list);
  }
  const realOrders=data.orders.filter(order=>!isInternalTestOrder(order)&&order.status!=="Draft");
  const counts=new Map<string,number>();
  const keys=(order:Order)=>["id:"+order.id,order.number?"number:"+order.number.trim().toLowerCase():"",order.sourceIntakeId?"intake:"+order.sourceIntakeId:""].filter(Boolean);
  for(const order of realOrders)if(order.status!=="Cancelled")for(const key of keys(order))counts.set(key,(counts.get(key)??0)+1);
  const seen=new Set<string>();
  return realOrders.filter(order=>{if(seen.has(order.id))return false;seen.add(order.id);return true;}).map((order)=>{
    const candidates=invoiceByOrder.get(order.id)??[];
    const ambiguousInvoice=candidates.length>1||candidates.some(inv=>inv.accountId!==order.accountId);
    const ambiguousOrder=keys(order).some(key=>(counts.get(key)??0)>1);
    const invoice=!ambiguousInvoice&&!ambiguousOrder?candidates[0]:undefined;
    const repId=eligibleRep(data,order);
    // Only actually cleared payment allocations less settled refunds are counted.
    // Applied credit memos are not cash collected.
    const paidEvidence=invoice?cents(invoicePaidAmount(commerce,invoice.id)):0;
    const reviewStatus:CommissionBacklogEntry["reviewStatus"]=
      order.status==="Cancelled"?"Cancelled payment review":
        ambiguousOrder?"Order identity review":ambiguousInvoice?"Invoice identity review":
        !invoice?"Missing invoice":
          !repId?"Attribution review":
            paidEvidence===0?"Uncollected":
              "Collected; exclusions and payroll consumption unverified";
    return {
      orderId:order.id,
      orderNumber:order.number,
      placedAt:order.placedAt,
      accountId:order.accountId,
      invoiceId:invoice?.id,
      creditedRepresentativeId:repId,
      collectedEvidenceCents:paidEvidence,
      invoiceGrossCents:invoice?cents(invoice.total):0,
      eligibleSinceLaunch:true as const,
      payableCents:0 as const,
      reviewStatus,
    };
  }).sort((a,b)=>a.placedAt.localeCompare(b.placedAt)||
    a.orderId.localeCompare(b.orderId));
}

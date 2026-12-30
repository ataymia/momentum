import { addCalendarDays, arizonaDateKey } from "./date-time";
import {commercialOrderCases,commercialOrderDate} from "./crm-account-lifecycle";
import {orderQualifyingPaidDate} from "./bonus-engine";
import type { Account, PricingTier, WorkspaceData } from "./types";

export const ACCOUNT_PRICING_TIERS: Record<PricingTier, { pricePerCase: number; label: string }> = {
  A: { pricePerCase: 24, label: "A · $24/case" },
  B: { pricePerCase: 27, label: "B · $27/case" },
  C: { pricePerCase: 30, label: "C · $30/case" },
};

const dayNumber = (value: string) => {
  const [year, month, day] = value.split("-").map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
};
const daysBetween = (from: string, through: string) => Math.max(0, dayNumber(through) - dayNumber(from));

export type AccountHealthSnapshot = {
  accountId: string;
  lastOrderDate?: string;
  daysSinceLastOrder?: number;
  lastPaidOrderDate?: string;
  daysSinceLastPaidOrder?: number;
  rolling90PaidCases: number;
  rolling3MonthMonthlyAverage: number;
  rolling90PaidOrderCount: number;
  categoryReviewDate?: string;
  categoryReviewDue: boolean;
  pricingTier?: PricingTier;
  pricePerCase?: number;
};

export function accountHealthSnapshot(data: WorkspaceData, account: Account, asOf = new Date()): AccountHealthSnapshot {
  const asOfKey = arizonaDateKey(asOf);
  const orders = data.orders.filter((order) => order.accountId === account.id && commercialOrderCases(order)>0 && Boolean(commercialOrderDate(order.placedAt)&&commercialOrderDate(order.placedAt)!<=asOfKey))
    .sort((a,b)=>a.placedAt.localeCompare(b.placedAt)||a.id.localeCompare(b.id));
  // "Paid" is a UI/display status, not proof of collected cash. Settlement evidence is authoritative.
  const paid = orders.map(order=>({order,settledAt:orderQualifyingPaidDate(data,order)}))
    .filter((entry):entry is {order:typeof orders[number];settledAt:string}=>Boolean(entry.settledAt&&entry.settledAt<=asOfKey))
    .sort((a,b)=>a.settledAt.localeCompare(b.settledAt)||a.order.id.localeCompare(b.order.id));
  const lastOrderDate=orders.length?commercialOrderDate(orders.at(-1)!.placedAt):undefined;
  const lastPaidOrderDate=paid.at(-1)?.settledAt;
  const rollingStart=addCalendarDays(asOfKey,-90);
  const rollingPaid=paid.filter(entry=>entry.settledAt>rollingStart&&entry.settledAt<=asOfKey);
  const rolling90PaidCases = rollingPaid.reduce((sum, entry) => sum + commercialOrderCases(entry.order), 0);
  const tier = account.pricingTier;
  return {
    accountId: account.id,
    lastOrderDate,
    daysSinceLastOrder: lastOrderDate ? daysBetween(lastOrderDate, asOfKey) : undefined,
    lastPaidOrderDate,
    daysSinceLastPaidOrder: lastPaidOrderDate ? daysBetween(lastPaidOrderDate, asOfKey) : undefined,
    rolling90PaidCases,
    rolling3MonthMonthlyAverage: Math.round((rolling90PaidCases / 3) * 10) / 10,
    rolling90PaidOrderCount: rollingPaid.length,
    categoryReviewDate: account.categoryReviewDate,
    categoryReviewDue: Boolean(account.categoryReviewDate && account.categoryReviewDate <= asOfKey),
    pricingTier: tier,
    pricePerCase: tier ? ACCOUNT_PRICING_TIERS[tier].pricePerCase : undefined,
  };
}

export function pricingTierPrice(tier?: PricingTier) {
  return tier ? ACCOUNT_PRICING_TIERS[tier].pricePerCase : undefined;
}

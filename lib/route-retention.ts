import { addCalendarDays, arizonaDateKey } from "./date-time";

export const ROUTE_RETENTION_DAYS = 40;
/** Inclusive calendar-day retention: today and thirty-nine preceding Arizona days. */
export function routeRetentionStart(reference: Date | string = new Date()): string {
  return addCalendarDays(arizonaDateKey(reference), -(ROUTE_RETENTION_DAYS - 1));
}
export function routeDateWithinRetention(dateKey: string, reference: Date | string = new Date()): boolean {
  return dateKey >= routeRetentionStart(reference) && dateKey <= arizonaDateKey(reference);
}
export function retainRouteEvidence<T extends { at: string }>(rows: readonly T[], reference: Date | string = new Date()): T[] {
  // Phoenix is UTC-07 year round. Compute the inclusive date window once, not per ping.
  const lower = Date.parse(routeRetentionStart(reference) + "T00:00:00-07:00");
  const upper = Date.parse(addCalendarDays(arizonaDateKey(reference), 1) + "T00:00:00-07:00");
  return rows.filter((row) => {
    const instant = Date.parse(row.at);
    return Number.isFinite(instant) && instant >= lower && instant < upper;
  });
}
export function routeReviewDates(reference: Date | string = new Date()): string[] {
  const today = arizonaDateKey(reference);
  return Array.from({ length: ROUTE_RETENTION_DAYS }, (_, index) => addCalendarDays(today, -index));
}

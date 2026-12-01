import type { PageKey } from "./types";

/**
 * Cross-workstream deep-link contract.
 * Register a path pattern when a department ships a new record view.
 * These routes are presentation-only; access to underlying records MUST still
 * be authenticated and scoped at the source.
 */
export type RecordRouteMatch = {
  page: PageKey;
  label: string;
  prototype: boolean;
};

type RecordRouteDefinition = RecordRouteMatch & { pattern: RegExp };

const RECORD_ROUTES: readonly RecordRouteDefinition[] = [
  { pattern: /^\/sales\/customers\/[^/]+(?:\/(?:overview|comments|transactions|mails|statements|locations|documents|representatives|activity))?$/, page: "accounts", label: "Customer details", prototype: true },
  { pattern: /^\/sales\/orders\/new\/account\/[^/]+$/, page: "orders", label: "Start account order", prototype: true },
  { pattern: /^\/sales\/orders\/new$/, page: "orders", label: "Create sales order", prototype: true },
  { pattern: /^\/sales\/orders\/[^/]+\/edit$/, page: "orders", label: "Edit sales order", prototype: true },
  { pattern: /^\/sales\/orders\/[^/]+$/, page: "orders", label: "Order details", prototype: true },
  { pattern: /^\/sales\/invoices\/[^/]+$/, page: "orderCash", label: "Invoice details", prototype: true },
  { pattern: /^\/sales\/payments\/[^/]+$/, page: "orderCash", label: "Payment details", prototype: true },
  { pattern: /^\/sales\/returns\/[^/]+$/, page: "orders", label: "Return details", prototype: true },
  { pattern: /^\/sales\/credit-notes\/[^/]+$/, page: "orderCash", label: "Credit note details", prototype: true },
  { pattern: /^\/inventory\/lots\/[^/]+$/, page: "inventory", label: "Lot details", prototype: true },
  { pattern: /^\/inventory\/shipments\/[^/]+$/, page: "inventory", label: "Shipment details", prototype: true },
  { pattern: /^\/items\/[^/]+(?:\/(?:overview|transactions|stock|history))?$/, page: "products", label: "Item details", prototype: true },
  { pattern: /^\/crm\/leads\/new$/, page: "accounts", label: "New lead", prototype: true },
  { pattern: /^\/crm\/leads\/[^/]+$/, page: "accounts", label: "Lead details", prototype: true },
  { pattern: /^\/commerce\/price-books\/[^/]+$/, page: "products", label: "Price book details", prototype: true },
  { pattern: /^\/calendar\/meetings\/new$/, page: "work", label: "New meeting", prototype: true },
  { pattern: /^\/calendar\/meetings\/[^/]+\/edit$/, page: "work", label: "Edit meeting", prototype: true },
  { pattern: /^\/calendar\/meetings\/[^/]+$/, page: "work", label: "Meeting details", prototype: true },
  { pattern: /^\/inventory\/locations\/[^/]+$/, page: "inventory", label: "Warehouse location details", prototype: true },
  { pattern: /^\/purchases\/receipts\/[^/]+$/, page: "inventory", label: "Purchase receipt details", prototype: true },
  { pattern: /^\/purchases\/(?:vendors|expenses|orders|bills|payments|credits)\/[^/]+$/, page: "accounting", label: "Purchasing record details", prototype: true },
  { pattern: /^\/support\/cases\/[^/]+$/, page: "work", label: "Case details", prototype: true },
  { pattern: /^\/people\/attendance\/[^/]+$/, page: "timekeeping", label: "Attendance record", prototype: true },
  { pattern: /^\/people\/performance\/[^/]+$/, page: "people", label: "Performance record", prototype: true },
  { pattern: /^\/crm\/deals\/new$/, page: "accounts", label: "New deal", prototype: true },
  { pattern: /^\/crm\/deals\/[^/]+\/edit$/, page: "accounts", label: "Edit deal", prototype: true },
  { pattern: /^\/crm\/deals\/[^/]+$/, page: "accounts", label: "Deal details", prototype: true },
  { pattern: /^\/crm\/contacts\/new$/, page: "accounts", label: "New contact", prototype: true },
  { pattern: /^\/crm\/contacts\/[^/]+$/, page: "accounts", label: "Contact details", prototype: true },
  { pattern: /^\/admin\/employee-profiles\/[^/]+(?:\/(?:overview|time|documents|training|compensation))?$/, page: "settings", label: "Employee profile", prototype: true },
  { pattern: /^\/portal\/orders\/[^/]+$/, page: "orders", label: "Order details", prototype: true },
  { pattern: /^\/portal\/deliveries\/[^/]+$/, page: "orders", label: "Delivery details", prototype: true },
];

/** Fail closed on malformed URL encodings and IDs which decode into path separators.
 * Record views decode an ID once before querying the scoped record store.
 */
export function recordRouteMatch(path: string): RecordRouteMatch | null {
  for (const segment of path.split("/").slice(1)) {
    try {
      const decoded = decodeURIComponent(segment);
      if (decoded === "." || decoded === ".." || /[/\\\u0000-\u001f\u007f]/.test(decoded)) return null;
    } catch {
      return null;
    }
  }
  for (const record of RECORD_ROUTES) if (record.pattern.test(path)) {
    return { page: record.page, label: record.label, prototype: record.prototype };
  }
  return null;
}

/** Determines the one exact sidebar destination for a current URL.
 * A more specific path always wins: /calendar/meetings must not select /calendar.
 * Passing only authorized/visible paths prevents hidden group activation.
 */
export function activeMenuPath(path: string, visiblePaths: readonly string[]): string | null {
  const matches = visiblePaths.filter(candidate =>
    path === candidate || (candidate !== "/" && path.startsWith(candidate + "/")));
  return matches.sort((a, b) => b.length - a.length)[0] ?? null;
}

/** Static exports can serve arbitrary app URLs through the authorized host's SPA fallback.
 * Always form links using the same base path configured in Next.
 */
export function isSafeInternalRoute(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//") &&
    !/[\\\u0000-\u001f\u007f]/.test(path);
}
export function routeHref(path: string, basePath = ""): string {
  if (!isSafeInternalRoute(path)) return "/";
  const base = basePath.replace(/\/+$/, "");
  return base + (path || "/");
}

/** Preserve the exact account location through refresh and browser history. */
export const accountOrderPath = (accountId:string) => "/sales/orders/new/account/"+encodeURIComponent(accountId);

# CRM customer directory / acquisition evidence review — 2026-12-29

## Release scope

- Keep the existing Accounts route and existing account profile deep links; add a Customers route under Sales & CRM.
- Customers are **individual account/location IDs** with a submitted real order. Active customers and inactive customers remain in the list. Administrators get all authorized accounts, including unassigned historical customers; reps get their currently assigned customers only. Managers retain existing workspace scope.
- CRM lifecycle is a derived view, not a migration of qualification, attribution, orders, or payment records. Prospect = no qualifying order; Customer = last qualifying order less than 90 Arizona calendar days old; Inactive = 90 or more days since last qualifying order. A new order reactivates the account.
- Use reconciled unique order IDs. A submitted pending-approval order counts for directory membership, but **not** as paid or bonus eligible. Draft, cancelled, future-dated, and known internal-only/test orders do not count. Mixed real/test lines contribute only real cases. Existing order history and hidden orders are not rewritten.
- Account directory stage filters, account record, mobile CRM, unclaimed directory, map and account-health evidence use the shared lifecycle/order definitions. Legacy prospect qualification and claim permissions are intentionally not widened.

## Forward acquisition award

- Existing 10-case opening ($25) and 40-case sustained ($25) within 90 days remain separate. The opening cases are included in the 40. Full settlement evidence is required; an unpaid opening cannot unlock the second award. No extra 20-case milestone.
- From 2026-12-29, a common recorded billing parent plus normalized building street/ZIP is one acquisition group, including suites. First actual order anchors the award and historic credited representative. Real paid follow-up cases from its linked locations pool into one 40-case total. Distinct buildings retain independent awards under the prior physical-location policy.
- Previously acquired groups are not retroactively regrouped or given a new opening window. Possible overlap with a newly ordered location is held. Separately entered billing parents at a common building, repeated tax identities, and duplicated order number/ID/intake evidence are review signals, not proof of shared ownership.
- Holds block new payroll source selection; group aliases of a consumed milestone block another payout. Original account IDs, sales attribution, and released payroll records are untouched. Sales incentive records expose order IDs/links, qualifying cases and dates, group membership, milestones, and hold reasons. The administrator's consolidation screen can select flagged records for review.
- Duplicate invoice identity, wrong-account invoices, superseded invoices, drafts and internal test drinks cannot inflate the commission evidence review. Rates and commission split are unchanged. Commission backlog is evidence, not approved earnings or a payment.

## Remaining release dependencies / audit findings

- The connected production master-data association workflow is intentionally read-only; actual merge/association across separate billing parents requires an authorized audited server transaction, including legal identity, access, and financial history reconciliation. Do not bypass this with client writes. Review holds remain until the source identity is corrected.
- The existing production payroll release gate still disables client-side payroll mutations. The branch tightens source selection and coherent reporting; it does not certify bank settlement nor enable automatic payout. The legacy Paid-plus-settlement timestamp contract remains; final connected payment ledger verification is a separate production readiness dependency. Previously released pay is not changed.
- Source data completeness and existing customer identity cannot be verified from local fixtures. No production data was read or changed during development. Validate real historical order coverage and review any flagged buildings with an administrator before releasing payments.
- Preserve the distinctions between lead qualification, account lifecycle, order workflow, collection, and payroll approval. No migration, deployment or main update is part of this branch.

## December 30 release follow-up

- Customer history now recognizes every valid submitted non-test order independent of
  quantity, payment, and bonus qualification; damaged historical quantities contribute
  zero cases rather than hiding the customer. Draft/cancelled/explicit QA remain excluded.
- Connected Account Setup enables billing/AP contact edits for reps only when all
  locations linked to the shared customer belong to that rep. Shared cross-owner
  billing requires authorized management. Individual assigned location contacts
  are editable from Account Setup and the account overview, including shared-company
  locations without giving access to another rep's location.
- Location and parent transactions verify active authenticated actors, restrict
  editable fields, enforce concurrency/idempotency, append audit evidence, and
  verify source readback. No change to legal identity, address, ownership, payment,
  orders, incentive thresholds, posted commission or payroll. Address changes
  remain outside this contact release because they affect territory and acquisition
  building identity.
- Firebase release request targets only the existing updateCustomerContacts Function;
  the previously deployed protected Rules already forbid direct account/customer
  writes and allow only admins to read immutable edit events. No rules change required.

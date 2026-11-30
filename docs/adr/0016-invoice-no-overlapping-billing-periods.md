# No overlapping Billing Periods per Client

## Status

Accepted. Replaces the “one non-voided Invoice per Client per calendar billing month” rule in `CONTEXT.md` and ADR-0014’s void-reissue wording that assumed that month uniqueness.

## Context

Clients can bill on sliding windows (e.g. 25 Oct – 21 Nov, then 22 Nov – 19 Dec) or fixed-length cycles that produce two period ends in one calendar month. Rejecting a second non-voided Invoice solely because its period **ends** in the same month blocked legitimate Issues.

## Decision

- Uniqueness is **no overlapping Billing Periods** per **Client** among non-voided Invoices (any shared calendar day).
- Contiguous periods are allowed (end D, next start D+1) regardless of which months they end in.
- Applies to **Preview**, **Issue**, and editing the Billing Period of an `issued` Invoice (the invoice being edited is excluded from the check).
- **Voided** Invoices still free their period for a replacement **Issue**.
- Conflict responses name the conflicting Invoice Number and period; the Invoices page keeps showing these as quiet preview conflicts.
- Exact same period remains a separate duplicate-period conflict; the calendar-month check and “billing month” error copy are removed.

## Consequences

- Month readiness may still summarize invoices whose `period_end` falls in the selected month for Operator overview; that is not a uniqueness constraint.
- Void + reissue for the same (or overlapping) period continues to work because voided rows are excluded from the overlap query.

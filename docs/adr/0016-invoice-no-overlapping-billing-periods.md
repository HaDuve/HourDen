# Billing Period uniqueness (overlap allowed)

## Status

Accepted (amended). Supersedes the earlier “no overlapping Billing Periods” hard block in this ADR’s first version. Still replaces the “one non-voided Invoice per Client per calendar billing month” rule and ADR-0014’s void-reissue wording that assumed month uniqueness.

## Context

Clients can bill on sliding windows (e.g. 25 Oct – 21 Nov, then 22 Nov – 19 Dec). Operators also catch up unbilled work that falls inside a prior Invoice’s printed date range (e.g. prior period was 1–30 Nov but the last billed entry was a week earlier; new work in that tail needs a new Invoice whose window overlaps). Hard-blocking any shared calendar day blocked that workflow. Double-billing of Time Entries is already prevented by `invoice_id` linking: only unbilled (or this Invoice’s) entries join Preview/Issue.

## Decision

- **Exact same** Billing Period (`period_start` + `period_end`) among non-voided Invoices for a Client remains a hard **duplicate-period** conflict (409) on Preview, Issue, and edit.
- **Overlapping** periods (any shared day, different range) are **allowed** on Preview, Issue, and editing an `issued` Invoice’s period.
- Preview surfaces a quiet warning naming the overlapping Invoice Number and period (`X-Billing-Period-Overlap`); Issue is not blocked.
- Contiguous periods (end D, next start D+1) remain allowed.
- **Voided** Invoices still free their entries (and exact period) for a replacement **Issue**.
- Calendar-month uniqueness and “billing month” conflict copy stay removed.

## Consequences

- Month readiness may still summarize invoices whose `period_end` falls in the selected month for Operator overview; that is not a uniqueness constraint.
- Overlapping printed periods can coexist; line membership stays unique per entry via `invoice_id`.
- Void + reissue for the same period continues to work because voided rows are excluded from the exact-period check.

# Move to next period rewrites work dates

## Status

Accepted

## Context

Operators sometimes log overhours that should bill in the Client’s **next Billing Period** (e.g. hours beyond a monthly cap). A “soft” flag that kept the original calendar dates while changing invoice membership would diverge Tracker, Report, Dashboard, and Close the Month from what the Invoice covers.

## Decision

**Move to next period** deliberately **rewrites** each Time Entry’s `started_at` / `ended_at` onto the same day-of-period (and clock time) one Billing Period later — clamped when the target period is shorter — so every date-based view reflects the billed period. The earliest original start is stored as `original_started_at` for the quiet “moved from” note and **Move back**. Forward-only; periods overlapped by non-voided Invoices are skipped.

## Consequences

- Historical clock time on the original calendar day is no longer the source of truth after a move; Undo / Move back restore prior timestamps.
- Domain planning lives in `@hourden/domain` (`planMoveToNextPeriod`); the API applies the plan atomically and emits Tracker workspace events.

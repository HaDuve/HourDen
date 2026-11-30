import { describe, expect, it } from "vitest";
import {
  planMoveToNextPeriod,
  shiftEntryInstantsToDate,
  type MoveInvoiceRef,
} from "./move-to-next-period.js";

describe("planMoveToNextPeriod", () => {
  it("steps a calendar-month entry one month later, preserving day-of-month", () => {
    const plan = planMoveToNextPeriod({
      localDateKey: "2026-10-28",
      billingCycle: null,
      invoices: [],
    });
    expect(plan.targetDateKey).toBe("2026-11-28");
    expect(plan.targetPeriod).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(plan.skippedInvoices).toEqual([]);
  });

  it("clamps 31st to the target period's last day", () => {
    const plan = planMoveToNextPeriod({
      localDateKey: "2026-10-31",
      billingCycle: null,
      invoices: [],
    });
    expect(plan.targetDateKey).toBe("2026-11-30");
    expect(plan.targetPeriod).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });

  it("steps a sliding 15th–14th cycle by day-of-period", () => {
    const plan = planMoveToNextPeriod({
      localDateKey: "2026-10-20",
      billingCycle: { from: "2026-10-15", to: "2026-11-14" },
      invoices: [],
    });
    // Oct 20 is day offset 5 from Oct 15 → Nov 15 + 5 = Nov 20
    expect(plan.targetDateKey).toBe("2026-11-20");
    expect(plan.targetPeriod).toEqual({ from: "2026-11-15", to: "2026-12-14" });
  });

  it("clamps day-of-period past a shorter sliding target period", () => {
    // Period ending Jan 31; entry on Jan 31 → next ends Feb 28
    const plan = planMoveToNextPeriod({
      localDateKey: "2026-01-31",
      billingCycle: { from: "2026-01-01", to: "2026-01-31" },
      invoices: [],
    });
    expect(plan.targetDateKey).toBe("2026-02-28");
    expect(plan.targetPeriod).toEqual({ from: "2026-02-01", to: "2026-02-28" });
  });

  it("skips periods overlapped by non-voided Invoices and names them", () => {
    const invoices: MoveInvoiceRef[] = [
      {
        invoiceNumber: "BAN2026011",
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
        status: "sent",
      },
      {
        invoiceNumber: "BAN2026012",
        periodStart: "2026-12-01",
        periodEnd: "2026-12-31",
        status: "issued",
      },
    ];
    const plan = planMoveToNextPeriod({
      localDateKey: "2026-10-15",
      billingCycle: null,
      invoices,
    });
    expect(plan.targetDateKey).toBe("2027-01-15");
    expect(plan.targetPeriod).toEqual({ from: "2027-01-01", to: "2027-01-31" });
    expect(plan.skippedInvoices.map((s) => s.invoiceNumber)).toEqual([
      "BAN2026011",
      "BAN2026012",
    ]);
  });

  it("ignores voided Invoices when choosing the target period", () => {
    const plan = planMoveToNextPeriod({
      localDateKey: "2026-10-15",
      billingCycle: null,
      invoices: [
        {
          invoiceNumber: "BAN2026011",
          periodStart: "2026-11-01",
          periodEnd: "2026-11-30",
          status: "voided",
        },
      ],
    });
    expect(plan.targetDateKey).toBe("2026-11-15");
    expect(plan.skippedInvoices).toEqual([]);
  });

  it("finds the period containing a date when the saved cycle is not that period", () => {
    const plan = planMoveToNextPeriod({
      localDateKey: "2026-12-20",
      billingCycle: { from: "2026-10-15", to: "2026-11-14" },
      invoices: [],
    });
    // Dec 20 is in Dec 15–Jan 14 → next is Jan 15–Feb 14 → Jan 20
    expect(plan.targetDateKey).toBe("2027-01-20");
    expect(plan.targetPeriod).toEqual({ from: "2027-01-15", to: "2027-02-14" });
  });
});

describe("shiftEntryInstantsToDate", () => {
  it("preserves local clock time and duration when remapping dates", () => {
    // 2026-10-15 is still CEST (UTC+2); Nov is CET (UTC+1)
    const result = shiftEntryInstantsToDate({
      startedAt: "2026-10-15T12:00:00.000Z", // 14:00 Berlin
      endedAt: "2026-10-15T15:30:00.000Z", // 17:30 Berlin
      fromDateKey: "2026-10-15",
      toDateKey: "2026-11-15",
      timeZone: "Europe/Berlin",
    });
    expect(result.startedAt).toBe("2026-11-15T13:00:00.000Z"); // 14:00 CET
    expect(result.endedAt).toBe("2026-11-15T16:30:00.000Z");
  });

  it("shifts a midnight-spanning entry by the same day delta", () => {
    const result = shiftEntryInstantsToDate({
      // Oct 15 22:00 CEST → Oct 16 02:00 CEST
      startedAt: "2026-10-15T20:00:00.000Z",
      endedAt: "2026-10-16T00:00:00.000Z",
      fromDateKey: "2026-10-15",
      toDateKey: "2026-11-15",
      timeZone: "Europe/Berlin",
    });
    // start Oct 15 22:00 → Nov 15 22:00 CET = 21:00 UTC
    expect(result.startedAt).toBe("2026-11-15T21:00:00.000Z");
    // end Oct 16 02:00 → Nov 16 02:00 CET = 01:00 UTC
    expect(result.endedAt).toBe("2026-11-16T01:00:00.000Z");
  });
});

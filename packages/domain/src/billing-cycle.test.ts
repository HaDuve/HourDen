import { describe, expect, it } from "vitest";
import {
  calendarMonthPeriod,
  referenceDateFromLocalDateKey,
  shiftBillingPeriod,
  suggestBillingPeriod,
  suggestBillingPeriodForTimeZone,
  type BillingPeriod,
  type InvoicePeriodRef,
} from "./billing-cycle.js";

describe("suggestBillingPeriodForTimeZone", () => {
  it("uses Workspace Calendar Timezone for null-cycle months when UTC and local date disagree", () => {
    // 2026-06-30 22:00 UTC = 2026-07-01 00:00 in Europe/Berlin (CEST)
    const now = new Date("2026-06-30T22:00:00.000Z");
    expect(suggestBillingPeriodForTimeZone(null, [], "Europe/Berlin", now)).toEqual({
      from: "2026-07-01",
      to: "2026-07-31",
    });
    expect(suggestBillingPeriodForTimeZone(null, [], "UTC", now)).toEqual({
      from: "2026-06-01",
      to: "2026-06-30",
    });
  });
});

describe("referenceDateFromLocalDateKey", () => {
  it("builds a Date whose local calendar matches the ISO date key", () => {
    expect(calendarMonthPeriod(referenceDateFromLocalDateKey("2026-01-15"))).toEqual({
      from: "2026-01-01",
      to: "2026-01-31",
    });
  });
});

describe("suggestBillingPeriod", () => {
  it("defaults to the calendar month when the Client has no Billing Cycle", () => {
    expect(suggestBillingPeriod(null, [], new Date(2026, 5, 18))).toEqual({
      from: "2026-06-01",
      to: "2026-06-30",
    });
  });

  it("suggests the next mid-month cycle after a non-voided Invoice covers the saved period", () => {
    const cycle: BillingPeriod = { from: "2026-10-25", to: "2026-11-24" };
    const invoices: InvoicePeriodRef[] = [
      {
        periodStart: "2026-10-25",
        periodEnd: "2026-11-24",
        status: "sent",
      },
    ];
    expect(suggestBillingPeriod(cycle, invoices)).toEqual({
      from: "2026-11-25",
      to: "2026-12-24",
    });
  });

  it("clamps end-of-month cycles into shorter months (31 Jan → 28 Feb)", () => {
    const cycle: BillingPeriod = { from: "2026-01-01", to: "2026-01-31" };
    const invoices: InvoicePeriodRef[] = [
      {
        periodStart: "2026-01-01",
        periodEnd: "2026-01-31",
        status: "issued",
      },
    ];
    expect(suggestBillingPeriod(cycle, invoices)).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
  });

  it("suggests the saved period again when it has no Invoice yet", () => {
    const cycle: BillingPeriod = { from: "2026-10-25", to: "2026-11-24" };
    expect(suggestBillingPeriod(cycle, [])).toEqual(cycle);
  });

  it("suggests the saved period again when only a Voided Invoice covers it", () => {
    const cycle: BillingPeriod = { from: "2026-10-25", to: "2026-11-24" };
    const invoices: InvoicePeriodRef[] = [
      {
        periodStart: "2026-10-25",
        periodEnd: "2026-11-24",
        status: "voided",
      },
    ];
    expect(suggestBillingPeriod(cycle, invoices)).toEqual(cycle);
  });
});

describe("shiftBillingPeriod", () => {
  it("steps a mid-month cycle forward and back by one period", () => {
    const period: BillingPeriod = { from: "2026-10-25", to: "2026-11-24" };
    expect(shiftBillingPeriod(period, 1)).toEqual({
      from: "2026-11-25",
      to: "2026-12-24",
    });
    expect(shiftBillingPeriod(period, -1)).toEqual({
      from: "2026-09-25",
      to: "2026-10-24",
    });
  });

  it("keeps end-of-month periods at month end when stepping", () => {
    expect(
      shiftBillingPeriod({ from: "2026-01-01", to: "2026-01-31" }, 1),
    ).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(
      shiftBillingPeriod({ from: "2026-02-01", to: "2026-02-28" }, 1),
    ).toEqual({ from: "2026-03-01", to: "2026-03-31" });
  });
});

describe("calendarMonthPeriod", () => {
  it("returns the calendar month of the reference date", () => {
    expect(calendarMonthPeriod(new Date(2026, 1, 15))).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
  });
});

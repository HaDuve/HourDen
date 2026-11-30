import { describe, expect, it } from "vitest";
import {
  formatSkippedInvoicesSummary,
  skippedMonthKeys,
} from "./formatMoveSkipSummary.js";

describe("skippedMonthKeys", () => {
  it("collects months covered by skipped invoice periods", () => {
    expect(
      skippedMonthKeys([
        {
          invoiceNumber: "BAN2026011",
          periodStart: "2026-11-01",
          periodEnd: "2026-11-30",
        },
        {
          invoiceNumber: "BAN2026012",
          periodStart: "2026-12-01",
          periodEnd: "2026-12-31",
        },
      ]),
    ).toEqual(["2026-11", "2026-12"]);
  });
});

describe("formatSkippedInvoicesSummary", () => {
  it("names months and invoice numbers", () => {
    const summary = formatSkippedInvoicesSummary(
      [
        {
          invoiceNumber: "BAN2026011",
          periodStart: "2026-11-01",
          periodEnd: "2026-11-30",
        },
        {
          invoiceNumber: "BAN2026012",
          periodStart: "2026-12-01",
          periodEnd: "2026-12-31",
        },
      ],
      (yearMonth) => (yearMonth === "2026-11" ? "Nov" : "Dec"),
      {
        alreadyInvoiced: (months, numbers) =>
          `${months} already invoiced (${numbers})`,
      },
    );
    expect(summary).toBe("Nov, Dec already invoiced (BAN2026011, BAN2026012)");
  });
});

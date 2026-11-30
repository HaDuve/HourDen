import { describe, expect, it } from "vitest";
import { isQuietInvoiceConflictMessage } from "./invoice-preview-quiet.js";

describe("isQuietInvoiceConflictMessage", () => {
  it("matches billing period conflicts", () => {
    expect(
      isQuietInvoiceConflictMessage(
        "Invoice already exists for this Client and Billing Period",
      ),
    ).toBe(true);
  });

  it("matches overlapping Billing Period conflicts", () => {
    expect(
      isQuietInvoiceConflictMessage(
        "Billing Period overlaps Invoice BAN2026001 (2026-10-25 – 2026-11-21)",
      ),
    ).toBe(true);
  });

  it("does not match unrelated errors", () => {
    expect(isQuietInvoiceConflictMessage("Failed to preview invoice")).toBe(
      false,
    );
  });

  it("does not match retired billing-month copy", () => {
    expect(
      isQuietInvoiceConflictMessage(
        "Invoice already exists for this Client and billing month",
      ),
    ).toBe(false);
  });
});

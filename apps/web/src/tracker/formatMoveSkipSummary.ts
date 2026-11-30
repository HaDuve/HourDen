import type { SkippedInvoice } from "@hourden/domain";

/** Month keys (YYYY-MM) covered by skipped invoice periods, oldest first. */
export function skippedMonthKeys(skipped: SkippedInvoice[]): string[] {
  const keys = new Set<string>();
  for (const invoice of skipped) {
    let cursor = invoice.periodStart.slice(0, 7);
    const end = invoice.periodEnd.slice(0, 7);
    while (cursor <= end) {
      keys.add(cursor);
      const [year, month] = cursor.split("-").map(Number);
      const next = month === 12 ? [year! + 1, 1] : [year!, month! + 1];
      cursor = `${next[0]}-${String(next[1]).padStart(2, "0")}`;
    }
  }
  return [...keys].sort();
}

export function formatSkippedInvoicesSummary(
  skipped: SkippedInvoice[],
  formatMonth: (yearMonth: string) => string,
  copy: {
    alreadyInvoiced: (months: string, numbers: string) => string;
  },
): string | null {
  if (skipped.length === 0) return null;
  const months = skippedMonthKeys(skipped)
    .map((key) => formatMonth(key))
    .join(", ");
  const numbers = skipped.map((invoice) => invoice.invoiceNumber).join(", ");
  return copy.alreadyInvoiced(months, numbers);
}

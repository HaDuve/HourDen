import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MoveToNextPeriodDialog } from "./MoveToNextPeriodDialog.js";

describe("MoveToNextPeriodDialog", () => {
  it("lists from → to and confirms the move", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    render(
      <MoveToNextPeriodDialog
        moves={[
          {
            id: "e1",
            description: "Overhours",
            fromStartedAt: "2026-10-15T12:00:00.000Z",
            toStartedAt: "2026-11-15T13:00:00.000Z",
            targetPeriod: { from: "2026-11-01", to: "2026-11-30" },
            skippedInvoices: [],
          },
        ]}
        saving={false}
        formatDateTime={(iso) => iso.slice(0, 10)}
        formatPeriod={(period) => `${period.from}–${period.to}`}
        formatSkippedSummary={() => null}
        formatIsoDate={(iso) => iso}
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByText("Overhours")).toBeInTheDocument();
    expect(screen.getByText(/2026-10-15 → 2026-11-15/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Move$/i }));
    expect(onConfirm).toHaveBeenCalled();
  });

  it("lists an explicit planned split line for the overflow boundary entry", () => {
    render(
      <MoveToNextPeriodDialog
        moves={[]}
        plannedSplit={{
          entryId: "design",
          splitAt: "2026-11-26T15:30:00.000Z",
          moveHours: 1.5,
          description: "Design review",
          startedAt: "2026-11-26T13:00:00.000Z",
          endedAt: "2026-11-26T17:00:00.000Z",
        }}
        saving={false}
        formatDateTime={(iso) => iso.slice(11, 16)}
        formatPeriod={(period) => `${period.from}–${period.to}`}
        formatSkippedSummary={() => null}
        formatIsoDate={(iso) => iso}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );

    expect(
      screen.getByText(/Design review: split at 15:30/i),
    ).toBeInTheDocument();
  });
});

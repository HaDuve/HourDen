import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TimeEntry } from "@hourden/domain";
import i18n from "../i18n/i18n.js";
import { createMatchMedia } from "../test/match-media.js";
import { SplitEntryDialog } from "./SplitEntryDialog.js";
import { localDatetimeValue } from "./localDatetimeValue.js";

const entry: TimeEntry = {
  id: "e0000000-0000-4000-8000-000000000001",
  projectId: null,
  startedAt: "2026-07-02T08:00:00.000Z",
  endedAt: "2026-07-02T10:00:00.000Z",
  description: "Long block",
  tags: ["Development"],
  billable: true,
  amount: 120,
  billableComplete: true,
  isRunning: false,
  durationMinutes: 120,
  invoiced: false,
  locked: false,
  originalStartedAt: null,
};

describe("SplitEntryDialog", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    window.matchMedia = createMatchMedia(true) as typeof window.matchMedia;
  });

  it("defaults the time picker to the midpoint and confirms with that instant", async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <SplitEntryDialog entry={entry} onClose={onClose} onConfirm={onConfirm} />,
    );

    expect(screen.getByRole("dialog", { name: /split entry/i })).toBeInTheDocument();
    const picker = screen.getByLabelText(/split at/i);
    const midpointLocal = localDatetimeValue(
      new Date("2026-07-02T09:00:00.000Z"),
    );
    expect(picker).toHaveValue(midpointLocal);

    fireEvent.click(screen.getByRole("button", { name: /^split$/i }));

    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith(
        new Date(midpointLocal).toISOString(),
      );
    });
  });

  it("rejects confirming when the split time is at a boundary", async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);

    render(
      <SplitEntryDialog
        entry={entry}
        onClose={() => undefined}
        onConfirm={onConfirm}
      />,
    );

    const picker = screen.getByLabelText(/split at/i);
    const startLocal = localDatetimeValue(new Date(entry.startedAt));
    fireEvent.change(picker, { target: { value: startLocal } });
    fireEvent.click(screen.getByRole("button", { name: /^split$/i }));

    expect(
      await screen.findByText(/must be strictly inside the entry/i),
    ).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("closes on Cancel and Escape", () => {
    const onClose = vi.fn();
    render(
      <SplitEntryDialog
        entry={entry}
        onClose={onClose}
        onConfirm={async () => undefined}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
    expect(onClose).toHaveBeenCalledTimes(1);

    onClose.mockClear();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

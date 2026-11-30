import { describe, expect, it } from "vitest";
import {
  defaultSplitAt,
  isValidSplitAt,
  splitRejectionReason,
} from "./time-entry-split.js";

describe("defaultSplitAt", () => {
  it("returns the midpoint instant between start and end", () => {
    expect(
      defaultSplitAt("2026-07-02T08:00:00.000Z", "2026-07-02T10:00:00.000Z"),
    ).toBe("2026-07-02T09:00:00.000Z");
  });

  it("floors an odd midpoint to the nearest earlier millisecond", () => {
    expect(
      defaultSplitAt("2026-07-02T08:00:00.000Z", "2026-07-02T08:00:00.003Z"),
    ).toBe("2026-07-02T08:00:00.001Z");
  });
});

describe("isValidSplitAt", () => {
  it("accepts a clock time strictly inside the entry interval", () => {
    expect(
      isValidSplitAt(
        "2026-07-02T08:00:00.000Z",
        "2026-07-02T10:00:00.000Z",
        "2026-07-02T09:00:00.000Z",
      ),
    ).toBe(true);
  });

  it("rejects the start and end boundaries", () => {
    expect(
      isValidSplitAt(
        "2026-07-02T08:00:00.000Z",
        "2026-07-02T10:00:00.000Z",
        "2026-07-02T08:00:00.000Z",
      ),
    ).toBe(false);
    expect(
      isValidSplitAt(
        "2026-07-02T08:00:00.000Z",
        "2026-07-02T10:00:00.000Z",
        "2026-07-02T10:00:00.000Z",
      ),
    ).toBe(false);
  });

  it("rejects times outside the interval or invalid instants", () => {
    expect(
      isValidSplitAt(
        "2026-07-02T08:00:00.000Z",
        "2026-07-02T10:00:00.000Z",
        "2026-07-02T07:59:00.000Z",
      ),
    ).toBe(false);
    expect(
      isValidSplitAt(
        "2026-07-02T08:00:00.000Z",
        "2026-07-02T10:00:00.000Z",
        "not-a-time",
      ),
    ).toBe(false);
  });
});

describe("splitRejectionReason", () => {
  it("rejects the Running Timer", () => {
    expect(
      splitRejectionReason({
        isRunning: true,
        invoiced: false,
        startedAt: "2026-07-02T08:00:00.000Z",
        endedAt: null,
        splitAt: "2026-07-02T09:00:00.000Z",
      }),
    ).toBe("running");
  });

  it("rejects an Invoiced Entry", () => {
    expect(
      splitRejectionReason({
        isRunning: false,
        invoiced: true,
        startedAt: "2026-07-02T08:00:00.000Z",
        endedAt: "2026-07-02T10:00:00.000Z",
        splitAt: "2026-07-02T09:00:00.000Z",
      }),
    ).toBe("invoiced");
  });

  it("rejects a split at or outside the boundaries", () => {
    expect(
      splitRejectionReason({
        isRunning: false,
        invoiced: false,
        startedAt: "2026-07-02T08:00:00.000Z",
        endedAt: "2026-07-02T10:00:00.000Z",
        splitAt: "2026-07-02T08:00:00.000Z",
      }),
    ).toBe("invalid_split_at");
  });

  it("allows a valid split of a stopped, non-invoiced entry", () => {
    expect(
      splitRejectionReason({
        isRunning: false,
        invoiced: false,
        startedAt: "2026-07-02T08:00:00.000Z",
        endedAt: "2026-07-02T10:00:00.000Z",
        splitAt: "2026-07-02T09:00:00.000Z",
      }),
    ).toBeNull();
  });
});

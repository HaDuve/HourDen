import { describe, expect, it } from "vitest";
import { suggestOverflowSelection } from "./select-overflow.js";

describe("suggestOverflowSelection", () => {
  const bugFixes = {
    id: "bug",
    startedAt: "2026-11-28T10:00:00.000Z",
    endedAt: "2026-11-28T13:00:00.000Z", // 3 h
  };
  const sprintPlanning = {
    id: "sprint",
    startedAt: "2026-11-27T09:00:00.000Z",
    endedAt: "2026-11-27T11:00:00.000Z", // 2 h
  };
  const designReview = {
    id: "design",
    startedAt: "2026-11-26T13:00:00.000Z",
    endedAt: "2026-11-26T17:00:00.000Z", // 4 h
  };

  it("walks newest-first, ticks whole entries, and plans a boundary split for the remainder", () => {
    const suggestion = suggestOverflowSelection({
      overCapByHours: 6.5,
      entries: [bugFixes, sprintPlanning, designReview],
    });

    expect(suggestion).toEqual({
      selectedEntryIds: ["bug", "sprint", "design"],
      plannedSplit: {
        entryId: "design",
        splitAt: "2026-11-26T15:30:00.000Z",
        moveHours: 1.5,
      },
      moveHours: 6.5,
    });
  });

  it("selects whole entries with no split when they fit the overflow exactly", () => {
    const suggestion = suggestOverflowSelection({
      overCapByHours: 5,
      entries: [bugFixes, sprintPlanning, designReview],
    });

    expect(suggestion).toEqual({
      selectedEntryIds: ["bug", "sprint"],
      plannedSplit: null,
      moveHours: 5,
    });
  });

  it("plans a split alone when a single entry is larger than the overflow", () => {
    const suggestion = suggestOverflowSelection({
      overCapByHours: 1.5,
      entries: [designReview],
    });

    expect(suggestion).toEqual({
      selectedEntryIds: ["design"],
      plannedSplit: {
        entryId: "design",
        splitAt: "2026-11-26T15:30:00.000Z",
        moveHours: 1.5,
      },
      moveHours: 1.5,
    });
  });

  it("sorts entries newest-first before walking regardless of input order", () => {
    const suggestion = suggestOverflowSelection({
      overCapByHours: 6.5,
      entries: [designReview, bugFixes, sprintPlanning],
    });

    expect(suggestion.selectedEntryIds).toEqual(["bug", "sprint", "design"]);
    expect(suggestion.plannedSplit?.entryId).toBe("design");
  });

  it("returns an empty selection when overflow is zero or negative", () => {
    expect(
      suggestOverflowSelection({
        overCapByHours: 0,
        entries: [bugFixes],
      }),
    ).toEqual({
      selectedEntryIds: [],
      plannedSplit: null,
      moveHours: 0,
    });
  });
});

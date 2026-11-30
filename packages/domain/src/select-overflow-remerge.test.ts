import { describe, expect, it } from "vitest";
import { canRemergeSplitHalves } from "./select-overflow.js";

describe("canRemergeSplitHalves", () => {
  const stay = {
    id: "stay",
    projectId: "p1",
    description: "Design review",
    tags: ["Design"],
    billable: true,
    startedAt: "2026-11-26T13:00:00.000Z",
    endedAt: "2026-11-26T15:30:00.000Z",
  };
  const moved = {
    id: "moved",
    projectId: "p1",
    description: "Design review",
    tags: ["Design"],
    billable: true,
    startedAt: "2026-11-26T15:30:00.000Z",
    endedAt: "2026-11-26T17:00:00.000Z",
  };

  it("allows remerge when halves are contiguous and unedited", () => {
    expect(canRemergeSplitHalves(stay, moved)).toBe(true);
  });

  it("rejects remerge when description was edited", () => {
    expect(
      canRemergeSplitHalves(stay, { ...moved, description: "Changed" }),
    ).toBe(false);
  });

  it("rejects remerge when halves are no longer contiguous", () => {
    expect(
      canRemergeSplitHalves(stay, {
        ...moved,
        startedAt: "2026-11-26T16:00:00.000Z",
      }),
    ).toBe(false);
  });

  it("rejects remerge when project differs", () => {
    expect(
      canRemergeSplitHalves(stay, { ...moved, projectId: "other" }),
    ).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { overflowTrackerHref } from "./overflowTrackerHref.js";

describe("overflowTrackerHref", () => {
  it("builds a Tracker deep-link with overflow suggestion params", () => {
    expect(
      overflowTrackerHref({
        clientId: "c0000000-0000-4000-8000-000000000001",
        from: "2026-11-01",
        to: "2026-11-30",
        overCapByHours: 6.5,
      }),
    ).toBe(
      "/tracker?organize=1&overflowClientId=c0000000-0000-4000-8000-000000000001&overflowFrom=2026-11-01&overflowTo=2026-11-30&overCapByHours=6.5",
    );
  });
});

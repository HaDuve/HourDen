import { describe, expect, it } from "vitest";
import {
  isTrackerOrganizeMode,
  organizeTrackerHref,
} from "./organizeTrackerHref.js";

describe("organizeTrackerHref", () => {
  it("links into Tracker organize mode", () => {
    expect(organizeTrackerHref()).toBe("/tracker?organize=1");
  });

  it("detects organize mode from search params", () => {
    expect(isTrackerOrganizeMode(new URLSearchParams("organize=1"))).toBe(true);
    expect(isTrackerOrganizeMode(new URLSearchParams())).toBe(false);
    expect(isTrackerOrganizeMode(new URLSearchParams("organize=0"))).toBe(false);
  });
});

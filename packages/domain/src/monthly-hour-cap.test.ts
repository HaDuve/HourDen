import { describe, expect, it } from "vitest";
import {
  computeMonthlyHourCapStatus,
  sumBillableTrackedHours,
} from "./monthly-hour-cap.js";

describe("sumBillableTrackedHours", () => {
  it("sums billable stopped entries including those missing a Description", () => {
    const hours = sumBillableTrackedHours([
      {
        startedAt: "2026-10-05T08:00:00.000Z",
        endedAt: "2026-10-05T12:00:00.000Z",
        billable: true,
      },
      {
        startedAt: "2026-10-06T08:00:00.000Z",
        endedAt: "2026-10-06T10:30:00.000Z",
        billable: true,
      },
    ]);

    expect(hours).toBe(6.5);
  });

  it("excludes non-billable entries and the Running Timer", () => {
    const hours = sumBillableTrackedHours([
      {
        startedAt: "2026-10-05T08:00:00.000Z",
        endedAt: "2026-10-05T10:00:00.000Z",
        billable: true,
      },
      {
        startedAt: "2026-10-05T12:00:00.000Z",
        endedAt: "2026-10-05T15:00:00.000Z",
        billable: false,
      },
      {
        startedAt: "2026-10-06T08:00:00.000Z",
        endedAt: null,
        billable: true,
      },
    ]);

    expect(hours).toBe(2);
  });
});

describe("computeMonthlyHourCapStatus", () => {
  it("returns null when the Client has no Monthly Hour Cap", () => {
    expect(
      computeMonthlyHourCapStatus(null, [
        {
          startedAt: "2026-10-05T08:00:00.000Z",
          endedAt: "2026-10-05T18:00:00.000Z",
          billable: true,
        },
      ]),
    ).toBeNull();
  });

  it("reports over-cap hours when tracked billable time exceeds the cap", () => {
    expect(
      computeMonthlyHourCapStatus(40, [
        {
          startedAt: "2026-10-01T08:00:00.000Z",
          endedAt: "2026-10-01T18:00:00.000Z",
          billable: true,
        },
        {
          startedAt: "2026-10-02T08:00:00.000Z",
          endedAt: "2026-10-03T20:30:00.000Z",
          billable: true,
        },
      ]),
    ).toEqual({
      monthlyHourCap: 40,
      trackedHours: 46.5,
      overCapByHours: 6.5,
    });
  });

  it("reports no over-cap when tracked hours are at or under the cap", () => {
    expect(
      computeMonthlyHourCapStatus(10, [
        {
          startedAt: "2026-10-05T08:00:00.000Z",
          endedAt: "2026-10-05T18:00:00.000Z",
          billable: true,
        },
      ]),
    ).toEqual({
      monthlyHourCap: 10,
      trackedHours: 10,
      overCapByHours: null,
    });

    expect(
      computeMonthlyHourCapStatus(12, [
        {
          startedAt: "2026-10-05T08:00:00.000Z",
          endedAt: "2026-10-05T18:00:00.000Z",
          billable: true,
        },
      ]),
    ).toEqual({
      monthlyHourCap: 12,
      trackedHours: 10,
      overCapByHours: null,
    });
  });
});

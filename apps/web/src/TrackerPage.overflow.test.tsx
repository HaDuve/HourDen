import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { render } from "@testing-library/react";
import TrackerPage from "./TrackerPage.js";
import { RunningTimerProvider } from "./running-timer/RunningTimerProvider.js";
import { resetMockEventSources } from "./test/mock-event-source.js";
import { resetWorkspaceEventsConnectionForTests } from "./workspace-events-connection.js";

vi.mock("./today-date.js", () => ({
  todayDateInTimeZone: () => "2026-11-28",
}));

const designId = "e0000000-0000-4000-8000-0000000000d1";
const sprintId = "e0000000-0000-4000-8000-0000000000d2";
const bugId = "e0000000-0000-4000-8000-0000000000d3";

const designEntry = {
  id: designId,
  projectId: null,
  startedAt: "2026-11-26T13:00:00.000Z",
  endedAt: "2026-11-26T17:00:00.000Z",
  description: "Design review",
  tags: [],
  billable: true,
  amount: 240,
  billableComplete: true,
  isRunning: false,
  durationMinutes: 240,
  invoiced: false,
  locked: false,
  originalStartedAt: null,
};

const sprintEntry = {
  ...designEntry,
  id: sprintId,
  startedAt: "2026-11-27T09:00:00.000Z",
  endedAt: "2026-11-27T11:00:00.000Z",
  description: "Sprint planning",
  amount: 120,
  durationMinutes: 120,
};

const bugEntry = {
  ...designEntry,
  id: bugId,
  startedAt: "2026-11-28T10:00:00.000Z",
  endedAt: "2026-11-28T13:00:00.000Z",
  description: "Bug fixes",
  amount: 180,
  durationMinutes: 180,
};

function createFetchMock() {
  return vi.fn((url: string, _init?: RequestInit) => {
    if (url === "/api/auth/me") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ calendarTimezone: "UTC" }),
      });
    }
    if (url.startsWith("/api/time-entries/overflow-suggestion")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          selectedEntryIds: [bugId, sprintId, designId],
          plannedSplit: {
            entryId: designId,
            splitAt: "2026-11-26T15:30:00.000Z",
            moveHours: 1.5,
          },
          moveHours: 6.5,
          entries: [bugEntry, sprintEntry, designEntry],
        }),
      });
    }
    if (url.startsWith("/api/time-entries?limit=")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          entries: [bugEntry, sprintEntry, designEntry],
        }),
      });
    }
    if (url === "/api/time-entries/running") {
      return Promise.resolve({
        ok: true,
        json: async () => ({ entry: null }),
      });
    }
    if (url === "/api/projects") {
      return Promise.resolve({ ok: true, json: async () => ({ projects: [] }) });
    }
    if (url === "/api/clients") {
      return Promise.resolve({ ok: true, json: async () => ({ clients: [] }) });
    }
    if (url === "/api/time-entries/unbilled-this-month") {
      return Promise.resolve({
        ok: true,
        json: async () => ({ totalAmount: 0, incompleteCount: 0 }),
      });
    }
    return Promise.resolve({ ok: true, json: async () => ({}) });
  });
}

describe("TrackerPage Select overflow", () => {
  beforeEach(async () => {
    resetMockEventSources();
    resetWorkspaceEventsConnectionForTests();
    vi.stubGlobal("fetch", createFetchMock());
    document.documentElement.classList.remove("dark");
  });

  it("preselects overflow entries with a planned-split marker and performs zero writes on load", async () => {
    const fetchMock = createFetchMock();
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter
        initialEntries={[
          "/tracker?organize=1&overflowClientId=c1&overflowFrom=2026-11-01&overflowTo=2026-11-30&overCapByHours=6.5",
        ]}
      >
        <RunningTimerProvider>
          <TrackerPage />
        </RunningTimerProvider>
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(/Will split at/i),
    ).toBeInTheDocument();

    const checkboxes = screen.getAllByRole("checkbox", { name: /Select entry/i });
    expect(checkboxes.filter((box) => (box as HTMLInputElement).checked)).toHaveLength(
      3,
    );

    await waitFor(() => {
      const mutating = fetchMock.mock.calls.filter((call) => {
        const init = call[1] as RequestInit | undefined;
        return Boolean(init?.method && init.method !== "GET");
      });
      expect(mutating).toHaveLength(0);
    });
  });

  it("merges overflow suggestion entries missing from the limit page into Tracker state", async () => {
    const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
      if (url === "/api/auth/me") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ calendarTimezone: "UTC" }),
        });
      }
      if (url.startsWith("/api/time-entries/overflow-suggestion")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            selectedEntryIds: [bugId, sprintId, designId],
            plannedSplit: {
              entryId: designId,
              splitAt: "2026-11-26T15:30:00.000Z",
              moveHours: 1.5,
            },
            moveHours: 6.5,
            entries: [bugEntry, sprintEntry, designEntry],
          }),
        });
      }
      if (url.startsWith("/api/time-entries?limit=")) {
        // Only the newest entry is on the current page — older overflow ids are absent.
        return Promise.resolve({
          ok: true,
          json: async () => ({ entries: [bugEntry] }),
        });
      }
      if (url === "/api/time-entries/running") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ entry: null }),
        });
      }
      if (url === "/api/projects") {
        return Promise.resolve({ ok: true, json: async () => ({ projects: [] }) });
      }
      if (url === "/api/clients") {
        return Promise.resolve({ ok: true, json: async () => ({ clients: [] }) });
      }
      if (url === "/api/time-entries/unbilled-this-month") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ totalAmount: 0, incompleteCount: 0 }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter
        initialEntries={[
          "/tracker?organize=1&overflowClientId=c1&overflowFrom=2026-11-01&overflowTo=2026-11-30&overCapByHours=6.5",
        ]}
      >
        <RunningTimerProvider>
          <TrackerPage />
        </RunningTimerProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Will split at/i)).toBeInTheDocument();
    expect(screen.getByText("Design review")).toBeInTheDocument();
    expect(screen.getByText("Sprint planning")).toBeInTheDocument();

    const checkboxes = screen.getAllByRole("checkbox", { name: /Select entry/i });
    expect(checkboxes.filter((box) => (box as HTMLInputElement).checked)).toHaveLength(
      3,
    );
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import i18n from "./i18n/i18n.js";
import TrackerPage from "./TrackerPage.js";
import { resetMockEventSources } from "./test/mock-event-source.js";
import { renderWithRunningTimer } from "./test/render-with-running-timer.js";
import { resetWorkspaceEventsConnectionForTests } from "./workspace-events-connection.js";

vi.mock("./today-date.js", () => ({
  todayDateInTimeZone: () => "2026-10-15",
}));

const morningEntry = {
  id: "e0000000-0000-4000-8000-000000000001",
  projectId: null,
  startedAt: "2026-10-15T12:00:00.000Z",
  endedAt: "2026-10-15T13:00:00.000Z",
  description: "Overhours",
  tags: [],
  billable: true,
  amount: 60,
  billableComplete: true,
  isRunning: false,
  durationMinutes: 60,
  invoiced: false,
  locked: false,
  originalStartedAt: null as string | null,
};

const movedEntry = {
  ...morningEntry,
  startedAt: "2026-11-15T12:00:00.000Z",
  endedAt: "2026-11-15T13:00:00.000Z",
  originalStartedAt: morningEntry.startedAt,
};

function createFetchMock(options?: {
  listEntries?: typeof morningEntry[];
  afterRestore?: typeof morningEntry;
  afterMoveBack?: typeof morningEntry;
}) {
  const listEntries = options?.listEntries ?? [morningEntry];
  return vi.fn((url: string, init?: RequestInit) => {
    if (url === "/api/auth/me") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ calendarTimezone: "UTC" }),
      });
    }
    if (url === "/api/time-entries?limit=50") {
      return Promise.resolve({
        ok: true,
        json: async () => ({ entries: listEntries }),
      });
    }
    if (url === "/api/time-entries/running") {
      return Promise.resolve({
        ok: true,
        json: async () => ({ entry: null }),
      });
    }
    if (url === "/api/projects") {
      return Promise.resolve({
        ok: true,
        json: async () => ({ projects: [] }),
      });
    }
    if (url === "/api/clients") {
      return Promise.resolve({
        ok: true,
        json: async () => ({ clients: [] }),
      });
    }
    if (url === "/api/time-entries/unbilled-this-month") {
      return Promise.resolve({
        ok: true,
        json: async () => ({ totalAmount: 0, incompleteCount: 0 }),
      });
    }
    if (url === "/api/time-entries/move-to-next-period/preview" && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          moves: [
            {
              id: morningEntry.id,
              fromStartedAt: morningEntry.startedAt,
              toStartedAt: movedEntry.startedAt,
              targetPeriod: { from: "2026-11-01", to: "2026-11-30" },
              skippedInvoices: [],
            },
          ],
        }),
      });
    }
    if (url === "/api/time-entries/move-to-next-period" && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          entries: [movedEntry],
          moves: [
            {
              id: morningEntry.id,
              previousStartedAt: morningEntry.startedAt,
              previousEndedAt: morningEntry.endedAt,
              previousOriginalStartedAt: null,
              fromStartedAt: morningEntry.startedAt,
              toStartedAt: movedEntry.startedAt,
              targetPeriod: { from: "2026-11-01", to: "2026-11-30" },
              skippedInvoices: [],
            },
          ],
        }),
      });
    }
    if (url === "/api/time-entries/restore-dates" && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          entries: [options?.afterRestore ?? morningEntry],
        }),
      });
    }
    if (url === "/api/time-entries/move-back" && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          entries: [options?.afterMoveBack ?? morningEntry],
        }),
      });
    }
    return Promise.reject(new Error(`Unexpected fetch: ${url}`));
  });
}

describe("TrackerPage Move to next period", () => {
  beforeEach(async () => {
    localStorage.clear();
    resetMockEventSources();
    resetWorkspaceEventsConnectionForTests();
    await i18n.changeLanguage("en");
    vi.stubGlobal("fetch", createFetchMock());
  });

  it("selects an entry, previews, and moves to the next period", async () => {
    renderWithRunningTimer(<TrackerPage />, {
      initialEntries: ["/tracker?organize=1"],
    });

    await screen.findByText("Overhours");
    fireEvent.click(screen.getByRole("checkbox", { name: /Select entry/i }));
    expect(screen.getByText(/1 entry/i)).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /Move to next period/i }),
    );
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: /^Move$/i }));

    await waitFor(() => {
      expect(screen.getByText(/moved from/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Entries moved/i)).toBeInTheDocument();
  });

  it("Undo toast restores pre-move dates", async () => {
    const fetchMock = createFetchMock();
    vi.stubGlobal("fetch", fetchMock);
    renderWithRunningTimer(<TrackerPage />, {
      initialEntries: ["/tracker?organize=1"],
    });

    await screen.findByText("Overhours");
    fireEvent.click(screen.getByRole("checkbox", { name: /Select entry/i }));
    fireEvent.click(
      screen.getByRole("button", { name: /Move to next period/i }),
    );
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: /^Move$/i }));

    await screen.findByText(/Entries moved/i);
    fireEvent.click(screen.getByRole("button", { name: /^Undo$/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/time-entries/restore-dates",
        expect.objectContaining({ method: "POST" }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByText(/moved from/i)).not.toBeInTheDocument();
    });
  });

  it("Move back clears moved-from and restores original start", async () => {
    vi.stubGlobal(
      "fetch",
      createFetchMock({
        listEntries: [movedEntry],
        afterMoveBack: morningEntry,
      }),
    );
    renderWithRunningTimer(<TrackerPage />, {
      initialEntries: ["/tracker?organize=1"],
    });

    await screen.findByText(/moved from/i);
    fireEvent.click(screen.getByRole("button", { name: /Move back/i }));

    await waitFor(() => {
      expect(screen.queryByText(/moved from/i)).not.toBeInTheDocument();
    });
  });
});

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

function createFetchMock() {
  return vi.fn((url: string) => {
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
        json: async () => ({ entries: [morningEntry] }),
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
    return Promise.reject(new Error(`Unexpected fetch: ${url}`));
  });
}

describe("TrackerPage organize mode", () => {
  beforeEach(async () => {
    localStorage.clear();
    resetMockEventSources();
    resetWorkspaceEventsConnectionForTests();
    await i18n.changeLanguage("en");
    vi.stubGlobal("fetch", createFetchMock());
  });

  it("keeps everyday Tracker free of select and Split UI", async () => {
    renderWithRunningTimer(<TrackerPage />);

    await screen.findByText("Overhours");
    expect(
      screen.queryByRole("checkbox", { name: /Select entry/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Split entry$/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /Move to next period/i }),
    ).toHaveAttribute("href", "/tracker?organize=1");
  });

  it("enters organize mode from the header link and shows select and Split", async () => {
    renderWithRunningTimer(<TrackerPage />);

    await screen.findByText("Overhours");
    fireEvent.click(
      screen.getByRole("link", { name: /Move to next period/i }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole("checkbox", { name: /Select entry/i }),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: /^Split entry$/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Done$/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /Move to next period/i }),
    ).not.toBeInTheDocument();
  });

  it("exits organize mode with Done and clears selection UI", async () => {
    renderWithRunningTimer(<TrackerPage />, {
      initialEntries: ["/tracker?organize=1"],
    });

    await screen.findByText("Overhours");
    fireEvent.click(screen.getByRole("checkbox", { name: /Select entry/i }));
    expect(screen.getByText(/1 entry/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Done$/i }));

    await waitFor(() => {
      expect(
        screen.queryByRole("checkbox", { name: /Select entry/i }),
      ).not.toBeInTheDocument();
    });
    expect(screen.queryByText(/1 entry/i)).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /Move to next period/i }),
    ).toBeInTheDocument();
  });
});

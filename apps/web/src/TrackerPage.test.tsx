import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import i18n from "./i18n/i18n.js";
import TrackerPage from "./TrackerPage.js";
import { createMatchMedia } from "./test/match-media.js";
import { MockEventSource, resetMockEventSources } from "./test/mock-event-source.js";
import { renderWithRunningTimer } from "./test/render-with-running-timer.js";
import { resetWorkspaceEventsConnectionForTests } from "./workspace-events-connection.js";
import {
  localDateAndTime,
  setTimerBarSchedule,
} from "./test/set-timer-bar-schedule.js";
import { localDatetimeValue, localTimeValue } from "./tracker/localDatetimeValue.js";

vi.mock("./today-date.js", () => ({
  todayDateInTimeZone: () => "2026-07-02",
}));

const morningEntry = {
  id: "e0000000-0000-4000-8000-000000000001",
  projectId: null,
  startedAt: "2026-07-02T08:00:00.000Z",
  endedAt: "2026-07-02T09:00:00.000Z",
  description: "Morning work",
  tags: [],
  billable: true,
  amount: 60,
  billableComplete: true,
  isRunning: false,
  durationMinutes: 60,
  invoiced: false,
  locked: false,
  originalStartedAt: null,
};

const afternoonEntry = {
  id: "e0000000-0000-4000-8000-000000000002",
  projectId: null,
  startedAt: "2026-07-02T13:00:00.000Z",
  endedAt: "2026-07-02T14:00:00.000Z",
  description: "Afternoon work",
  tags: [],
  billable: true,
  amount: 60,
  billableComplete: true,
  isRunning: false,
  durationMinutes: 60,
  invoiced: false,
  locked: false,
  originalStartedAt: null,
};

const lastMonthEntry = {
  id: "e0000000-0000-4000-8000-000000000003",
  projectId: null,
  startedAt: "2026-06-25T10:00:00.000Z",
  endedAt: "2026-06-25T11:00:00.000Z",
  description: "Last month work",
  tags: [],
  billable: true,
  amount: 60,
  billableComplete: true,
  isRunning: false,
  durationMinutes: 60,
  invoiced: false,
  locked: false,
  originalStartedAt: null,
};

function createFetchMock(
  entries: unknown[],
  running: unknown = null,
  limit = 50,
) {
  return vi.fn((url: string, init?: RequestInit) => {
    if (url === "/api/auth/me") {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ calendarTimezone: "UTC" }),
      });
    }
    if (url === `/api/time-entries?limit=${limit}`) {
      return Promise.resolve({
        ok: true,
        json: async () => ({ entries }),
      });
    }
    if (url === "/api/time-entries/running") {
      return Promise.resolve({
        ok: true,
        json: async () => ({ entry: running }),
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
        json: async () => ({
          totalAmount: 120,
          incompleteCount: 0,
        }),
      });
    }
    if (init?.method === "DELETE") {
      return Promise.resolve({ ok: true, status: 204 });
    }
    if (init?.method === "PATCH") {
      return Promise.resolve({
        ok: true,
        json: async () => morningEntry,
      });
    }
    return Promise.reject(new Error(`Unexpected fetch: ${url}`));
  });
}

describe("TrackerPage", () => {
  beforeEach(async () => {
    localStorage.clear();
    resetMockEventSources();
    resetWorkspaceEventsConnectionForTests();
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function renderTrackerPage(initialEntries?: string[]) {
    return renderWithRunningTimer(<TrackerPage />, {
      initialEntries: initialEntries ?? ["/tracker"],
    });
  }

  it("refetches entries when timer-changed is received", async () => {
    let runningFetches = 0;
    let entryFetches = 0;
    const fetchMock = vi.fn((url: string) => {
      if (url === "/api/auth/me") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ calendarTimezone: "UTC" }),
        });
      }
      if (url === "/api/time-entries?limit=50") {
        entryFetches += 1;
        return Promise.resolve({
          ok: true,
          json: async () => ({ entries: [] }),
        });
      }
      if (url === "/api/time-entries/running") {
        runningFetches += 1;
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
          json: async () => ({
            from: "2026-07-01",
            to: "2026-07-31",
            totalAmount: 0,
            incompleteCount: 0,
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(runningFetches).toBeGreaterThanOrEqual(1);
      expect(entryFetches).toBeGreaterThanOrEqual(1);
    });

    const entriesBefore = entryFetches;

    MockEventSource.instances[0]?.emit("timer-changed");

    await waitFor(() => {
      expect(entryFetches).toBeGreaterThan(entriesBefore);
    });
  });

  it("renders a unified sticky timer bar with start control when idle", async () => {
    vi.stubGlobal("fetch", createFetchMock([]));

    renderTrackerPage();

    await waitFor(() => {
      const bar = screen.getByRole("region", { name: /timer bar/i });
      expect(bar.className).toMatch(/sticky/);
      expect(screen.getByRole("button", { name: /start timer/i })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /stop timer/i })).not.toBeInTheDocument();
    });
  });

  it("shows an Unbilled chip that links to Close the Month without a calendar range", async () => {
    vi.stubGlobal("fetch", createFetchMock([morningEntry, afternoonEntry]));

    renderTrackerPage();

    const chip = await screen.findByRole("link", {
      name: /^unbilled/i,
    });
    expect(chip).toHaveAttribute("href", "/close-the-month");
    expect(chip.className).not.toMatch(/text-primary/);
    expect(within(chip).getByText(/€120\.00/)).toBeInTheDocument();
  });

  it("shows incomplete count on the Unbilled chip when greater than zero", async () => {
    const fetchMock = createFetchMock([morningEntry]);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/time-entries/unbilled-this-month") {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            totalAmount: 60,
            incompleteCount: 2,
          }),
        });
      }
      return createFetchMock([morningEntry])(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    const chip = await screen.findByRole("link", {
      name: /^unbilled/i,
    });
    expect(within(chip).getByText(/2 incomplete/i)).toBeInTheDocument();
  });

  it("shows empty Start and End on the timer bar and no header Add manual entry control", async () => {
    vi.stubGlobal("fetch", createFetchMock([]));

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("region", { name: /timer bar/i })).toBeInTheDocument();
    });

    const bar = screen.getByRole("region", { name: /timer bar/i });
    expect(within(bar).getByLabelText(/^start$/i)).toHaveValue("");
    expect(within(bar).getByLabelText(/^end$/i)).toHaveValue("");
    expect(screen.queryByRole("button", { name: /add manual entry/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /manual entry/i })).not.toBeInTheDocument();
  });

  it("shows the Running Timer as a live row in today's group and includes it in totals", async () => {
    const runningEntry = {
      ...morningEntry,
      id: "e0000000-0000-4000-8000-000000000099",
      description: "Live focus",
      endedAt: null,
      isRunning: true,
      billableComplete: false,
      durationMinutes: 15,
      amount: null,
    };
    vi.stubGlobal(
      "fetch",
      createFetchMock([morningEntry, runningEntry], runningEntry),
    );

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByText("Morning work")).toBeInTheDocument();
    });

    expect(screen.getByText("Live focus")).toBeInTheDocument();
    expect(screen.getByText(/^running$/i)).toBeInTheDocument();
    expect(screen.getAllByText(/1 h 15 min/i).length).toBeGreaterThanOrEqual(2);
  });

  it("shows the Running Timer Start on the timer bar and leaves End empty", async () => {
    const runningEntry = {
      ...morningEntry,
      endedAt: null,
      isRunning: true,
      billableComplete: false,
      durationMinutes: 5,
      amount: null,
    };
    vi.stubGlobal("fetch", createFetchMock([runningEntry], runningEntry));

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /stop timer/i })).toBeInTheDocument();
    });

    const bar = screen.getByRole("region", { name: /timer bar/i });
    const startLocal = localDatetimeValue(new Date(runningEntry.startedAt));
    const { time } = localDateAndTime(startLocal);
    await waitFor(() => {
      expect(within(bar).getByLabelText(/^start$/i)).toHaveValue(time);
    });
    expect(within(bar).getByLabelText(/^end$/i)).toHaveValue("");
  });

  it("clears Start and End when the Running Timer ends remotely without stopTimer", async () => {
    const runningEntry = {
      ...morningEntry,
      endedAt: null,
      isRunning: true,
      billableComplete: false,
      durationMinutes: 5,
      amount: null,
    };
    let isRunning = true;
    const fetchMock = createFetchMock([runningEntry], runningEntry);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/time-entries/running") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ entry: isRunning ? runningEntry : null }),
        });
      }
      return createFetchMock(
        isRunning ? [runningEntry] : [],
        isRunning ? runningEntry : null,
      )(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    const bar = screen.getByRole("region", { name: /timer bar/i });
    const startLocal = localDatetimeValue(new Date(runningEntry.startedAt));
    const { time } = localDateAndTime(startLocal);
    await waitFor(() => {
      expect(within(bar).getByLabelText(/^start$/i)).toHaveValue(time);
    });

    isRunning = false;
    MockEventSource.instances[0]?.emit("timer-changed");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /start timer/i })).toBeInTheDocument();
      expect(within(bar).getByLabelText(/^start$/i)).toHaveValue("");
      expect(within(bar).getByLabelText(/^end$/i)).toHaveValue("");
    });
  });

  it("creates a Manual Entry from Start and End on the timer bar", async () => {
    const fetchMock = createFetchMock([]);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/time-entries" && init?.method === "POST") {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: async () => morningEntry,
        });
      }
      return createFetchMock([])(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /start timer/i })).toBeInTheDocument();
    });

    const bar = screen.getByRole("region", { name: /timer bar/i });
    fireEvent.change(within(bar).getByLabelText(/^description$/i), {
      target: { value: "Backfill" },
    });
    setTimerBarSchedule(bar, {
      date: "2026-07-02",
      startTime: "08:00",
      endTime: "09:00",
    });

    fireEvent.click(within(bar).getByRole("button", { name: /add entry/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/time-entries",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            description: "Backfill",
            startedAt: new Date("2026-07-02T08:00").toISOString(),
            endedAt: new Date("2026-07-02T09:00").toISOString(),
            projectId: null,
          }),
        }),
      );
    });
  });

  it("starts a Running Timer with an optional Start time from the timer bar", async () => {
    const fetchMock = createFetchMock([]);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/time-entries/timer" && init?.method === "POST") {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: async () => ({
            ...morningEntry,
            endedAt: null,
            isRunning: true,
            billableComplete: false,
            durationMinutes: 0,
            amount: null,
          }),
        });
      }
      return createFetchMock([])(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /start timer/i })).toBeInTheDocument();
    });

    const bar = screen.getByRole("region", { name: /timer bar/i });
    setTimerBarSchedule(bar, { date: "2026-07-02", startTime: "08:00" });
    fireEvent.click(within(bar).getByRole("button", { name: /start timer/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/time-entries/timer",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            description: null,
            projectId: null,
            startedAt: new Date("2026-07-02T08:00").toISOString(),
          }),
        }),
      );
    });
  });

  it("rejects starting a timer when End is set without Start", async () => {
    const fetchMock = createFetchMock([]);
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /start timer/i })).toBeInTheDocument();
    });

    const bar = screen.getByRole("region", { name: /timer bar/i });
    setTimerBarSchedule(bar, { date: "2026-07-02", endTime: "09:00" });
    fireEvent.click(within(bar).getByRole("button", { name: /start timer/i }));

    await waitFor(() => {
      expect(screen.getByText(/start is required when end is set/i)).toBeInTheDocument();
    });
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/time-entries/timer",
      expect.anything(),
    );
  });

  it("keeps the Running Timer going when Start is changed on the timer bar", async () => {
    const runningEntry = {
      ...morningEntry,
      endedAt: null,
      isRunning: true,
      billableComplete: false,
      durationMinutes: 5,
      amount: null,
    };
    const updatedStart = "2026-07-02T07:30:00.000Z";
    const fetchMock = createFetchMock([runningEntry], runningEntry);
    fetchMock.mockImplementation(((url: string, init?: RequestInit) => {
      if (url === `/api/time-entries/${runningEntry.id}` && init?.method === "PATCH") {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ...runningEntry,
            startedAt: updatedStart,
          }),
        });
      }
      return createFetchMock([runningEntry], runningEntry)(url, init);
    }) as typeof fetchMock);
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /stop timer/i })).toBeInTheDocument();
    });

    const bar = screen.getByRole("region", { name: /timer bar/i });
    const startLocal = localDatetimeValue(new Date(updatedStart));
    const { date, time } = localDateAndTime(startLocal);
    setTimerBarSchedule(bar, { date, startTime: time });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/time-entries/${runningEntry.id}`,
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({
            startedAt: new Date(startLocal).toISOString(),
          }),
        }),
      );
    });
    expect(screen.getByRole("button", { name: /stop timer/i })).toBeInTheDocument();
  });

  it("stops the Running Timer when End is set on the timer bar", async () => {
    const runningEntry = {
      ...morningEntry,
      endedAt: null,
      isRunning: true,
      billableComplete: false,
      durationMinutes: 5,
      amount: null,
    };
    const stoppedEntry = {
      ...runningEntry,
      endedAt: new Date(localDatetimeValue(new Date("2026-07-02T09:15:00.000Z"))).toISOString(),
      isRunning: false,
      durationMinutes: 75,
    };
    const endedAtLocal = localDatetimeValue(new Date("2026-07-02T09:15:00.000Z"));
    let isRunning = true;
    const fetchMock = createFetchMock([runningEntry], runningEntry);
    fetchMock.mockImplementation(((url: string, init?: RequestInit) => {
      if (
        url === `/api/time-entries/${runningEntry.id}/stop` &&
        init?.method === "POST"
      ) {
        isRunning = false;
        return Promise.resolve({
          ok: true,
          json: async () => stoppedEntry,
        });
      }
      if (url === "/api/time-entries/running") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ entry: isRunning ? runningEntry : null }),
        });
      }
      if (url === "/api/time-entries?limit=50") {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            entries: isRunning ? [runningEntry] : [stoppedEntry],
          }),
        });
      }
      return createFetchMock([runningEntry], runningEntry)(url, init);
    }) as typeof fetchMock);
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /stop timer/i })).toBeInTheDocument();
      expect(
        within(screen.getByRole("region", { name: /timer bar/i })).getByLabelText(
          /^description$/i,
        ),
      ).toHaveValue("Morning work");
    });

    const bar = screen.getByRole("region", { name: /timer bar/i });
    const { date, time } = localDateAndTime(endedAtLocal);
    setTimerBarSchedule(bar, { date, endTime: time });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/time-entries/${runningEntry.id}/stop`,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            description: "Morning work",
            endedAt: new Date(endedAtLocal).toISOString(),
          }),
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /start timer/i })).toBeInTheDocument();
    });
    expect(within(bar).getByLabelText(/^start$/i)).toHaveValue("");
    expect(within(bar).getByLabelText(/^end$/i)).toHaveValue("");
    expect(within(bar).getByLabelText(/^description$/i)).toHaveValue("");
  });

  it("clears the timer bar when Stop timer is pressed", async () => {
    const runningEntry = {
      ...morningEntry,
      endedAt: null,
      isRunning: true,
      billableComplete: false,
      durationMinutes: 5,
      amount: null,
    };
    const stoppedEntry = {
      ...runningEntry,
      endedAt: "2026-07-02T09:15:00.000Z",
      isRunning: false,
      durationMinutes: 75,
    };
    let isRunning = true;
    const fetchMock = createFetchMock([runningEntry], runningEntry);
    fetchMock.mockImplementation(((url: string, init?: RequestInit) => {
      if (
        url === `/api/time-entries/${runningEntry.id}/stop` &&
        init?.method === "POST"
      ) {
        isRunning = false;
        return Promise.resolve({
          ok: true,
          json: async () => stoppedEntry,
        });
      }
      if (url === "/api/time-entries/running") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ entry: isRunning ? runningEntry : null }),
        });
      }
      if (url === "/api/time-entries?limit=50") {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            entries: isRunning ? [runningEntry] : [stoppedEntry],
          }),
        });
      }
      return createFetchMock([runningEntry], runningEntry)(url, init);
    }) as typeof fetchMock);
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    const bar = screen.getByRole("region", { name: /timer bar/i });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /stop timer/i })).toBeInTheDocument();
      expect(within(bar).getByLabelText(/^description$/i)).toHaveValue("Morning work");
    });

    fireEvent.click(screen.getByRole("button", { name: /stop timer/i }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /start timer/i })).toBeInTheDocument();
    });
    expect(within(bar).getByLabelText(/^start$/i)).toHaveValue("");
    expect(within(bar).getByLabelText(/^end$/i)).toHaveValue("");
    expect(within(bar).getByLabelText(/^description$/i)).toHaveValue("");
  });

  it("rejects End before the Running Timer Start without calling stop", async () => {
    const runningEntry = {
      ...morningEntry,
      startedAt: "2026-07-02T10:00:00.000Z",
      endedAt: null,
      isRunning: true,
      billableComplete: false,
      durationMinutes: 5,
      amount: null,
    };
    const fetchMock = createFetchMock([runningEntry], runningEntry);
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /stop timer/i })).toBeInTheDocument();
    });

    const bar = screen.getByRole("region", { name: /timer bar/i });
    const earlyEnd = localDatetimeValue(new Date("2026-07-02T09:00:00.000Z"));
    const { date, time } = localDateAndTime(earlyEnd);
    setTimerBarSchedule(bar, { date, endTime: time });

    await waitFor(() => {
      expect(screen.getByText(/endedat must be after startedat/i)).toBeInTheDocument();
    });
    expect(fetchMock).not.toHaveBeenCalledWith(
      `/api/time-entries/${runningEntry.id}/stop`,
      expect.anything(),
    );
  });

  it("ignores Start and End changes on the timer bar while saving", async () => {
    const runningEntry = {
      ...morningEntry,
      endedAt: null,
      isRunning: true,
      billableComplete: false,
      durationMinutes: 5,
      amount: null,
    };
    const endedAtLocal = localDatetimeValue(new Date("2026-07-02T09:15:00.000Z"));
    let resolveStop: ((value: unknown) => void) | undefined;
    const fetchMock = createFetchMock([runningEntry], runningEntry);
    fetchMock.mockImplementation(((url: string, init?: RequestInit) => {
      if (
        url === `/api/time-entries/${runningEntry.id}/stop` &&
        init?.method === "POST"
      ) {
        return new Promise((resolve) => {
          resolveStop = resolve as (value: unknown) => void;
        });
      }
      return createFetchMock([runningEntry], runningEntry)(url, init);
    }) as typeof fetchMock);
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /stop timer/i })).toBeInTheDocument();
      expect(
        within(screen.getByRole("region", { name: /timer bar/i })).getByLabelText(
          /^description$/i,
        ),
      ).toHaveValue("Morning work");
    });

    const bar = screen.getByRole("region", { name: /timer bar/i });
    const { date, time } = localDateAndTime(endedAtLocal);
    setTimerBarSchedule(bar, { date, endTime: time });

    await waitFor(() => {
      expect(resolveStop).toBeTypeOf("function");
    });

    expect(within(bar).getByLabelText(/^start$/i)).toBeDisabled();
    expect(within(bar).getByLabelText(/^end$/i)).toBeDisabled();

    const stopCallsBefore = fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === `/api/time-entries/${runningEntry.id}/stop` &&
        (init as RequestInit | undefined)?.method === "POST",
    ).length;

    const laterEnd = localDatetimeValue(new Date("2026-07-02T09:30:00.000Z"));
    const earlierStart = localDatetimeValue(new Date("2026-07-02T07:30:00.000Z"));
    setTimerBarSchedule(bar, {
      date: localDateAndTime(laterEnd).date,
      endTime: localDateAndTime(laterEnd).time,
      startTime: localDateAndTime(earlierStart).time,
    });

    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          url === `/api/time-entries/${runningEntry.id}/stop` &&
          (init as RequestInit | undefined)?.method === "POST",
      ).length,
    ).toBe(stopCallsBefore);
    expect(fetchMock).not.toHaveBeenCalledWith(
      `/api/time-entries/${runningEntry.id}`,
      expect.objectContaining({ method: "PATCH" }),
    );

    resolveStop?.({
      ok: true,
      json: async () => ({
        ...runningEntry,
        endedAt: new Date(endedAtLocal).toISOString(),
        isRunning: false,
        durationMinutes: 75,
      }),
    });
  });

  it("surfaces Manual Entry API errors from Add entry", async () => {
    const fetchMock = createFetchMock([]);
    fetchMock.mockImplementation(((url: string, init?: RequestInit) => {
      if (url === "/api/time-entries" && init?.method === "POST") {
        return Promise.resolve({
          ok: false,
          status: 400,
          json: async () => ({ error: "endedAt must be after startedAt" }),
        });
      }
      return createFetchMock([])(url, init);
    }) as typeof fetchMock);
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /start timer/i })).toBeInTheDocument();
    });

    const bar = screen.getByRole("region", { name: /timer bar/i });
    fireEvent.change(within(bar).getByLabelText(/^description$/i), {
      target: { value: "Bad range" },
    });
    setTimerBarSchedule(bar, {
      date: "2026-07-02",
      startTime: "10:00",
      endTime: "09:00",
    });
    fireEvent.click(within(bar).getByRole("button", { name: /add entry/i }));

    await waitFor(() => {
      expect(screen.getByText("endedAt must be after startedAt")).toBeInTheDocument();
    });
  });

  it("renders the page title from the message catalog", async () => {
    vi.stubGlobal("fetch", createFetchMock([]));

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Tracker" })).toBeInTheDocument();
    });
  });

  it("renders the German page title when the active locale is de", async () => {
    await i18n.changeLanguage("de");
    vi.stubGlobal("fetch", createFetchMock([]));

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Tracker" })).toBeInTheDocument();
    });
  });

  it("loads tracker entries using the default limit", async () => {
    const fetchMock = createFetchMock([morningEntry]);
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/time-entries?limit=50");
    });
  });

  it("groups entries by month and day", async () => {
    vi.stubGlobal("fetch", createFetchMock([morningEntry, lastMonthEntry]));

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByText("This month")).toBeInTheDocument();
      expect(screen.getByText("Last month")).toBeInTheDocument();
      expect(screen.getByText("Thu, Jul 2")).toBeInTheDocument();
      expect(screen.getByText("Thu, Jun 25")).toBeInTheDocument();
    });
  });

  it("reloads entries when the limit changes", async () => {
    const fetchMock = createFetchMock([morningEntry], null, 50);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/time-entries?limit=100") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ entries: [morningEntry] }),
        });
      }
      return createFetchMock([morningEntry], null, 50)(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByText("Morning work")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/show entries/i), {
      target: { value: "100" },
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/time-entries?limit=100");
    });
  });

  it("keeps a typed running-timer description when the project changes", async () => {
    const runningEntry = {
      id: "e0000000-0000-4000-8000-000000000099",
      projectId: null,
      startedAt: "2026-07-02T08:00:00.000Z",
      endedAt: null,
      description: null,
      tags: [],
      billable: true,
      amount: null,
      billableComplete: false,
      isRunning: true,
      durationMinutes: 5,
      invoiced: false,
      locked: false,
      originalStartedAt: null,
    };
    const project = {
      id: "p0000000-0000-4000-8000-000000000001",
      clientId: "c0000000-0000-4000-8000-000000000001",
      name: "Acme Project",
      color: null,
    };

    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/auth/me") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ calendarTimezone: "UTC" }),
        });
      }
      if (url === "/api/time-entries?limit=50") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ entries: [runningEntry] }),
        });
      }
      if (url === "/api/time-entries/running") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ entry: runningEntry }),
        });
      }
      if (url === "/api/projects") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ projects: [project] }),
        });
      }
      if (url === "/api/clients") {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            clients: [
              {
                id: project.clientId,
                name: "Acme Client",
                defaultRate: 60,
                legalName: null,
                addressLine1: null,
                addressLine2: null,
                invoicePrefix: null,
              },
            ],
          }),
        });
      }
      if (
        url === `/api/time-entries/${runningEntry.id}` &&
        init?.method === "PATCH"
      ) {
        const body = JSON.parse(init.body as string) as {
          description?: string | null;
          projectId?: string | null;
        };
        const updated = {
          ...runningEntry,
          description: body.description ?? runningEntry.description,
          projectId: body.projectId ?? runningEntry.projectId,
        };
        return Promise.resolve({
          ok: true,
          json: async () => updated,
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /stop timer/i })).toBeInTheDocument();
    });

    const descriptionInput = screen.getByLabelText(/^description$/i);
    fireEvent.change(descriptionInput, { target: { value: "In progress work" } });

    fireEvent.change(screen.getByLabelText(/project \(optional\)/i), {
      target: { value: project.id },
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/time-entries/${runningEntry.id}`,
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({
            projectId: project.id,
            description: "In progress work",
          }),
        }),
      );
    });

    expect(descriptionInput).toHaveValue("In progress work");
  });

  it("splits a stopped entry via the Split entry dialog and refreshes the list", async () => {
    const firstHalf = {
      ...morningEntry,
      endedAt: "2026-07-02T08:30:00.000Z",
      durationMinutes: 30,
      amount: 30,
    };
    const secondHalf = {
      ...morningEntry,
      id: "e0000000-0000-4000-8000-000000000099",
      startedAt: "2026-07-02T08:30:00.000Z",
      endedAt: "2026-07-02T09:00:00.000Z",
      durationMinutes: 30,
      amount: 30,
    };

    let listEntries: unknown[] = [morningEntry, afternoonEntry];
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (
        url === `/api/time-entries/${morningEntry.id}/split` &&
        init?.method === "POST"
      ) {
        listEntries = [firstHalf, secondHalf, afternoonEntry];
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ first: firstHalf, second: secondHalf }),
        });
      }
      return createFetchMock(listEntries)(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage(["/tracker?organize=1"]);
    await waitFor(() => {
      expect(screen.getByText("Morning work")).toBeInTheDocument();
    });

    const morningRow = screen.getByText("Morning work").closest("li");
    expect(morningRow).toBeTruthy();
    fireEvent.click(
      within(morningRow as HTMLElement).getByRole("button", {
        name: /^split entry$/i,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^split$/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/time-entries/${morningEntry.id}/split`,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ splitAt: "2026-07-02T08:30:00.000Z" }),
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getAllByText("Morning work")).toHaveLength(2);
    });
  });

  it("deletes immediately with an Undo toast and restores the same entry on Undo", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = createFetchMock([morningEntry, afternoonEntry]);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        return Promise.resolve({ ok: true, status: 204 });
      }
      return createFetchMock([morningEntry, afternoonEntry])(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();
    await waitFor(() => {
      expect(screen.getByText("Afternoon work")).toBeInTheDocument();
    });

    const listDeleteButtons = screen.getAllByRole("button", { name: /^delete$/i });
    fireEvent.click(listDeleteButtons[0]!);

    await waitFor(() => {
      expect(screen.queryByText("Afternoon work")).not.toBeInTheDocument();
      expect(screen.getByText(/entry deleted/i)).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/time-entries/"),
      expect.objectContaining({ method: "DELETE" }),
    );

    fireEvent.click(screen.getByRole("button", { name: /^undo$/i }));

    await waitFor(() => {
      expect(screen.getByText("Afternoon work")).toBeInTheDocument();
      expect(screen.queryByText(/entry deleted/i)).not.toBeInTheDocument();
    });

    await vi.advanceTimersByTimeAsync(7000);
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/time-entries/"),
      expect.objectContaining({ method: "DELETE" }),
    );
    vi.useRealTimers();
  });

  it("deletes via keyboard when the quiet Delete control is activated", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = createFetchMock([morningEntry]);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        return Promise.resolve({ ok: true, status: 204 });
      }
      return createFetchMock([morningEntry])(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();
    await waitFor(() => {
      expect(screen.getByText("Morning work")).toBeInTheDocument();
    });

    const deleteButton = screen.getByRole("button", { name: /^delete$/i });
    deleteButton.focus();
    fireEvent.keyDown(deleteButton, { key: "Enter" });
    fireEvent.click(deleteButton);

    await waitFor(() => {
      expect(screen.queryByText("Morning work")).not.toBeInTheDocument();
      expect(screen.getByText(/entry deleted/i)).toBeInTheDocument();
    });

    await vi.advanceTimersByTimeAsync(6000);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/time-entries/${morningEntry.id}`,
        expect.objectContaining({ method: "DELETE" }),
      );
    });
  });

  it("commits the delete after the Undo window when Undo is not used", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = createFetchMock([morningEntry, afternoonEntry]);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        return Promise.resolve({ ok: true, status: 204 });
      }
      return createFetchMock([morningEntry, afternoonEntry])(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();
    await waitFor(() => {
      expect(screen.getByText("Afternoon work")).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole("button", { name: /^delete$/i })[0]!);

    await waitFor(() => {
      expect(screen.queryByText("Afternoon work")).not.toBeInTheDocument();
    });

    await vi.advanceTimersByTimeAsync(6000);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/time-entries/${afternoonEntry.id}`,
        expect.objectContaining({ method: "DELETE" }),
      );
    });
    vi.useRealTimers();
  });

  it("shows a list skeleton while entries load", async () => {
    let resolveEntries: ((value: unknown) => void) | undefined;
    const fetchMock = vi.fn((url: string) => {
      if (url === "/api/auth/me") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ calendarTimezone: "UTC" }),
        });
      }
      if (url === "/api/time-entries?limit=50") {
        return new Promise((resolve) => {
          resolveEntries = resolve;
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
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    const skeleton = await screen.findByTestId("tracker-list-skeleton");
    expect(skeleton).toHaveAttribute("role", "status");
    expect(skeleton.querySelectorAll(".animate-pulse").length).toBeGreaterThan(0);

    await waitFor(() => {
      expect(resolveEntries).toBeTypeOf("function");
    });
    resolveEntries!({
      ok: true,
      json: async () => ({ entries: [morningEntry] }),
    });

    await waitFor(() => {
      expect(screen.getByText("Morning work")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("tracker-list-skeleton")).not.toBeInTheDocument();
  });

  it("patches description inline on desktop without an Edit button", async () => {
    window.matchMedia = createMatchMedia(true) as typeof window.matchMedia;
    const fetchMock = createFetchMock([morningEntry]);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (
        url === `/api/time-entries/${morningEntry.id}` &&
        init?.method === "PATCH"
      ) {
        const body = JSON.parse(init.body as string) as { description?: string };
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ...morningEntry,
            description: body.description ?? morningEntry.description,
          }),
        });
      }
      return createFetchMock([morningEntry])(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByText("Morning work")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^edit$/i })).not.toBeInTheDocument();
    });

    const morningRow = document.querySelector(
      `[data-entry-id="${morningEntry.id}"]`,
    ) as HTMLElement;
    fireEvent.click(
      within(morningRow).getByRole("button", { name: /morning work/i }),
    );
    const input = screen.getByDisplayValue("Morning work");
    fireEvent.change(input, { target: { value: "Revised work" } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/time-entries/${morningEntry.id}`,
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ description: "Revised work" }),
        }),
      );
      expect(screen.getByText("Revised work")).toBeInTheDocument();
    });
  });

  it("re-buckets an entry when its start date moves to another day", async () => {
    window.matchMedia = createMatchMedia(true) as typeof window.matchMedia;
    const fetchMock = createFetchMock([morningEntry, lastMonthEntry]);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (
        url === `/api/time-entries/${morningEntry.id}` &&
        init?.method === "PATCH"
      ) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ...morningEntry,
            startedAt: "2026-06-25T08:00:00.000Z",
            endedAt: "2026-06-25T09:00:00.000Z",
          }),
        });
      }
      return createFetchMock([morningEntry, lastMonthEntry])(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByText("This month")).toBeInTheDocument();
      expect(screen.getByText("Last month")).toBeInTheDocument();
      expect(screen.getByText("Thu, Jul 2")).toBeInTheDocument();
    });

    const morningRow = screen.getByText("Morning work").closest("li");
    expect(morningRow).not.toBeNull();
    fireEvent.click(within(morningRow!).getByRole("button", { name: /^change date$/i }));
    const dateInput = screen.getByLabelText(/^date$/i);
    fireEvent.change(dateInput, { target: { value: "2026-06-25" } });
    fireEvent.blur(dateInput);

    await waitFor(() => {
      const jun25Header = screen.getByText("Thu, Jun 25").closest("div");
      expect(jun25Header).not.toBeNull();
      expect(within(jun25Header!.parentElement!).getAllByText("Morning work").length).toBe(1);
      expect(screen.queryByText("Thu, Jul 2")).not.toBeInTheDocument();
      expect(screen.queryByText("This month")).not.toBeInTheDocument();
      expect(screen.getByText("Last month")).toBeInTheDocument();
    });
  });

  it("surfaces PATCH error messages from the API", async () => {
    window.matchMedia = createMatchMedia(true) as typeof window.matchMedia;
    const fetchMock = createFetchMock([morningEntry]);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (
        url === `/api/time-entries/${morningEntry.id}` &&
        init?.method === "PATCH"
      ) {
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => ({ error: "Invoiced Time Entry is read-only" }),
        });
      }
      return createFetchMock([morningEntry])(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByText("Morning work")).toBeInTheDocument();
    });

    const morningRow = document.querySelector(
      `[data-entry-id="${morningEntry.id}"]`,
    ) as HTMLElement;
    fireEvent.click(
      within(morningRow).getByRole("button", { name: /morning work/i }),
    );
    const input = screen.getByDisplayValue("Morning work");
    fireEvent.change(input, { target: { value: "Blocked edit" } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(screen.getByText("Invoiced Time Entry is read-only")).toBeInTheDocument();
    });
  });

  it("surfaces invalid range PATCH errors from the API", async () => {
    window.matchMedia = createMatchMedia(true) as typeof window.matchMedia;
    const fetchMock = createFetchMock([morningEntry]);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (
        url === `/api/time-entries/${morningEntry.id}` &&
        init?.method === "PATCH"
      ) {
        return Promise.resolve({
          ok: false,
          status: 400,
          json: async () => ({ error: "endedAt must be after startedAt" }),
        });
      }
      return createFetchMock([morningEntry])(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByText("Morning work")).toBeInTheDocument();
    });

    const morningRow = screen.getByText("Morning work").closest("li");
    fireEvent.click(within(morningRow!).getByRole("button", { name: /^end:/i }));
    const endInput = within(morningRow!).getByLabelText(/^end$/i);
    fireEvent.change(endInput, { target: { value: "07:00" } });
    fireEvent.blur(endInput);

    await waitFor(() => {
      expect(screen.getByText("endedAt must be after startedAt")).toBeInTheDocument();
    });
  });

  it("surfaces not found PATCH errors from the API", async () => {
    window.matchMedia = createMatchMedia(true) as typeof window.matchMedia;
    const fetchMock = createFetchMock([morningEntry]);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (
        url === `/api/time-entries/${morningEntry.id}` &&
        init?.method === "PATCH"
      ) {
        return Promise.resolve({
          ok: false,
          status: 404,
          json: async () => ({ error: "Time Entry not found" }),
        });
      }
      return createFetchMock([morningEntry])(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByText("Morning work")).toBeInTheDocument();
    });

    const morningRow = document.querySelector(
      `[data-entry-id="${morningEntry.id}"]`,
    ) as HTMLElement;
    fireEvent.click(
      within(morningRow).getByRole("button", { name: /morning work/i }),
    );
    const input = screen.getByDisplayValue("Morning work");
    fireEvent.change(input, { target: { value: "Missing entry" } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(screen.getByText("Time Entry not found")).toBeInTheDocument();
    });
  });

  it("updates duration from the server after an inline end edit", async () => {
    window.matchMedia = createMatchMedia(true) as typeof window.matchMedia;
    const fetchMock = createFetchMock([morningEntry]);
    const updatedEndedAt = "2026-07-02T12:00:00.000Z";
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (
        url === `/api/time-entries/${morningEntry.id}` &&
        init?.method === "PATCH"
      ) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ...morningEntry,
            endedAt: updatedEndedAt,
            durationMinutes: 240,
          }),
        });
      }
      return createFetchMock([morningEntry])(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderTrackerPage();

    await waitFor(() => {
      expect(screen.getByText("Morning work")).toBeInTheDocument();
    });

    const morningRow = screen.getByText("Morning work").closest("li");
    fireEvent.click(within(morningRow!).getByRole("button", { name: /^end:/i }));
    const endInput = within(morningRow!).getByLabelText(/^end$/i);
    fireEvent.change(endInput, {
      target: { value: localTimeValue(new Date(updatedEndedAt)) },
    });
    fireEvent.blur(endInput);

    await waitFor(() => {
      const row = screen.getByText("Morning work").closest("li");
      expect(within(row!).getByText("4 h")).toBeInTheDocument();
    });
  });
});

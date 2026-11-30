import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import i18n from "../i18n/i18n.js";
import { createMatchMedia } from "../test/match-media.js";
import { TrackerEntryRow } from "./TrackerEntryRow.js";

const project = {
  id: "p0000000-0000-4000-8000-000000000001",
  clientId: "c0000000-0000-4000-8000-000000000001",
  name: "Acme Project",
  color: null,
};

const projectGroups = [
  {
    clientId: project.clientId,
    clientName: "Acme Client",
    projects: [project],
  },
];

const stoppedEntry = {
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

function renderRow(
  overrides: Partial<Parameters<typeof TrackerEntryRow>[0]> = {},
) {
  const onPatch = vi.fn().mockResolvedValue(undefined);
  const onSplit = vi.fn().mockResolvedValue(undefined);
  render(
    <TrackerEntryRow
      entry={stoppedEntry}
      projectName={null}
      projectGroups={projectGroups}
      isMobile={false}
      formatDurationMinutes={(m) => `${m} min`}
      formatCurrency={(amount) => `€${amount.toFixed(2)}`}
      formatDateTime={() => "08:00"}
      saving={false}
      onPatch={onPatch}
      onSplit={onSplit}
      onDelete={() => undefined}
      onMobileEdit={() => undefined}
      {...overrides}
    />,
  );
  return { onPatch, onSplit };
}

describe("TrackerEntryRow", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    window.matchMedia = createMatchMedia(true) as typeof window.matchMedia;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("patches description when the inline field is saved on desktop", async () => {
    const { onPatch } = renderRow();

    fireEvent.click(screen.getByRole("button", { name: /morning work/i }));

    const input = screen.getByLabelText(/^description$/i);
    fireEvent.change(input, { target: { value: "Updated work" } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(onPatch).toHaveBeenCalledWith({ description: "Updated work" });
    });
  });

  it("applies a recent description suggestion and its project on empty description edit", async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url === "/api/time-entries/suggestions?q=") {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            suggestions: [
              { description: "Pairing session", projectId: project.id },
              { description: "Standup notes", projectId: null },
              { description: "Docs pass", projectId: project.id },
            ],
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const { onPatch } = renderRow({
      entry: {
        ...stoppedEntry,
        description: "",
        projectId: null,
        billableComplete: false,
        amount: null,
      },
    });

    fireEvent.click(screen.getByRole("button", { name: /no description/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/time-entries/suggestions?q=");
      expect(
        screen.getByRole("option", { name: "Pairing session" }),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("option", { name: "Pairing session" }));

    await waitFor(() => {
      expect(onPatch).toHaveBeenCalledWith({
        description: "Pairing session",
        projectId: project.id,
      });
    });
  });

  it("patches project when a client-grouped option is selected on desktop", async () => {
    const { onPatch } = renderRow();

    fireEvent.click(screen.getByRole("button", { name: /no project/i }));

    fireEvent.change(screen.getByLabelText(/project \(optional\)/i), {
      target: { value: project.id },
    });

    await waitFor(() => {
      expect(onPatch).toHaveBeenCalledWith({ projectId: project.id });
    });
  });

  it("patches startedAt when the inline start time is saved on desktop", async () => {
    const { onPatch } = renderRow();

    fireEvent.click(screen.getByRole("button", { name: /^start:/i }));

    const startInput = screen.getByLabelText(/^start$/i);
    expect(startInput).toHaveAttribute("type", "time");
    fireEvent.change(startInput, { target: { value: "07:30" } });
    fireEvent.blur(startInput);

    const start = new Date(stoppedEntry.startedAt);
    const expected = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate(),
      7,
      30,
    ).toISOString();

    await waitFor(() => {
      expect(onPatch).toHaveBeenCalledWith({ startedAt: expected });
    });
  });

  it("does not patch start when the inline time is blurred without edits", async () => {
    const entryWithSeconds = {
      ...stoppedEntry,
      startedAt: "2026-07-02T08:34:42.123Z",
    };
    const { onPatch } = renderRow({
      entry: entryWithSeconds,
      formatDateTime: (iso) => iso,
    });

    fireEvent.click(screen.getByRole("button", { name: /^start:/i }));
    fireEvent.blur(screen.getByLabelText(/^start$/i));

    await waitFor(() => {
      expect(onPatch).not.toHaveBeenCalled();
    });
  });

  it("patches endedAt when the inline end time is saved on desktop", async () => {
    const { onPatch } = renderRow();

    fireEvent.click(screen.getByRole("button", { name: /^end:/i }));

    const endInput = screen.getByLabelText(/^end$/i);
    expect(endInput).toHaveAttribute("type", "time");
    fireEvent.change(endInput, { target: { value: "10:30" } });
    fireEvent.blur(endInput);

    const end = new Date(stoppedEntry.endedAt);
    const expected = new Date(
      end.getFullYear(),
      end.getMonth(),
      end.getDate(),
      10,
      30,
    ).toISOString();

    await waitFor(() => {
      expect(onPatch).toHaveBeenCalledWith({ endedAt: expected });
    });
  });

  it("does not patch end when the inline time is blurred without edits", async () => {
    const entryWithSeconds = {
      ...stoppedEntry,
      endedAt: "2026-07-02T09:45:12.456Z",
    };
    const { onPatch } = renderRow({
      entry: entryWithSeconds,
      formatDateTime: (iso) => iso,
    });

    fireEvent.click(screen.getByRole("button", { name: /^end:/i }));
    fireEvent.blur(screen.getByLabelText(/^end$/i));

    await waitFor(() => {
      expect(onPatch).not.toHaveBeenCalled();
    });
  });

  it("patches start and end together when the calendar date changes", async () => {
    const { onPatch } = renderRow();

    fireEvent.click(screen.getByRole("button", { name: /^change date$/i }));

    const dateInput = screen.getByLabelText(/^date$/i);
    expect(dateInput).toHaveAttribute("type", "date");
    fireEvent.change(dateInput, { target: { value: "2026-07-05" } });
    fireEvent.blur(dateInput);

    const start = new Date(stoppedEntry.startedAt);
    const end = new Date(stoppedEntry.endedAt!);
    const expectedStart = new Date(
      2026,
      6,
      5,
      start.getHours(),
      start.getMinutes(),
    ).toISOString();
    const expectedEnd = new Date(
      2026,
      6,
      5,
      end.getHours(),
      end.getMinutes(),
    ).toISOString();

    await waitFor(() => {
      expect(onPatch).toHaveBeenCalledWith({
        startedAt: expectedStart,
        endedAt: expectedEnd,
      });
    });
  });

  it("shifts an overnight entry by the calendar delta instead of collapsing it", async () => {
    const overnight = {
      ...stoppedEntry,
      startedAt: new Date(2026, 6, 2, 22, 0).toISOString(),
      endedAt: new Date(2026, 6, 3, 2, 0).toISOString(),
    };
    const { onPatch } = renderRow({ entry: overnight });

    fireEvent.click(screen.getByRole("button", { name: /^change date$/i }));
    fireEvent.change(screen.getByLabelText(/^date$/i), {
      target: { value: "2026-07-05" },
    });
    fireEvent.blur(screen.getByLabelText(/^date$/i));

    await waitFor(() => {
      expect(onPatch).toHaveBeenCalledWith({
        startedAt: new Date(2026, 6, 5, 22, 0).toISOString(),
        endedAt: new Date(2026, 6, 6, 2, 0).toISOString(),
      });
    });
  });

  it("does not offer inline edit controls for running entries", () => {
    renderRow({
      entry: {
        ...stoppedEntry,
        endedAt: null,
        isRunning: true,
        billableComplete: false,
        amount: null,
        durationMinutes: 5,
      },
    });

    expect(screen.queryByRole("button", { name: /morning work/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();
  });

  it("keeps issued-linked entries editable until Sent", () => {
    renderRow({
      entry: { ...stoppedEntry, invoiced: true, locked: false },
    });

    expect(
      screen.getByRole("button", { name: /morning work/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /delete/i })).toBeEnabled();
  });

  it("shows an invoiced status button instead of delete for Sent-locked entries", () => {
    renderRow({
      entry: { ...stoppedEntry, invoiced: true, locked: true },
    });

    expect(screen.queryByRole("button", { name: /morning work/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();

    const invoicedButton = screen.getByRole("button", { name: /^invoiced$/i });
    expect(invoicedButton).toBeDisabled();
  });

  it("shows the invoiced status button on mobile Sent-locked rows", () => {
    renderRow({
      isMobile: true,
      entry: { ...stoppedEntry, invoiced: true, locked: true },
    });

    expect(
      screen.queryByRole("button", {
        name: /morning work.*no project.*08:00/i,
      }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^invoiced$/i })).toBeDisabled();
  });

  it("explains why Sent-locked entry fields are read-only via tooltip", () => {
    renderRow({
      entry: { ...stoppedEntry, invoiced: true, locked: true },
    });

    const helpText =
      "This time entry is on a Sent invoice and cannot be edited or deleted.";

    expect(screen.getAllByTitle(helpText)).toHaveLength(2);
    expect(screen.getByRole("button", { name: /^invoiced$/i })).toHaveAttribute(
      "title",
      helpText,
    );
  });

  it("opens the mobile edit sheet when a stopped entry row is tapped", () => {
    const onMobileEdit = vi.fn();
    renderRow({ isMobile: true, onMobileEdit });

    fireEvent.click(
      screen.getByRole("button", {
        name: /morning work.*no project.*08:00/i,
      }),
    );

    expect(onMobileEdit).toHaveBeenCalled();
  });

  it("shows a project color swatch before the project name, not a colored row border", () => {
    renderRow({
      entry: { ...stoppedEntry, projectId: project.id },
      projectName: project.name,
      projectColor: "#3b82f6",
    });

    const swatch = screen.getByTestId("project-color-swatch");
    expect(swatch).toHaveStyle({ backgroundColor: "rgb(59, 130, 246)" });
    expect(swatch.className).toMatch(/rounded-full/);
    expect(swatch.className).not.toMatch(/border-l-/);

    const row = screen.getByText("Morning work").closest("li");
    expect(row?.className ?? "").not.toMatch(/border-l-/);
    expect(row?.getAttribute("style") ?? "").not.toMatch(/border/i);
  });

  it("shows a neutral marker when the entry has no project", () => {
    renderRow();

    const swatch = screen.getByTestId("project-color-swatch");
    expect(swatch).toHaveAttribute("data-neutral", "true");
  });

  it("hides Split entry outside organize mode", () => {
    renderRow();
    expect(
      screen.queryByRole("button", { name: /^split entry$/i }),
    ).not.toBeInTheDocument();
  });

  it("opens the Split entry dialog from the row action and confirms the midpoint", async () => {
    const { onSplit } = renderRow({ allowSplit: true });

    fireEvent.click(screen.getByRole("button", { name: /^split entry$/i }));
    expect(screen.getByRole("dialog", { name: /split entry/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^split$/i }));

    await waitFor(() => {
      expect(onSplit).toHaveBeenCalledWith("2026-07-02T08:30:00.000Z");
    });
  });

  it("disables Split entry for Invoiced Entries with a reason", () => {
    renderRow({
      allowSplit: true,
      entry: { ...stoppedEntry, invoiced: true, locked: false },
    });

    const splitButton = screen.getByRole("button", { name: /^split entry$/i });
    expect(splitButton).toBeDisabled();
    expect(splitButton).toHaveAttribute(
      "title",
      "Invoiced Time Entries cannot be split",
    );
    const reasonId = splitButton.getAttribute("aria-describedby");
    expect(reasonId).toBeTruthy();
    const reason = document.getElementById(reasonId!);
    expect(reason).toHaveTextContent(/invoiced time entries cannot be split/i);
    expect(splitButton.parentElement).toContainElement(reason);
  });

  it("does not offer Split entry for the Running Timer", () => {
    renderRow({
      allowSplit: true,
      entry: {
        ...stoppedEntry,
        endedAt: null,
        isRunning: true,
        billableComplete: false,
        amount: null,
        durationMinutes: 5,
      },
    });

    expect(
      screen.queryByRole("button", { name: /^split entry$/i }),
    ).not.toBeInTheDocument();
  });

  it("hides the resting Delete button behind a quiet row action on desktop", () => {
    renderRow();

    const deleteButton = screen.getByRole("button", { name: /^delete$/i });
    expect(deleteButton.className).toMatch(/opacity-0/);
    expect(deleteButton.className).not.toMatch(/border-destructive/);
  });

  it("uses a short Split label on mobile so the row actions stay compact", () => {
    renderRow({ isMobile: true, allowSplit: true });

    const splitButton = screen.getByRole("button", { name: /^split entry$/i });
    expect(splitButton).toHaveTextContent(/^split$/i);
    expect(splitButton).not.toHaveTextContent(/split entry/i);

    const deleteButton = screen.getByRole("button", { name: /^delete$/i });
    expect(deleteButton).toHaveTextContent("…");
    expect(deleteButton.className).not.toMatch(/opacity-0/);
    expect(deleteButton.className).not.toMatch(/border-destructive/);
  });
});

import { describe, expect, it } from "vitest";
import { summarizeMonthReadiness } from "./month-readiness.js";

describe("summarizeMonthReadiness", () => {
  const timeZone = "Europe/Berlin";
  const from = "2026-10-01";
  const to = "2026-10-31";

  const bandao = {
    id: "client-bandao",
    name: "Bandao",
    hasRecipient: true,
    from,
    to,
  };
  const hannah = {
    id: "client-hannah",
    name: "Hannah",
    hasRecipient: false,
    from,
    to,
  };

  it("ranks Clients with text readiness counts, unbilled amount, and invoice status", () => {
    const summary = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "e1",
            clientId: bandao.id,
            startedAt: "2026-10-05T10:00:00.000Z",
            endedAt: "2026-10-05T11:00:00.000Z",
            amount: 85,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "Dev",
          },
          {
            id: "e2",
            clientId: bandao.id,
            startedAt: "2026-10-06T10:00:00.000Z",
            endedAt: "2026-10-06T11:00:00.000Z",
            amount: null,
            billable: true,
            billableComplete: false,
            invoiced: false,
            description: null,
          },
          {
            id: "e3",
            clientId: hannah.id,
            startedAt: "2026-10-07T10:00:00.000Z",
            endedAt: "2026-10-07T12:00:00.000Z",
            amount: 200,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "Coaching",
          },
        ],
        clients: [bandao, hannah],
        invoices: [],
        invoiceSenderConfigured: true,
      },
      { timeZone },
    );

    expect(summary.from).toBe(from);
    expect(summary.to).toBe(to);
    expect(summary.invoiceSenderConfigured).toBe(true);
    expect(summary.monthClosed).toBe(false);

    // Incomplete / blockers first (Bandao incomplete, Hannah missing recipient)
    expect(summary.clients.map((c) => c.clientId)).toEqual([
      bandao.id,
      hannah.id,
    ]);

    const bandaoRow = summary.clients[0]!;
    expect(bandaoRow).toMatchObject({
      clientName: "Bandao",
      from,
      to,
      billableCompleteCount: 1,
      stoppedEntryCount: 2,
      unbilledAmount: 85,
      invoiceStatus: "none",
      missingRecipient: false,
    });
    expect(bandaoRow.incompleteEntries).toEqual([
      {
        id: "e2",
        description: null,
        startedAt: "2026-10-06T10:00:00.000Z",
      },
    ]);

    const hannahRow = summary.clients[1]!;
    expect(hannahRow).toMatchObject({
      clientName: "Hannah",
      from,
      to,
      billableCompleteCount: 1,
      stoppedEntryCount: 1,
      unbilledAmount: 200,
      invoiceStatus: "none",
      missingRecipient: true,
      incompleteEntries: [],
    });
  });

  it("sorts ready-to-invoice Clients before already-invoiced ones, blockers first", () => {
    const ready = {
      id: "client-ready",
      name: "Ready Co",
      hasRecipient: true,
      from,
      to,
    };
    const done = {
      id: "client-done",
      name: "Done Co",
      hasRecipient: true,
      from,
      to,
    };
    const blocked = {
      id: "client-blocked",
      name: "Blocked Co",
      hasRecipient: false,
      from,
      to,
    };

    const summary = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "a",
            clientId: ready.id,
            startedAt: "2026-10-01T10:00:00.000Z",
            endedAt: "2026-10-01T11:00:00.000Z",
            amount: 50,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "A",
          },
          {
            id: "b",
            clientId: done.id,
            startedAt: "2026-10-02T10:00:00.000Z",
            endedAt: "2026-10-02T11:00:00.000Z",
            amount: 60,
            billable: true,
            billableComplete: true,
            invoiced: true,
            description: "B",
          },
          {
            id: "c",
            clientId: blocked.id,
            startedAt: "2026-10-03T10:00:00.000Z",
            endedAt: "2026-10-03T11:00:00.000Z",
            amount: 70,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "C",
          },
        ],
        clients: [ready, done, blocked],
        invoices: [
          {
            clientId: done.id,
            status: "sent",
            periodStart: from,
            periodEnd: to,
          },
        ],
        invoiceSenderConfigured: true,
      },
      { timeZone },
    );

    expect(summary.clients.map((c) => c.clientName)).toEqual([
      "Blocked Co",
      "Ready Co",
      "Done Co",
    ]);
    expect(summary.clients[2]!.invoiceStatus).toBe("sent");
    expect(summary.clients[2]!.unbilledAmount).toBe(0);
  });

  it("marks the month closed when every Client with Billable Complete time has an issued or Sent Invoice", () => {
    const summary = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "e1",
            clientId: bandao.id,
            startedAt: "2026-10-05T10:00:00.000Z",
            endedAt: "2026-10-05T11:00:00.000Z",
            amount: 85,
            billable: true,
            billableComplete: true,
            invoiced: true,
            description: "Dev",
          },
          {
            id: "e2",
            clientId: hannah.id,
            startedAt: "2026-10-06T10:00:00.000Z",
            endedAt: "2026-10-06T11:00:00.000Z",
            amount: null,
            billable: true,
            billableComplete: false,
            invoiced: false,
            description: null,
          },
        ],
        clients: [bandao, hannah],
        invoices: [
          {
            clientId: bandao.id,
            status: "issued",
            periodStart: from,
            periodEnd: to,
          },
        ],
        invoiceSenderConfigured: true,
      },
      { timeZone },
    );

    expect(summary.monthClosed).toBe(true);
    expect(summary.clients).toHaveLength(2);
  });

  it("excludes entries outside the Billing Period and Running Timers from stopped counts", () => {
    const summary = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "in",
            clientId: bandao.id,
            startedAt: "2026-10-05T10:00:00.000Z",
            endedAt: "2026-10-05T11:00:00.000Z",
            amount: 85,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "In",
          },
          {
            id: "out",
            clientId: bandao.id,
            startedAt: "2026-09-15T10:00:00.000Z",
            endedAt: "2026-09-15T11:00:00.000Z",
            amount: 85,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "Out",
          },
          {
            id: "running",
            clientId: bandao.id,
            startedAt: "2026-10-20T10:00:00.000Z",
            endedAt: null,
            amount: null,
            billable: true,
            billableComplete: false,
            invoiced: false,
            description: "Running",
          },
        ],
        clients: [bandao],
        invoices: [],
        invoiceSenderConfigured: true,
      },
      { timeZone },
    );

    expect(summary.clients).toHaveLength(1);
    expect(summary.clients[0]).toMatchObject({
      billableCompleteCount: 1,
      stoppedEntryCount: 1,
      incompleteEntries: [],
    });
  });

  it("counts entries strictly within a cross-month Billing Period (no calendar-month monthKey filter)", () => {
    const periodFrom = "2026-10-25";
    const periodTo = "2026-11-21";
    const sliding = { ...bandao, from: periodFrom, to: periodTo };
    const summary = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "oct",
            clientId: bandao.id,
            startedAt: "2026-10-27T10:00:00.000Z",
            endedAt: "2026-10-27T11:00:00.000Z",
            amount: 85,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "October day",
          },
          {
            id: "nov",
            clientId: bandao.id,
            startedAt: "2026-11-10T10:00:00.000Z",
            endedAt: "2026-11-10T11:00:00.000Z",
            amount: 85,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "November day",
          },
          {
            id: "before",
            clientId: bandao.id,
            startedAt: "2026-10-20T10:00:00.000Z",
            endedAt: "2026-10-20T11:00:00.000Z",
            amount: 85,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "Before period",
          },
        ],
        clients: [sliding],
        invoices: [],
        invoiceSenderConfigured: true,
      },
      { timeZone },
    );

    expect(summary.clients).toHaveLength(1);
    expect(summary.clients[0]).toMatchObject({
      from: periodFrom,
      to: periodTo,
      billableCompleteCount: 2,
      stoppedEntryCount: 2,
      unbilledAmount: 170,
    });
  });

  it("matches Invoice status by period overlap, not calendar month of period end", () => {
    const periodFrom = "2026-10-25";
    const periodTo = "2026-11-21";
    const sliding = { ...bandao, from: periodFrom, to: periodTo };
    const summary = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "e1",
            clientId: bandao.id,
            startedAt: "2026-11-01T10:00:00.000Z",
            endedAt: "2026-11-01T11:00:00.000Z",
            amount: 85,
            billable: true,
            billableComplete: true,
            invoiced: true,
            description: "Dev",
          },
        ],
        clients: [sliding],
        invoices: [
          {
            clientId: bandao.id,
            status: "sent",
            periodStart: "2026-10-25",
            periodEnd: "2026-11-21",
          },
          {
            // Same calendar month end as another Client's period, wrong Client
            clientId: "other",
            status: "issued",
            periodStart: "2026-11-01",
            periodEnd: "2026-11-30",
          },
        ],
        invoiceSenderConfigured: true,
      },
      { timeZone },
    );

    expect(summary.clients[0]!.invoiceStatus).toBe("sent");
    expect(summary.monthClosed).toBe(true);
  });

  it("does not treat a non-overlapping same-month Invoice as covering the Client period", () => {
    const periodFrom = "2026-10-25";
    const periodTo = "2026-11-21";
    const sliding = { ...bandao, from: periodFrom, to: periodTo };
    const summary = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "e1",
            clientId: bandao.id,
            startedAt: "2026-11-01T10:00:00.000Z",
            endedAt: "2026-11-01T11:00:00.000Z",
            amount: 85,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "Dev",
          },
        ],
        clients: [sliding],
        invoices: [
          {
            // Ends in November but does not overlap 25 Oct – 21 Nov
            clientId: bandao.id,
            status: "sent",
            periodStart: "2026-11-22",
            periodEnd: "2026-12-19",
          },
        ],
        invoiceSenderConfigured: true,
      },
      { timeZone },
    );

    expect(summary.clients[0]!.invoiceStatus).toBe("none");
    expect(summary.monthClosed).toBe(false);
  });

  it("summarizes each Client against its own Billing Period", () => {
    const calendar = { ...hannah, from: "2026-11-01", to: "2026-11-30", hasRecipient: true };
    const sliding = {
      ...bandao,
      from: "2026-10-25",
      to: "2026-11-21",
    };
    const summary = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "oct-sliding",
            clientId: bandao.id,
            startedAt: "2026-10-27T10:00:00.000Z",
            endedAt: "2026-10-27T11:00:00.000Z",
            amount: 85,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "Sliding Oct",
          },
          {
            id: "nov-calendar",
            clientId: hannah.id,
            startedAt: "2026-11-05T10:00:00.000Z",
            endedAt: "2026-11-05T11:00:00.000Z",
            amount: 100,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "Calendar Nov",
          },
          {
            id: "oct-calendar-out",
            clientId: hannah.id,
            startedAt: "2026-10-27T10:00:00.000Z",
            endedAt: "2026-10-27T11:00:00.000Z",
            amount: 100,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "Outside Hannah calendar month",
          },
        ],
        clients: [sliding, calendar],
        invoices: [],
        invoiceSenderConfigured: true,
      },
      { timeZone },
    );

    expect(summary.from).toBeNull();
    expect(summary.to).toBeNull();
    expect(summary.monthClosed).toBe(false);

    const bandaoRow = summary.clients.find((c) => c.clientId === bandao.id)!;
    expect(bandaoRow).toMatchObject({
      from: "2026-10-25",
      to: "2026-11-21",
      billableCompleteCount: 1,
      unbilledAmount: 85,
    });

    const hannahRow = summary.clients.find((c) => c.clientId === hannah.id)!;
    expect(hannahRow).toMatchObject({
      from: "2026-11-01",
      to: "2026-11-30",
      billableCompleteCount: 1,
      unbilledAmount: 100,
    });
  });

  it("marks month closed when Clients with different periods are each invoiced", () => {
    const calendar = {
      ...hannah,
      from: "2026-11-01",
      to: "2026-11-30",
      hasRecipient: true,
    };
    const sliding = {
      ...bandao,
      from: "2026-10-25",
      to: "2026-11-21",
    };
    const summary = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "a",
            clientId: bandao.id,
            startedAt: "2026-11-01T10:00:00.000Z",
            endedAt: "2026-11-01T11:00:00.000Z",
            amount: 85,
            billable: true,
            billableComplete: true,
            invoiced: true,
            description: "A",
          },
          {
            id: "b",
            clientId: hannah.id,
            startedAt: "2026-11-05T10:00:00.000Z",
            endedAt: "2026-11-05T11:00:00.000Z",
            amount: 100,
            billable: true,
            billableComplete: true,
            invoiced: true,
            description: "B",
          },
        ],
        clients: [sliding, calendar],
        invoices: [
          {
            clientId: bandao.id,
            status: "sent",
            periodStart: "2026-10-25",
            periodEnd: "2026-11-21",
          },
          {
            clientId: hannah.id,
            status: "issued",
            periodStart: "2026-11-01",
            periodEnd: "2026-11-30",
          },
        ],
        invoiceSenderConfigured: true,
      },
      { timeZone },
    );

    expect(summary.monthClosed).toBe(true);
  });

  it("ignores entries without a Client and surfaces Invoice Sender configuration", () => {
    const summary = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "orphan",
            clientId: null,
            startedAt: "2026-10-05T10:00:00.000Z",
            endedAt: "2026-10-05T11:00:00.000Z",
            amount: null,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "Orphan",
          },
        ],
        clients: [bandao],
        invoices: [],
        invoiceSenderConfigured: false,
      },
      { timeZone },
    );

    expect(summary.clients).toEqual([]);
    expect(summary.invoiceSenderConfigured).toBe(false);
    expect(summary.monthClosed).toBe(true);
  });

  it("reports over-cap hours from billable tracked time against the Monthly Hour Cap", () => {
    const capped = { ...bandao, monthlyHourCap: 3 };
    const summary = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "complete",
            clientId: bandao.id,
            startedAt: "2026-10-05T08:00:00.000Z",
            endedAt: "2026-10-05T12:00:00.000Z",
            amount: 240,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "Dev",
          },
          {
            id: "missing-desc",
            clientId: bandao.id,
            startedAt: "2026-10-06T08:00:00.000Z",
            endedAt: "2026-10-06T10:30:00.000Z",
            amount: null,
            billable: true,
            billableComplete: false,
            invoiced: false,
            description: null,
          },
          {
            id: "non-billable",
            clientId: bandao.id,
            startedAt: "2026-10-07T08:00:00.000Z",
            endedAt: "2026-10-07T18:00:00.000Z",
            amount: null,
            billable: false,
            billableComplete: false,
            invoiced: false,
            description: "Internal",
          },
          {
            id: "running",
            clientId: bandao.id,
            startedAt: "2026-10-08T08:00:00.000Z",
            endedAt: null,
            amount: null,
            billable: true,
            billableComplete: false,
            invoiced: false,
            description: null,
          },
        ],
        clients: [capped],
        invoices: [],
        invoiceSenderConfigured: true,
      },
      { timeZone },
    );

    expect(summary.clients[0]).toMatchObject({
      monthlyHourCap: 3,
      trackedHours: 6.5,
      overCapByHours: 3.5,
    });
  });

  it("omits over-cap fields when the Client has no Monthly Hour Cap or is under cap", () => {
    const uncapped = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "e1",
            clientId: bandao.id,
            startedAt: "2026-10-05T08:00:00.000Z",
            endedAt: "2026-10-05T18:00:00.000Z",
            amount: 600,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "Dev",
          },
        ],
        clients: [bandao],
        invoices: [],
        invoiceSenderConfigured: true,
      },
      { timeZone },
    );
    expect(uncapped.clients[0]).toMatchObject({
      monthlyHourCap: null,
      trackedHours: null,
      overCapByHours: null,
    });

    const under = summarizeMonthReadiness(
      {
        entries: [
          {
            id: "e1",
            clientId: bandao.id,
            startedAt: "2026-10-05T08:00:00.000Z",
            endedAt: "2026-10-05T12:00:00.000Z",
            amount: 240,
            billable: true,
            billableComplete: true,
            invoiced: false,
            description: "Dev",
          },
        ],
        clients: [{ ...bandao, monthlyHourCap: 10 }],
        invoices: [],
        invoiceSenderConfigured: true,
      },
      { timeZone },
    );
    expect(under.clients[0]).toMatchObject({
      monthlyHourCap: 10,
      trackedHours: 4,
      overCapByHours: null,
    });
  });
});

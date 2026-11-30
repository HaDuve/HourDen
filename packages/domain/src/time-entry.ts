export type TimeEntry = {
  id: string;
  projectId: string | null;
  startedAt: string;
  endedAt: string | null;
  description: string | null;
  tags: string[];
  billable: boolean;
  amount: number | null;
  billableComplete: boolean;
  isRunning: boolean;
  durationMinutes: number;
  invoiced: boolean;
  /** True when linked to a Sent invoice — fields are read-only. */
  locked: boolean;
  /**
   * Earliest start before any Move to next period. Null when the entry was
   * never moved (or after Move back). Used for the "moved from" note.
   */
  originalStartedAt: string | null;
};

export type StartTimerInput = {
  projectId?: string | null;
  description?: string | null;
  startedAt?: string;
};

export type StopTimerInput = {
  description?: string | null;
  endedAt?: string;
};

export type CreateManualEntryInput = {
  startedAt: string;
  endedAt: string;
  projectId?: string | null;
  description?: string | null;
  tags?: string[];
  billable?: boolean;
};

export type UpdateTimeEntryInput = {
  projectId?: string | null;
  startedAt?: string;
  endedAt?: string | null;
  description?: string | null;
  tags?: string[];
  billable?: boolean;
};

export type DescriptionSuggestion = {
  description: string;
  projectId: string | null;
};

import { DEFAULT_WORKSPACE_ID } from "@hourden/domain";
import type { Pool } from "pg";
import {
  AUTH_MIGRATION_SQL,
  seedAuthMigration,
} from "./migrations/012-auth.js";

export type Migration = {
  id: string;
  sql?: string;
  apply?: (pool: Pool) => Promise<void>;
  preCheck?: (pool: Pool) => Promise<void>;
};

export const MIGRATIONS: Migration[] = [
  {
    id: "001_workspaces",
    sql: `
      CREATE TABLE IF NOT EXISTS workspaces (
        id uuid PRIMARY KEY,
        name text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      INSERT INTO workspaces (id, name)
      VALUES ('${DEFAULT_WORKSPACE_ID}', 'Default Workspace')
      ON CONFLICT (id) DO NOTHING;
    `,
  },
  {
    id: "002_clients",
    sql: `
      CREATE TABLE IF NOT EXISTS clients (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id uuid NOT NULL REFERENCES workspaces(id),
        name text NOT NULL,
        default_rate numeric(10, 2) NOT NULL,
        legal_name text,
        address_line1 text,
        address_line2 text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS clients_workspace_id_idx ON clients (workspace_id);
    `,
  },
  {
    id: "003_projects",
    sql: `
      CREATE TABLE IF NOT EXISTS projects (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id uuid NOT NULL REFERENCES workspaces(id),
        client_id uuid NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
        name text NOT NULL,
        color text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS projects_workspace_id_idx ON projects (workspace_id);
      CREATE INDEX IF NOT EXISTS projects_client_id_idx ON projects (client_id);
    `,
  },
  {
    id: "004_time_entries",
    sql: `
      CREATE TABLE IF NOT EXISTS time_entries (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id uuid NOT NULL REFERENCES workspaces(id),
        project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
        started_at timestamptz NOT NULL,
        ended_at timestamptz,
        description text,
        tags text[] NOT NULL DEFAULT '{}',
        billable boolean NOT NULL DEFAULT true,
        amount numeric(10, 2),
        invoice_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS time_entries_workspace_id_idx ON time_entries (workspace_id);
      CREATE INDEX IF NOT EXISTS time_entries_started_at_idx ON time_entries (workspace_id, started_at);
      CREATE UNIQUE INDEX IF NOT EXISTS time_entries_one_running_per_workspace_idx
        ON time_entries (workspace_id)
        WHERE ended_at IS NULL;
    `,
  },
  {
    id: "005_clockify_import_fingerprint",
    sql: `
      ALTER TABLE time_entries
        ADD COLUMN IF NOT EXISTS import_fingerprint text;

      CREATE UNIQUE INDEX IF NOT EXISTS time_entries_import_fingerprint_idx
        ON time_entries (workspace_id, import_fingerprint)
        WHERE import_fingerprint IS NOT NULL;
    `,
  },
  {
    id: "006_invoices",
    sql: `
      CREATE TABLE IF NOT EXISTS invoices (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        workspace_id uuid NOT NULL REFERENCES workspaces(id),
        client_id uuid NOT NULL REFERENCES clients(id),
        invoice_number text NOT NULL,
        period_start date NOT NULL,
        period_end date NOT NULL,
        invoice_date date NOT NULL,
        due_date date NOT NULL,
        total_amount numeric(10, 2) NOT NULL,
        total_duration_minutes integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (client_id, period_start, period_end)
      );

      CREATE INDEX IF NOT EXISTS invoices_workspace_id_idx ON invoices (workspace_id);
      CREATE INDEX IF NOT EXISTS invoices_client_id_idx ON invoices (client_id);

      ALTER TABLE time_entries
        DROP CONSTRAINT IF EXISTS time_entries_invoice_id_fkey;

      ALTER TABLE time_entries
        ADD CONSTRAINT time_entries_invoice_id_fkey
        FOREIGN KEY (invoice_id) REFERENCES invoices(id);
    `,
  },
  {
    id: "007_invoice_number_unique",
    sql: `
      CREATE UNIQUE INDEX IF NOT EXISTS invoices_client_invoice_number_unique_idx
        ON invoices (client_id, invoice_number);
    `,
  },
  {
    id: "008_invoice_snapshot",
    sql: `
      ALTER TABLE invoices
        ADD COLUMN IF NOT EXISTS snapshot jsonb,
        ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'issued';
    `,
  },
  {
    id: "009_client_invoice_numbering",
    sql: `
      CREATE TABLE IF NOT EXISTS client_invoice_numbering (
        client_id uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        invoice_year integer NOT NULL,
        strategy text NOT NULL CHECK (strategy IN ('sequential', 'from_last')),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (client_id, invoice_year)
      );
    `,
  },
  {
    id: "010_workspace_invoice_numbering",
    preCheck: async (pool) => {
      const result = await pool.query<{ invoice_number: string }>(
        `
          SELECT invoice_number
          FROM invoices
          GROUP BY workspace_id, invoice_number
          HAVING count(*) > 1
          LIMIT 1
        `,
      );

      if (result.rows.length > 0) {
        throw new Error(
          `Migration 010 aborted: duplicate invoice_number "${result.rows[0]!.invoice_number}" exists within a Workspace. Resolve cross-Client duplicates before migrating.`,
        );
      }
    },
    sql: `
      ALTER TABLE clients
        ADD COLUMN IF NOT EXISTS invoice_prefix text;

      DROP INDEX IF EXISTS invoices_client_invoice_number_unique_idx;

      CREATE UNIQUE INDEX IF NOT EXISTS invoices_workspace_invoice_number_unique_idx
        ON invoices (workspace_id, invoice_number);
    `,
  },
  {
    id: "011_workspace_invoice_numbering_strategy",
    sql: `
      CREATE TABLE IF NOT EXISTS workspace_invoice_numbering (
        workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        invoice_year integer NOT NULL,
        strategy text NOT NULL CHECK (strategy IN ('sequential', 'from_last')),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (workspace_id, invoice_year)
      );
    `,
  },
  {
    id: "012_auth",
    sql: AUTH_MIGRATION_SQL,
    apply: seedAuthMigration,
  },
  {
    id: "013_user_locale",
    sql: `
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS locale text
        CHECK (locale IS NULL OR locale IN ('en', 'de'));
    `,
  },
  {
    id: "014_onboarding",
    sql: `
      ALTER TABLE workspaces
        ADD COLUMN IF NOT EXISTS onboarding_completed_at timestamptz;

      UPDATE workspaces
      SET onboarding_completed_at = COALESCE(onboarding_completed_at, now())
      WHERE onboarding_completed_at IS NULL;
    `,
  },
  {
    id: "015_client_invoice_number_seq_before_year",
    sql: `
      ALTER TABLE clients
        ADD COLUMN IF NOT EXISTS invoice_number_seq_before_year boolean NOT NULL DEFAULT false;
    `,
  },
  {
    id: "016_sent_gate_invoices",
    sql: `
      -- Legacy immutable-at-Issue rows become Sent (freeze already happened at Issue).
      UPDATE invoices
      SET status = 'sent'
      WHERE status = 'issued';

      ALTER TABLE invoices
        DROP CONSTRAINT IF EXISTS invoices_client_id_period_start_period_end_key;

      CREATE UNIQUE INDEX IF NOT EXISTS invoices_client_active_period_unique_idx
        ON invoices (client_id, period_start, period_end)
        WHERE status <> 'voided';

      ALTER TABLE clients
        ADD COLUMN IF NOT EXISTS recipient_email text,
        ADD COLUMN IF NOT EXISTS email_greeting_name text,
        ADD COLUMN IF NOT EXISTS invoice_email_subject text,
        ADD COLUMN IF NOT EXISTS invoice_email_body text;

      ALTER TABLE workspaces
        ADD COLUMN IF NOT EXISTS invoice_email_subject text,
        ADD COLUMN IF NOT EXISTS invoice_email_body text;
    `,
  },
  {
    id: "017_client_billing_cycle",
    sql: `
      ALTER TABLE clients
        ADD COLUMN IF NOT EXISTS billing_cycle_start date,
        ADD COLUMN IF NOT EXISTS billing_cycle_end date;
    `,
  },
  {
    id: "018_time_entry_original_started_at",
    sql: `
      ALTER TABLE time_entries
        ADD COLUMN IF NOT EXISTS original_started_at timestamptz;
    `,
  },
  {
    id: "019_client_monthly_hour_cap",
    sql: `
      ALTER TABLE clients
        ADD COLUMN IF NOT EXISTS monthly_hour_cap numeric
          CHECK (monthly_hour_cap IS NULL OR monthly_hour_cap > 0);
    `,
  },
] as const;

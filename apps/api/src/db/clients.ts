import type {
  BillingPeriod,
  Client,
  CreateClientInput,
  UpdateClientInput,
} from "@hourden/domain";
import type { Pool, PoolClient } from "pg";

type ClientRow = {
  id: string;
  name: string;
  default_rate: string;
  legal_name: string | null;
  address_line1: string | null;
  address_line2: string | null;
  invoice_prefix: string | null;
  invoice_number_seq_before_year: boolean;
  recipient_email: string | null;
  email_greeting_name: string | null;
  invoice_email_subject: string | null;
  invoice_email_body: string | null;
  billing_cycle_start: string | null;
  billing_cycle_end: string | null;
  monthly_hour_cap: string | null;
};

const CLIENT_COLUMNS = `
  id, name, default_rate, legal_name, address_line1, address_line2,
  invoice_prefix, invoice_number_seq_before_year,
  recipient_email, email_greeting_name, invoice_email_subject, invoice_email_body,
  billing_cycle_start::text, billing_cycle_end::text,
  monthly_hour_cap
`;

function rowToClient(row: ClientRow): Client {
  const billingCycle =
    row.billing_cycle_start && row.billing_cycle_end
      ? { from: row.billing_cycle_start, to: row.billing_cycle_end }
      : null;
  return {
    id: row.id,
    name: row.name,
    defaultRate: Number(row.default_rate),
    legalName: row.legal_name,
    addressLine1: row.address_line1,
    addressLine2: row.address_line2,
    invoicePrefix: row.invoice_prefix,
    invoiceNumberSeqBeforeYear: row.invoice_number_seq_before_year,
    recipientEmail: row.recipient_email,
    emailGreetingName: row.email_greeting_name,
    invoiceEmailSubject: row.invoice_email_subject,
    invoiceEmailBody: row.invoice_email_body,
    billingCycle,
    monthlyHourCap:
      row.monthly_hour_cap === null ? null : Number(row.monthly_hour_cap),
  };
}

export async function createClient(
  pool: Pool,
  workspaceId: string,
  input: CreateClientInput,
): Promise<Client> {
  const result = await pool.query<ClientRow>(
    `
      INSERT INTO clients (
        workspace_id,
        name,
        default_rate,
        legal_name,
        address_line1,
        address_line2,
        monthly_hour_cap
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING ${CLIENT_COLUMNS}
    `,
    [
      workspaceId,
      input.name,
      input.defaultRate,
      input.legalName ?? null,
      input.addressLine1 ?? null,
      input.addressLine2 ?? null,
      input.monthlyHourCap ?? null,
    ],
  );

  return rowToClient(result.rows[0]!);
}

export async function getClientById(
  pool: Pool,
  workspaceId: string,
  clientId: string,
): Promise<Client | null> {
  const result = await pool.query<ClientRow>(
    `
      SELECT ${CLIENT_COLUMNS}
      FROM clients
      WHERE id = $1 AND workspace_id = $2
    `,
    [clientId, workspaceId],
  );

  return result.rows[0] ? rowToClient(result.rows[0]) : null;
}

export async function listClients(
  pool: Pool,
  workspaceId: string,
): Promise<Client[]> {
  const result = await pool.query<ClientRow>(
    `
      SELECT ${CLIENT_COLUMNS}
      FROM clients
      WHERE workspace_id = $1
      ORDER BY name ASC
    `,
    [workspaceId],
  );

  return result.rows.map(rowToClient);
}

export async function updateClient(
  pool: Pool,
  workspaceId: string,
  clientId: string,
  input: UpdateClientInput,
): Promise<Client | null> {
  const assignments: string[] = [];
  const values: unknown[] = [clientId, workspaceId];

  const addField = (column: string, value: unknown) => {
    values.push(value);
    assignments.push(`${column} = $${values.length}`);
  };

  if (input.name !== undefined) addField("name", input.name);
  if (input.defaultRate !== undefined) addField("default_rate", input.defaultRate);
  if (input.legalName !== undefined) addField("legal_name", input.legalName);
  if (input.addressLine1 !== undefined) addField("address_line1", input.addressLine1);
  if (input.addressLine2 !== undefined) addField("address_line2", input.addressLine2);
  if (input.recipientEmail !== undefined) {
    addField("recipient_email", input.recipientEmail);
  }
  if (input.emailGreetingName !== undefined) {
    addField("email_greeting_name", input.emailGreetingName);
  }
  if (input.invoiceEmailSubject !== undefined) {
    addField("invoice_email_subject", input.invoiceEmailSubject);
  }
  if (input.invoiceEmailBody !== undefined) {
    addField("invoice_email_body", input.invoiceEmailBody);
  }
  if (input.monthlyHourCap !== undefined) {
    addField("monthly_hour_cap", input.monthlyHourCap);
  }

  const billingCycleUpdate = input.billingCycle;

  if (assignments.length === 0 && billingCycleUpdate === undefined) {
    const existing = await pool.query<ClientRow>(
      `
        SELECT ${CLIENT_COLUMNS}
        FROM clients
        WHERE id = $1 AND workspace_id = $2
      `,
      [clientId, workspaceId],
    );
    return existing.rows[0] ? rowToClient(existing.rows[0]) : null;
  }

  if (assignments.length > 0) {
    assignments.push("updated_at = now()");

    const result = await pool.query<ClientRow>(
      `
        UPDATE clients
        SET ${assignments.join(", ")}
        WHERE id = $1 AND workspace_id = $2
        RETURNING ${CLIENT_COLUMNS}
      `,
      values,
    );

    if (!result.rows[0]) {
      return null;
    }

    if (billingCycleUpdate === undefined) {
      return rowToClient(result.rows[0]);
    }
  }

  if (billingCycleUpdate !== undefined) {
    await setClientBillingCycle(pool, workspaceId, clientId, billingCycleUpdate);
  }

  return getClientById(pool, workspaceId, clientId);
}

export async function setClientBillingCycle(
  client: Pool | PoolClient,
  workspaceId: string,
  clientId: string,
  period: BillingPeriod,
): Promise<void> {
  await client.query(
    `
      UPDATE clients
      SET billing_cycle_start = $1::date,
          billing_cycle_end = $2::date,
          updated_at = now()
      WHERE id = $3 AND workspace_id = $4
    `,
    [period.from, period.to, clientId, workspaceId],
  );
}

export async function deleteClient(
  pool: Pool,
  workspaceId: string,
  clientId: string,
): Promise<"deleted" | "not_found" | "has_projects"> {
  const existing = await pool.query(
    "SELECT id FROM clients WHERE id = $1 AND workspace_id = $2",
    [clientId, workspaceId],
  );
  if (!existing.rows[0]) {
    return "not_found";
  }

  const projects = await pool.query(
    "SELECT 1 FROM projects WHERE client_id = $1 LIMIT 1",
    [clientId],
  );
  if (projects.rows.length > 0) {
    return "has_projects";
  }

  await pool.query(
    "DELETE FROM clients WHERE id = $1 AND workspace_id = $2",
    [clientId, workspaceId],
  );
  return "deleted";
}

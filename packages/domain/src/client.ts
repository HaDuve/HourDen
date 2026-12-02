import type { BillingCycle, BillingPeriod } from "./billing-cycle.js";

export type Client = {
  id: string;
  name: string;
  defaultRate: number;
  legalName: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  invoicePrefix: string | null;
  invoiceNumberSeqBeforeYear: boolean;
  recipientEmail: string | null;
  emailGreetingName: string | null;
  invoiceEmailSubject: string | null;
  invoiceEmailBody: string | null;
  /** Last-used Billing Period on Invoices; null = calendar-month default. */
  billingCycle: BillingCycle;
  /** Optional hours-per-Billing-Period cap; null = no cap. */
  monthlyHourCap: number | null;
};

export type CreateClientInput = {
  name: string;
  defaultRate: number;
  legalName?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  monthlyHourCap?: number | null;
};

export type UpdateClientInput = {
  name?: string;
  defaultRate?: number;
  legalName?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  recipientEmail?: string | null;
  emailGreetingName?: string | null;
  invoiceEmailSubject?: string | null;
  invoiceEmailBody?: string | null;
  monthlyHourCap?: number | null;
  /** Persist the Invoices Billing Period as this Client's Billing Cycle. */
  billingCycle?: BillingPeriod;
};

const BILLING_PERIOD_CONFLICT_ERROR =
  "Invoice already exists for this Client and Billing Period";

export function billingPeriodConflictPreviewResponse(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify({ error: BILLING_PERIOD_CONFLICT_ERROR }), {
      status: 409,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

/** First preview succeeds; later previews return period conflict (post-issue re-preview). */
export function createPreviewThenBillingPeriodConflictHandler(
  firstPreviewResponse: () => Response | Promise<Response>,
): (url: string, init?: RequestInit) => Promise<Response> | undefined {
  let previewCallCount = 0;
  return (url, init) => {
    if (url === "/api/invoices/preview" && init?.method === "POST") {
      previewCallCount += 1;
      if (previewCallCount === 1) {
        return Promise.resolve(firstPreviewResponse());
      }
      return billingPeriodConflictPreviewResponse();
    }
    return undefined;
  };
}

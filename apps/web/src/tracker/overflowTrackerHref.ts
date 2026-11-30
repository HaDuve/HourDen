/** Deep-link into Tracker with a Select overflow suggestion. */
export function overflowTrackerHref(input: {
  clientId: string;
  from: string;
  to: string;
  overCapByHours: number;
}): string {
  const params = new URLSearchParams({
    overflowClientId: input.clientId,
    overflowFrom: input.from,
    overflowTo: input.to,
    overCapByHours: String(input.overCapByHours),
  });
  return `/tracker?${params.toString()}`;
}

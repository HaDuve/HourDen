/** Deep-link into Tracker organize mode (select, Split, Move to next period). */
export function organizeTrackerHref(): string {
  return "/tracker?organize=1";
}

export function isTrackerOrganizeMode(searchParams: URLSearchParams): boolean {
  return searchParams.get("organize") === "1";
}

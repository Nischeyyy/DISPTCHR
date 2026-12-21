export function formatShiftTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

// Give the two occurrences of a repeated wall time distinct labels, even
// for a short shift entirely inside one occurrence of the repeated hour.
function shiftClock(date: Date, showZone: boolean) {
  const changesNearTime = [-1, 1].some(hours =>
    new Date(date.getTime() + hours * 3600000).getTimezoneOffset() !== date.getTimezoneOffset());
  return date.toLocaleTimeString("en-US", {
    hour: "numeric", minute: "2-digit", hour12: true,
    timeZoneName: showZone || changesNearTime ? "short" : undefined,
  });
}

export function formatShiftRange(start: string, end: string, includeStartDate = false): string {
  const from = new Date(start);
  const to = new Date(end);
  const overnight = from.toDateString() !== to.toDateString();
  const changed = from.getTimezoneOffset() !== to.getTimezoneOffset();
  const first = includeStartDate && overnight ? formatDate(start) + " " : "";
  const last = overnight ? formatDate(end) + " " : "";
  return first + shiftClock(from, changed) + " – " + last + shiftClock(to, changed);
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

export function formatDateTime(iso: string): string {
  return `${formatDate(iso)} · ${formatShiftTime(iso)}`;
}

export function isShiftRate(rate: unknown): rate is number {
  return typeof rate === "number" && rate >= 0 && rate <= 1000;
}

export function hourlyRate(rate: unknown): string {
  return isShiftRate(rate) ? formatCurrency(rate) + "/hr" : "Rate unavailable";
}

export function formatCurrency(n: number): string {
  return `$${n.toFixed(2)}`;
}

export function hoursBetween(startIso: string, endIso: string): number {
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  return Math.round(((e - s) / 3600000) * 10) / 10;
}

export function relativeTime(iso: string): string {
  const now = Date.now();
  const then = new Date(iso).getTime();
  const diffMin = Math.floor((now - then) / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const h = Math.floor(diffMin / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

export function startsIn(iso: string): string {
  const now = Date.now();
  const then = new Date(iso).getTime();
  const diffMin = Math.floor((then - now) / 60000);
  if (diffMin < 1) return 'now';
  if (diffMin < 60) return `Starts in ${diffMin}m`;
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  if (h < 24) return `Starts in ${h}h ${m > 0 ? `${m}m` : ''}`.trim();
  const d = Math.floor(h / 24);
  return `Starts in ${d}d`;
}

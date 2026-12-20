import { api } from "./client";

export type ActiveClock = {
  id: string;
  shift_id: string;
  revision: number;
  clock_in: string;
  breaks: { start: string; end: string | null }[];
  geofence_ok: boolean;
  geofence_distance_m: number;
};

// Only these identifiers survive a failed request. Never queue a selfie or GPS fix for replay.
export type ClockChange =
  | { action: "in"; shift_id: string }
  | { action: "out" | "start" | "end"; timeclock_id: string; expected_revision: number };

export function clockTarget(entry: ActiveClock) {
  return { timeclock_id: entry.id, expected_revision: entry.revision ?? 0 };
}

export function onBreak(entry: ActiveClock | null) {
  const latest = entry?.breaks?.[entry.breaks.length - 1];
  return !!latest && !latest.end;
}

type ClockStatus = {
  active: ActiveClock | null;
  completed?: { id: string; clock_out: string } | null;
};

export async function checkClockChange(change: ClockChange) {
  const query = change.action === "out" ? "?timeclock_id=" + encodeURIComponent(change.timeclock_id) : "";
  const { active, completed } = await api<ClockStatus>("/timeclock/status" + query, { timeoutMs: 5000 });
  if (active !== null && (!active?.id || !active.clock_in)) throw new Error("Clock status unavailable");
  let confirmed: boolean;
  if (change.action === "in") {
    confirmed = active?.shift_id === change.shift_id;
  } else if (change.action === "out") {
    confirmed = active?.id !== change.timeclock_id && completed?.id === change.timeclock_id && !!completed.clock_out;
  } else {
    confirmed = active?.id === change.timeclock_id && active.revision === change.expected_revision + 1 &&
      onBreak(active) === (change.action === "start");
  }
  return { active, confirmed };
}

// Expo Camera returns a data URL on web and bare Base64 on native.
export function clockPhoto(value: string | null | undefined) {
  const body = value?.replace(/^data:image\/(?:jpeg|jpg|png|webp|heic|heif);base64,/i, "");
  if (!body || body.length < 100 || body.startsWith("data:")) throw new Error("Couldn’t read the selfie. Try taking it again.");
  if (body.length > 500_000) throw new Error("The selfie is too large. Retake it at a lower resolution.");
  return body;
}

export type RecordedTimes = {
  clock_in: string;
  clock_out?: string | null;
  hours_worked?: number | null;
  breaks?: ActiveClock["breaks"] | null;
};

export type TimeRecord = RecordedTimes & {
  id: string;
  project?: { name: string } | null;
  site?: { name: string } | null;
  manually_adjusted?: boolean;
  master_approved_at?: string;
};

export type TimeAdjustment = {
  id: string;
  changed_at: string;
  before: RecordedTimes;
  after: RecordedTimes;
};

export function timeHistory(entryId?: string, before?: string) {
  const filter = entryId ? "&entry_id=" + encodeURIComponent(entryId)
    : before ? "&before=" + encodeURIComponent(before) : "";
  return api<{ entries: TimeRecord[]; next_cursor: string | null }>(
    "/timeclock/history?limit=15" + filter, { timeoutMs: 10000 });
}

export function timeAdjustments(entryId: string, before?: string) {
  return api<{ changes: TimeAdjustment[]; next_cursor: string | null }>(
    "/timeclock/history/" + encodeURIComponent(entryId) + "/adjustments" +
      (before ? "?before=" + encodeURIComponent(before) : ""), { timeoutMs: 10000 });
}

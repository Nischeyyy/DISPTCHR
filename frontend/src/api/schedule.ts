import { api } from "./client";

export type ScheduleShift = {
  id: string;
  start: string;
  end: string;
  status?: string;
  role?: string;
  instructions_acknowledged?: boolean;
  pay_rate?: number | null;
  project_id?: string | null;
  project?: { name?: string } | null;
  site?: { name?: string } | null;
};

type MarketplaceShift = ScheduleShift & {
  urgent?: boolean;
  spots_available: number;
  claimed_count: number;
  already_claimed: boolean;
  on_waitlist: boolean;
  waitlist_position?: number;
  assigned_shift_id?: string | null;
  assignment?: ScheduleShift & { instructions_revision: number };
  can_cancel: boolean;
};

type ShiftPage<T extends ScheduleShift = ScheduleShift> = {
  shifts: T[];
  next_cursor: string | null;
  range_start?: string;
  range_end?: string;
};

async function readPage<T extends ScheduleShift = ScheduleShift>(path: string, after?: string) {
  const result = await api<ShiftPage<T>>(path + (after ? "&after=" + encodeURIComponent(after) : ""));
  if (!Array.isArray(result?.shifts) || !result.shifts.every(row => row?.id && row.start && row.end) ||
      (result.next_cursor !== null && (typeof result.next_cursor !== "string" || !result.next_cursor ||
        result.next_cursor === after || result.next_cursor !== result.shifts.at(-1)?.id))) {
    throw new Error("The shift list is incomplete. Please refresh.");
  }
  return result;
}

// A calendar, clock picker or dashboard needs the whole requested date range.
// Pin the server's original boundaries even when the range was relative to now.
export async function readSchedule(query: string, { overlap = false } = {}) {
  const shifts: ShiftPage["shifts"] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  const prefix = overlap ? "/schedule?overlap=true&" : "/schedule?";
  let path = prefix + query;
  do {
    const page = await readPage(path, after);
    for (const row of page.shifts) {
      if (seen.has(row.id)) throw new Error("Your schedule changed. Please refresh.");
      shifts.push(row);
      seen.add(row.id);
    }
    if (!page.next_cursor) return { shifts };
    if (!page.range_start || !page.range_end) throw new Error("Schedule dates are missing. Please refresh.");
    path = prefix + "start=" + encodeURIComponent(page.range_start) + "&end=" + encodeURIComponent(page.range_end);
    after = page.next_cursor;
  } while (after);
  return { shifts };
}

export function readMarketplace(after?: string, cutoff?: string) {
  const path = "/open-shifts?limit=20" + (cutoff ? "&to_date=" + encodeURIComponent(cutoff) : "");
  return readPage<MarketplaceShift>(path, after);
}

export type PostingAction =
  | { action: "claim" | "join_waitlist" | "leave_waitlist" }
  | { action: "cancel_claim"; assignment_id: string; expected_revision: number };

export async function changePosting(id: string, body: PostingAction) {
  const endpoint = body.action === "claim" || body.action === "join_waitlist" ? "claim" : "cancel-claim";
  const expected = body.action === "claim" ? "claimed" : body.action === "join_waitlist" ? "waitlisted" : "cancelled";
  const result = await api<{ status: string }>("/open-shifts/" + encodeURIComponent(id) + "/" + endpoint,
    { method: "POST", body });
  if (result?.status !== expected) throw new Error("Check the latest shift before trying again.");
}

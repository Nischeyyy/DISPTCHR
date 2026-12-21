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

type ShiftPage = {
  shifts: ScheduleShift[];
  next_cursor: string | null;
  range_start?: string;
  range_end?: string;
};

async function readPage(path: string, after?: string) {
  const result = await api<ShiftPage>(path + (after ? "&after=" + encodeURIComponent(after) : ""));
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
  return readPage(path, after);
}

import { uuid } from "expo";
import { api } from "./client";

export type AlertStatus = {
  status: "active" | "acknowledged" | "resolved";
  dispatch?: "queued" | "portal_only" | "unassigned";
  created_at: string;
  location_available?: boolean;
};

type Coordinates = { latitude: number; longitude: number };
type Recorded = AlertStatus & { id: string };

function checkedStatus<T extends AlertStatus>(result: T): T {
  if (!["active", "acknowledged", "resolved"].includes(result?.status) ||
      !Number.isFinite(Date.parse(result.created_at))) throw new Error("Unable to confirm SOS status.");
  return result;
}

export async function readSosStatus(id: string): Promise<AlertStatus> {
  const result = await api<AlertStatus>(`/sos/${encodeURIComponent(id)}/status`, { timeoutMs: 8000 });
  return checkedStatus(result);
}

// Keep a single snapshot only for this confirmation. A retry after an uncertain
// response must use the original coordinates, message and request ID.
export function createSosAttempt(message: string, locate: () => Promise<Coordinates | null>) {
  let snapshot: Promise<{ request_id: string; message?: string; latitude: number | null; longitude: number | null }> | undefined;
  let sending: Promise<Recorded> | undefined;

  async function prepare() {
    const request_id = uuid.v4();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const location = await Promise.race([
        locate().catch(() => null),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 4000); }),
      ]);
      return { request_id, message: message.trim() || undefined,
        latitude: location?.latitude ?? null, longitude: location?.longitude ?? null };
    } finally {
      clearTimeout(timer);
    }
  }

  async function send() {
    snapshot ??= prepare();
    const created = await api<Recorded>("/sos", { timeoutMs: 15000, method: "POST", body: await snapshot });
    if (!created?.id) throw new Error("Unable to confirm SOS.");
    return checkedStatus(created);
  }

  return () => {
    sending ??= send().finally(() => { sending = undefined; });
    return sending;
  };
}

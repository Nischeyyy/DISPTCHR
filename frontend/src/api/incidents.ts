import { uuid } from "expo";
import { api } from "./client";

type Report = {
  type: string;
  description: string;
  severity: string;
  witness_name?: string;
  witness_contact?: string;
  photos: string[];
};

export function photoPayload(value: string) {
  return value.replace(/^data:image\/[\w.+-]+;base64,/i, "");
}

// Keep the certified snapshot in memory only. A lost response can be retried
// with the same identity, while a changed report needs fresh certification.
export function createIncidentAttempt(report: Report) {
  const body = Object.freeze({
    ...report,
    photos: Object.freeze(report.photos.map(photoPayload)),
    request_id: uuid.v4(),
    attested: true,
  });
  let pending: Promise<string> | undefined;
  return () => {
    pending ??= api<{ id: string }>("/incidents", { method: "POST", body, timeoutMs: 60000 })
      .then((receipt) => {
        if (!receipt?.id || typeof receipt.id !== "string") throw new Error("Missing incident receipt.");
        return receipt.id;
      })
      .catch((error) => {
        pending = undefined;
        throw error;
      });
    return pending;
  };
}

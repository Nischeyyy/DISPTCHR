import { api } from "./client";

export type SwapView = "mine" | "offers" | "market";
export type Swap = {
  id: string;
  start: string;
  end: string;
  site_name?: string;
  project_name?: string;
  role?: string;
  pay_rate?: number;
  reason?: string;
  requester_name?: string;
  volunteer_name?: string;
  status: string;
  manager_note?: string;
  shared_note?: string;
  offer_id?: string;
};
export type SwapPage = { swaps: Swap[]; total: number; page: number; size: number };

export function initialSwapView(view?: string): SwapView {
  return view === "offers" || view === "market" ? view : "mine";
}

export async function readSwaps(view: SwapView | "accepted" | "all", page: number) {
  const size = 20;
  const path = view === "accepted" || view === "all"
    ? "/admin/shift-swaps?" + (view === "accepted" ? "status=accepted&" : "")
    : "/shift-swaps?view=" + view + "&";
  const result = await api<SwapPage>(path + "page=" + page + "&size=" + size);
  if (result?.page !== page || result.size !== size || !Number.isSafeInteger(result.total) || result.total < 0 ||
      !Array.isArray(result.swaps) || !result.swaps.every(row => row?.id && row.start && row.end && row.status)) {
    throw new Error("Unable to verify the swap list. Refresh to try again.");
  }
  return result;
}

export type SwapAction = "cancel" | "volunteer" | "withdraw";

export async function changeSwap(swap: Swap, action: SwapAction) {
  const receipt = await api("/shift-swaps/" + encodeURIComponent(swap.id) + "/" + action, {
    method: "POST",
    body: action === "withdraw" ? { offer_id: swap.offer_id ?? null } : undefined,
  });
  const key = { cancel: "cancelled", volunteer: "volunteered", withdraw: "withdrawn" }[action];
  if (receipt?.[key] !== true) throw new Error("Could not confirm this change. Check your swaps before trying again.");
}

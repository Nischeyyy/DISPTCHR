import { api } from "./client";

export type PayPeriod = {
  id: string;
  period_start: string;
  period_end: string;
  pay_date?: string;
  status: "submitted" | "under_review" | "approved" | "released" | "paid";
  hours_regular: number;
  hours_overtime?: number;
  overtime_multiplier?: number;
  gross: number;
  net: number;
};

export type PayStub = PayPeriod & {
  employee_number?: string;
  company_name?: string;
  hourly_rate?: number;
  regular_pay?: number;
  overtime_pay?: number;
  deductions?: { label: string; amount: number }[];
  tax_withheld?: number;
  tax_rate?: number;
  pay_stub_url?: string;
  line_items?: { date: string; hours: number }[];
};

type History = { periods: PayPeriod[]; next_cursor: string | null };

export function validPeriodId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
}

function validPeriod(row: PayPeriod) {
  return validPeriodId(row?.id) && row.period_start && row.period_end &&
    ["submitted", "under_review", "approved", "released", "paid"].includes(row.status) &&
    [row.gross, row.net, row.hours_regular, row.hours_overtime ?? 0].every(Number.isFinite);
}

export async function readPayHistory(before?: string) {
  const result = await api<History>("/payroll?limit=20" + (before ? "&before=" + encodeURIComponent(before) : ""));
  if (!Array.isArray(result?.periods) || !result.periods.every(validPeriod) ||
      (result.next_cursor != null && (!validPeriodId(result.next_cursor) || result.next_cursor === before ||
      result.next_cursor !== result.periods.at(-1)?.id))) {
    throw new Error("Pay history could not be verified. Refresh to try again.");
  }
  return result;
}

export async function readPayStub(id: string) {
  if (!validPeriodId(id)) throw new Error("Choose a pay period from your history.");
  const row = await api<PayStub>("/payroll/" + encodeURIComponent(id) + "/stub");
  if (!validPeriod(row) || row.id !== id ||
      (row.pay_stub_url && (!["released", "paid"].includes(row.status) ||
        !/^\/(api\/files|uploads)\/paystubs\/[\w.-]+\.pdf$/.test(row.pay_stub_url)))) {
    throw new Error("Pay details could not be verified. Refresh to try again.");
  }
  return row;
}

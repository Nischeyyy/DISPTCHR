// Payroll dates are calendar dates, not timestamps in the phone's time zone.
export function payDate(value?: string, long = false) {
  if (!value) return "Unavailable";
  const day = new Date(value.slice(0, 10) + "T12:00:00Z");
  if (!Number.isFinite(day.getTime())) return "Unavailable";
  return day.toLocaleDateString("en-US", long
    ? { timeZone: "UTC", weekday: "long", month: "long", day: "numeric", year: "numeric" }
    : { timeZone: "UTC" });
}

type PayPeriod = {
  gross: number; net: number; tax_rate?: number; tax_withheld?: number;
  deductions?: { label: string; amount: number }[];
};

export function payDeductions(period: PayPeriod) {
  const rows = [...(period.deductions ?? [])];
  const withheld = period.tax_withheld;
  if (withheld != null && withheld > 0) rows.unshift({ label: "Withholding", amount: withheld });
  const balance = Math.round((period.gross - period.net - rows.reduce((sum, row) => sum + row.amount, 0)) * 100);
  if (balance > 0) {
    rows.push({ label: withheld == null && period.tax_rate ? "Withholding" : "Other deductions", amount: balance / 100 });
  }
  return rows;
}

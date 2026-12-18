const moves = {
  submitted: ['under_review', 'approved', 'cancelled'],
  under_review: ['approved', 'cancelled'],
  approved: ['under_review', 'released', 'cancelled'],
  released: ['paid'],
  paid: [],
  cancelled: [],
};

export const statusOptions = entry => entry ? [entry.status, ...(moves[entry.status] || [])] : ['submitted', 'under_review'];
export const canChange = entry => Boolean(moves[entry.status]?.length);
export const locked = entry => entry && !['submitted', 'under_review'].includes(entry.status);

export const totalHours = entry => (entry.hours_regular ?? entry.hours_worked ?? 0) + (entry.hours_overtime ?? 0);

export function importGrossCents(row) {
  const rate = Number(row.pay_rate);
  if (!/^\d+(?:\.\d{1,2})?$/.test(String(row.pay_rate)) || rate <= 0 || rate > 1000) return null;
  return Math.round(Math.round(row.total_hours * 100) * Math.round(rate * 100) / 100);
}

export function importSelection(preview, rows, accepted) {
  const selected = rows.filter(row => row.included);
  if (selected.length < 1 || selected.length > 500) throw new Error('Select between 1 and 500 guards.');
  if (preview.issues.length && !accepted) throw new Error('Review the excluded rows before saving.');
  if (selected.some(row => importGrossCents(row) == null)) {
    throw new Error('Each selected rate must be $0.01–$1,000 with at most two decimals.');
  }
  return {
    preview_id: preview.preview_id, acknowledge_exclusions: accepted,
    entries: selected.map(row => ({ lic_number: row.lic_number, pay_rate: Number(row.pay_rate) })),
  };
}

export function summarizePayroll(records, guards) {
  const totals = new Map();
  let gross = 0, net = 0, hours = 0;
  for (const row of records) {
    if (row.status === 'cancelled') continue;
    const cents = Math.round((row.gross ?? row.gross_pay ?? 0) * 100);
    gross += cents;
    net += Math.round((row.net ?? 0) * 100);
    hours += totalHours(row);
    const guard = guards[row.user_id];
    const name = guard?.full_name || row.user_name || row.guard_name_import || 'Unlinked guard';
    const group = totals.get(row.user_id) || { name, cents: 0, id: row.user_id };
    group.cents += cents;
    totals.set(row.user_id, group);
  }
  const byGuard = Array.from(totals.values()).sort((a,b) => b.cents - a.cents).slice(0, 10)
    .map(({ id, name, cents }) => ({ id, name, gross: cents / 100 }));
  return { byGuard, totalGross: gross / 100, totalNet: net / 100, totalHours: hours };
}

export function payrollBody(form, entry) {
  const common = {
    status: form.status, paid_via: form.paid_via || null, comments: form.comments || [],
    ...(entry ? { expected_revision: entry.revision ?? 0 } : {}),
  };
  if (locked(entry)) return common;
  const { tax_percent, ...details } = form;
  return {
    ...details, ...common, pay_date: form.pay_date || form.period_end,
    hours_regular: Number(form.hours_regular), hours_overtime: Number(form.hours_overtime),
    pay_rate: Number(form.pay_rate), tax_rate: Math.round(Number(tax_percent) * 100) / 10000,
    overtime_multiplier: Number(form.overtime_multiplier),
    deductions: form.deductions.map(d => ({ label: d.label, amount: Number(d.amount) })),
  };
}

export function preview(form) {
  // Integer hundredths match the server's per-line cent rounding.
  const units = v => Math.round(Number(v || 0) * 100);
  const regular = Math.round(units(form.hours_regular) * units(form.pay_rate) / 100);
  const overtime = Math.round(units(form.hours_overtime) * units(form.pay_rate) * units(form.overtime_multiplier) / 10000);
  const gross = regular + overtime;
  const tax = Math.round(gross * units(form.tax_percent) / 10000);
  const deductions = form.deductions.reduce((sum, d) => sum + units(d.amount), 0);
  return { gross: gross / 100, tax: tax / 100, totalDed: deductions / 100, net: (gross - tax - deductions) / 100 };
}

export function calculationBody(form) {
  for (const key of ['hourly_rate', 'overtime_threshold', 'overtime_multiplier', 'tax_percent']) {
    if (form[key] == null || String(form[key]).trim() === '' || !Number.isFinite(Number(form[key]))) {
      throw new Error('Enter the rate, overtime settings and withholding percentage.');
    }
  }
  return {
    period_start: form.period_start, period_end: form.period_end, pay_date: form.pay_date || form.period_end,
    hourly_rate: Number(form.hourly_rate), overtime_threshold: Number(form.overtime_threshold),
    overtime_multiplier: Number(form.overtime_multiplier), tax_rate: Math.round(Number(form.tax_percent) * 100) / 10000,
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  };
}

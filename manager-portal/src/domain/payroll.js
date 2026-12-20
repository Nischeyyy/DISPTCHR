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

// One pass over sorted intervals. The longest active period also catches
// nested periods, without comparing every pair of shifts in the table.
export function overlappingPeriods(records) {
  const flags = new Set();
  const latest = new Map();
  const active = records.filter(row => row.status !== 'cancelled' && row.period_start && row.period_end)
    .sort((a, b) => a.period_start.localeCompare(b.period_start));
  for (const row of active) {
    const previous = latest.get(row.user_id);
    if (previous && previous.period_end.slice(0, 10) >= row.period_start.slice(0, 10)) {
      flags.add(previous.id);
      flags.add(row.id);
    }
    if (!previous || previous.period_end < row.period_end) latest.set(row.user_id, row);
  }
  return flags;
}

function workDates(row) {
  const dates = row.shift_dates?.length ? row.shift_dates : (row.line_items || []).map(item => item.date);
  return dates.every(Boolean) ? dates.map(day => day.slice(0, 10)) : [];
}

export function conflictingWork(records, entry, form) {
  if (!entry || entry.status === form.status || !form.user_id || !form.period_start || !form.period_end) return [];
  if (form.status !== 'approved' && !(form.status === 'released' && !entry.overlap_checked)) return [];
  const days = new Set(workDates(entry));
  const matches = [];
  for (const other of records) {
    if (other.id === entry.id || other.user_id !== form.user_id ||
        !['approved', 'released', 'paid'].includes(other.status)) continue;
    const from = other.period_start?.slice(0, 10);
    const to = other.period_end?.slice(0, 10);
    if (!from || !to || to < form.period_start || from > form.period_end) continue;
    const first = from > form.period_start ? from : form.period_start;
    const last = to < form.period_end ? to : form.period_end;
    const previous = workDates(other);
    const candidates = previous.length ? previous : [...days];
    const shared = candidates.filter(day => first <= day && day <= last && (!days.size || days.has(day)));
    if (candidates.length && !shared.length) continue;
    matches.push({
      id: other.id, revision: other.revision ?? 0, period_start: from, period_end: to,
      status: other.status, hours: totalHours(other), gross: other.gross,
      source: other.imported ? 'Import' : other.line_items?.length ? 'Timeclock' : 'Manual',
      days: [...new Set(shared)].sort(), first, last,
    });
  }
  return matches;
}

export function overlapReview(matches, note) {
  if (!matches.length) return {};
  if (!note?.trim()) throw new Error('Explain why the overlapping periods cover different work.');
  return { overlap_review: {
    periods: matches.map(({id, revision}) => ({id, revision})), reason: note.trim(),
  } };
}

export function bulkNeedsReview(records, rows, status) {
  if (status !== 'approved' && status !== 'released') return false;
  const selected = new Set(rows.map(row => row.id));
  const byGuard = new Map();
  for (const record of records) {
    if (!byGuard.has(record.user_id)) byGuard.set(record.user_id, []);
    const projected = selected.has(record.id) ? { ...record, status } : record;
    byGuard.get(record.user_id).push(projected);
  }
  return rows.some(row => conflictingWork(byGuard.get(row.user_id), row, { ...row, status }).length > 0);
}

export function selectionRows(records, guardMap) {
  return records.map(row => ({
    Guard: guardMap[row.user_id]?.full_name || row.user_name || row.guard_name_import || 'Unlinked guard',
    Period: row.period_start.slice(0, 10) + ' – ' + row.period_end.slice(0, 10),
    Hours: Number(totalHours(row).toFixed(2)),
    'Reg Hours': row.hours_regular ?? row.hours_worked ?? 0,
    'OT Hours': row.hours_overtime ?? 0,
    Rate: row.pay_rate ?? row.hourly_rate ?? 0,
    Gross: row.gross ?? row.gross_pay ?? '', Net: row.net ?? '', Status: row.status,
  }));
}

export function payrollCsv(rows) {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  function cell(value) {
    let text = String(value ?? '');
    // Treat names and free text as literal cells even in formula-aware spreadsheets.
    if (typeof value === 'string' && /^(?:[\t\r\n]|[\s\u0000-\u001f]*[=+@\-＝＋＠－])/u.test(text)) text = "'" + text;
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  }
  return [headers.map(cell).join(','), ...rows.map(row => headers.map(key => cell(row[key])).join(','))].join('\r\n');
}

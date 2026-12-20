import { expect, it } from 'vitest';
import { importGrossCents, importSelection } from './payroll.js';

it('requires a review for skipped rows and sends only licence selections and rates', () => {
  const row = { included: true, lic_number: '01234567', pay_rate: '23.50', total_hours: 8.25, user_id: 'a' };
  const preview = { preview_id: 'preview', issues: [{ row: 3 }] };
  expect(importGrossCents(row)).toBe(19388);
  expect(() => importSelection(preview, [row], false)).toThrow(/excluded/);
  expect(importSelection(preview, [row, { ...row, included: false }], true)).toEqual({
    preview_id: 'preview', acknowledge_exclusions: true, entries: [{lic_number: '01234567', pay_rate: 23.5}],
  });
  for (const pay_rate of ['0', '', '-1', '10.005', '1000.01']) {
    expect(() => importSelection(preview, [{ ...row, pay_rate }], true)).toThrow(/rate/);
  }
});
import { calculationBody, canChange, payrollBody, preview, statusOptions, summarizePayroll } from './payroll.js';

it('groups by guard identity, includes overtime and excludes cancelled records', () => {
  const records = [
    { user_id: 'one', hours_regular: 8, hours_overtime: 2, gross: 220, net: 200 },
    { user_id: 'two', hours_regular: 5, gross: 100, net: 90 },
    { user_id: 'one', hours_regular: 1, gross: 20, net: 20 },
    { user_id: 'one', status: 'cancelled', hours_regular: 1, gross: 20, net: 20 },
  ];
  const guards = { one: {full_name: 'Alex A'}, two: {full_name: 'Alex B'} };
  expect(summarizePayroll(records, guards)).toMatchObject({
    totalHours: 16, totalGross: 340, totalNet: 310,
    byGuard: [{ name: 'Alex A', gross: 240 }, { name: 'Alex B', gross: 100 }],
  });
});

const form = {
  pay_rate: '20.05', hours_regular: '0.10', hours_overtime: '1', tax_percent: '10',
  overtime_multiplier: '2', deductions: [{ label: 'Item', amount: '2.01' }],
  period_end: '2026-06-15', pay_date: '', paid_via: '', status: 'submitted',
};

it('rounds each earning to cents and itemizes withholding separately', () => {
  expect(preview(form)).toEqual({ gross: 42.11, tax: 4.21, totalDed: 2.01, net: 35.89 });
  expect(payrollBody(form)).toMatchObject({ tax_rate: 0.1, paid_via: null, pay_date: form.period_end, pay_rate: 20.05 });
});

it('requires explicit settings and preserves intentional zero withholding', () => {
  const calc = { ...form, hourly_rate: '26', overtime_threshold: '44', tax_percent: '0' };
  for (const field of ['hourly_rate', 'overtime_threshold', 'tax_percent', 'overtime_multiplier']) {
    expect(() => calculationBody({ ...calc, [field]: '' })).toThrow('Enter');
  }
  expect(calculationBody(calc)).toMatchObject({ tax_rate: 0, hourly_rate: 26, overtime_threshold: 44 });
});

it('uses the loaded revision and never resends amounts for a locked record', () => {
  expect(statusOptions(null)).toEqual(['submitted', 'under_review']);
  expect(statusOptions({ status: 'submitted' })).not.toContain('released');
  expect(statusOptions({ status: 'released' })).toEqual(['released', 'paid']);
  expect(canChange({ status: 'paid' })).toBe(false);
  const data = payrollBody({ ...form, status: 'released' }, { status: 'approved', revision: 4 });
  expect(data).toEqual({ expected_revision: 4, status: 'released', paid_via: null, comments: [] });
});

import { bulkNeedsReview, conflictingWork, overlappingPeriods, overlapReview, payrollCsv, selectionRows } from './payroll.js';

const manual = { user_id: 'a', id: 'manual', revision: 1, period_start: '2026-01-01', period_end: '2026-01-31',
  hours_regular: 2, hours_overtime: 0.75, gross: 62.50, status: 'paid' };
const imported = { user_id: 'a', id: 'sheet', period_start: '2026-01-07', period_end: '2026-02-04',
  shift_dates: ['2026-01-25', '2026-01-25', '2026-02-02'], imported: true, status: 'submitted' };
const accepting = { ...imported, status: 'approved' };

it('keeps nested and adjacent calendar ranges visible across payroll filters', () => {
  const rows = [manual, imported,
    { ...manual, id: 'middle', period_start: '2026-01-03', period_end: '2026-01-04' },
    { ...manual, id: 'next', period_start: '2026-02-04T23:00:00Z', period_end: '2026-02-14' },
    { ...manual, id: 'other', user_id: 'b' },
    { ...manual, id: 'cancelled', status: 'cancelled' }];
  expect(overlappingPeriods(rows)).toEqual(new Set(['manual', 'sheet', 'middle', 'next']));
  expect(rows[1].id).toBe('sheet');
});

it('requires exact committed period versions without exposing private previous notes', () => {
  const current = [{ ...manual, notes: 'private' }, imported,
    { ...manual, id: 'other', user_id: 'b' }, { ...manual, id: 'cancelled', status: 'cancelled' },
    { ...manual, id: 'pending', status: 'under_review' },
    { ...manual, id: 'clock', line_items: [{ date: '2026-01-22' }] }];
  const matches = conflictingWork(current, imported, accepting);
  expect(matches).toHaveLength(1);
  expect(matches[0]).toMatchObject({ days: ['2026-01-25'], source: 'Manual', hours: 2.75 });
  expect(matches[0]).not.toHaveProperty('notes');
  expect(() => overlapReview(matches, '  ')).toThrow('Explain');
  expect(overlapReview(matches, ' Separate duties ')).toEqual({
    overlap_review: { reason: 'Separate duties', periods: [{ id: 'manual', revision: 1 }] },
  });
  const release = { ...accepting, status: 'released' };
  expect(conflictingWork(current, accepting, release)).toHaveLength(1);
  expect(conflictingWork(current, { ...accepting, overlap_checked: true }, release)).toEqual([]);
  expect(conflictingWork(current, imported, imported)).toEqual([]);
});

it('identifies conflicts within a batch before the first write', () => {
  const rows = [{ ...manual, status: 'submitted' }, imported];
  expect(bulkNeedsReview(rows, rows, 'approved')).toBe(true);
  expect(bulkNeedsReview(rows, [imported], 'approved')).toBe(false);
  expect(bulkNeedsReview([manual, imported], [imported], 'approved')).toBe(true);
  expect(bulkNeedsReview(rows, rows, 'under_review')).toBe(false);
});

it('exports overtime and treats spreadsheet text literally without changing numeric fields', () => {
  const [row] = selectionRows([{ ...manual, user_name: 'Test' }], {});
  expect(row).toMatchObject({ Guard: 'Test', Hours: 2.75, 'Reg Hours': 2, 'OT Hours': 0.75 });
  expect(payrollCsv([{ Guard: ' =SUM(1,2)', Notes: 'test\r"quoted"', Amount: -2.5 }]))
    .toBe('Guard,Notes,Amount\r\n"\' =SUM(1,2)","test\r""quoted""",-2.5');
  for (const prefix of ['+', '@', '-', '\t', '\uFEFF=', '＝']) {
    expect(payrollCsv([{ Notes: prefix + 'test' }])).toContain("'" + prefix + 'test');
  }
});

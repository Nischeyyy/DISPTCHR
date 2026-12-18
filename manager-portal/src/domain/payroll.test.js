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

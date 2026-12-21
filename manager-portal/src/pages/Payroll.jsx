import LoadingState from "../components/ui/loading-state";
import { RangeFilter } from '@/components/ui/dual-range-slider';
import OrbitCta from '@/components/ui/orbit-cta';
import ToggleSwitch from "@/components/ui/toggle-switch-glass";
import FloatingLabelInput from "@/components/ui/floating-label-input";
import { useEffect, useLayoutEffect, useState, useMemo, useRef } from 'react';
import { api } from '../api/client.js';
import { bulkNeedsReview, importGrossCents, importSelection, conflictingWork, overlappingPeriods, overlapReview,
  payrollCsv, selectionRows } from '../domain/payroll.js';
import { PayrollOverlap, PayrollReviews } from '../components/PayrollOverlap.jsx';
import { calculationBody, canChange, locked, payrollBody, preview, statusOptions, totalHours, summarizePayroll } from '../domain/payroll.js';
import PageHeader from '../components/PageHeader.jsx';
import Badge from '../components/Badge.jsx';
import Modal from '../components/Modal.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import PayrollDashboard from '../components/PayrollDashboard.jsx';
import PayrollFeaturePanel, { DEFAULT_FEATURES } from '../components/PayrollFeaturePanel.jsx';
import { DollarSign, Plus, Edit2, Calculator, Trash2, Upload, FileSpreadsheet, CheckCircle2, XCircle, Search, Users, FileDown, ChevronUp, ChevronDown, ChevronsUpDown, X, Settings2, AlertTriangle, Calendar, MessageSquare, FileText, Download, UserX, Link2 } from 'lucide-react';
import { format, parseISO, addDays, addWeeks } from 'date-fns';

const PAID_VIA_OPTIONS = [
  { value: '', label: '— Select method —' },
  { value: 'direct_deposit', label: 'Direct Deposit' },
  { value: 'cheque',         label: 'Cheque' },
  { value: 'cash',           label: 'Cash' },
  { value: 'interac',        label: 'Interac e-Transfer' },
];

const CALC = { period_start: '', period_end: '', pay_date: '', hourly_rate: '', overtime_multiplier: '', overtime_threshold: '', tax_percent: '' };
const EMPTY = {
  tax_percent: '', overtime_multiplier: '1.5',
  user_id: '', period_start: '', period_end: '', pay_date: '',
  hours_regular: '', hours_overtime: '0', pay_rate: '',
  status: 'submitted', notes: '', deductions: [], paid_via: '',
};

function PayrollDrawer({ children, onClose }) {
  const dialog = useRef(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog ref={dialog} aria-label="Payroll details" onCancel={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      className="fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-dvh w-full max-w-md border-0 bg-white p-0 shadow-2xl backdrop:bg-black/20">
      <div className="flex h-full flex-col overflow-hidden">{children}</div>
    </dialog>
  );
}

export default function Payroll() {
  const [hours, setHours] = useState(null);
  const [allEntries, setEntries] = useState([]);
  const [guards, setGuards] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [modal, setModal] = useState(null);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [calcModal, setCalcModal] = useState(false);
  const [calcForm, setCalcForm] = useState(CALC);
  const [calcMode, setCalcMode] = useState('single'); // 'all' | 'single'
  const [calcGuardSearch, setCalcGuardSearch] = useState('');
  const [calcGuardId, setCalcGuardId] = useState('');
  const [calcProgress, setCalcProgress] = useState(null); // null | { done, total, errors }
  const [saving, setSaving] = useState(false);
  const [refreshed, setRefreshed] = useState('');
  const listRequest = useRef(0);
  const refreshing = useRef(false);
  const [error, setError] = useState('');
  const [preferenceError, setPreferenceError] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const entries = useMemo(() => filterStatus ? allEntries.filter(row => row.status === filterStatus) : allEntries,
    [allEntries, filterStatus]);
  const matches = useMemo(() => conflictingWork(allEntries, editing, form), [allEntries, editing, form]);
  const reviewKey = JSON.stringify([editing?.revision, form.user_id, form.period_start, form.period_end,
    ...matches.map(match => [match.id, match.revision])]);
  const [filterGuardIds, setFilterGuardIds] = useState([]);
  const [guardSearchOpen, setGuardSearchOpen] = useState(false);
  const [guardSearchText, setGuardSearchText] = useState('');
  const [sortKey, setSortKey] = useState('period_start');
  const [sortDir, setSortDir] = useState('desc');
  const [searchText, setSearchText] = useState('');

  // ── Feature flags ──
  const [features, setFeatures] = useState(DEFAULT_FEATURES);
  const [featurePanelOpen, setFeaturePanelOpen] = useState(false);
  async function savePreferences(body, rollback) {
    try {
      await api.updatePayrollPreferences(body);
      setPreferenceError('');
    } catch (reason) {
      rollback();
      setPreferenceError(reason.message || 'Payroll display preferences could not be saved.');
    }
  }
  function toggleFeature(id) {
    const previous = features;
    const next = { ...features, [id]: !features[id] };
    setFeatures(next);
    savePreferences({ features: next }, () => setFeatures(previous));
  }

  // ── Column visibility (main table) ──
  const TABLE_COLS = [
    { key: 'guard',      label: 'Guard' },
    { key: 'period',     label: 'Period' },
    { key: 'hours',      label: 'Hours' },
    { key: 'rate',       label: 'Rate' },
    { key: 'gross',      label: 'Gross' },
    { key: 'deductions', label: 'Deductions' },
    { key: 'net',        label: 'Net Pay' },
    { key: 'paid_via',   label: 'Paid Via' },
    { key: 'status',     label: 'Status' },
    { key: 'lic',        label: 'Lic #',    group: 'Timesheet' },
    { key: 'projects',   label: 'Projects', group: 'Timesheet' },
  ];
  const COL_DEFAULTS = { guard: true, period: true, hours: true, rate: true, gross: true, deductions: true, net: true, paid_via: true, status: true, lic: false, projects: false };
  const [colSettings, setColSettings] = useState(COL_DEFAULTS);
  const [colMenuOpen, setColMenuOpen] = useState(false);
  function toggleCol(key) {
    const previous = colSettings;
    const next = { ...colSettings, [key]: !colSettings[key] };
    setColSettings(next);
    savePreferences({ columns: next }, () => setColSettings(previous));
  }

  // ── Detail drawer ──
  const [detailEntry, setDetailEntry] = useState(null);

  // ── Bulk selection ──
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [bulkSaving, setBulkSaving] = useState(false);
  function toggleSelect(id) { setSelectedIds(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; }); }
  function toggleSelectAll() {
    setSelectedIds(prev => displayedEntries.every(e => prev.has(e.id)) ? new Set() : new Set(displayedEntries.map(e => e.id)));
  }
  async function changeSelected(status) {
    const rows = displayedEntries.filter(entry => selectedIds.has(entry.id));
    if (rows.length !== selectedIds.size) {
      alert('Some selected records are hidden. Clear the selection and select visible records.');
      return;
    }
    if (rows.some(entry => status ? !statusOptions(entry).slice(1).includes(status) : entry.status !== 'submitted')) {
      alert(status ? 'Select entries at a valid stage for this action.' : 'Only submitted entries can be deleted.');
      return;
    }
    if (bulkNeedsReview(allEntries, rows, status)) {
      alert('Some periods cover the same work dates. Review those entries individually before continuing.');
      return;
    }
    if (!window.confirm(`${status ? 'Set status to ' + status.replace('_', ' ') + ' for' : 'Delete'} ${rows.length} entries?`)) return;
    setBulkSaving(true);
    const failures = [];
    try {
      for (const row of rows) {
        try {
          if (status) await api.updatePayroll(row.id, { status, expected_revision: row.revision });
          else await api.deletePayroll(row.id, row.revision);
        } catch (err) {
          failures.push(`${row.user?.full_name || row.guard_name_import || row.id} — ${err.message}`);
        }
      }
      await load();
      setSelectedIds(new Set());
      if (failures.length) alert(`${failures.length} unchanged.\n${failures.join('\n')}`);
    } finally { setBulkSaving(false); }
  }
  // ── Link unmatched entry to guard profile ──
  const [linkEntry, setLinkEntry] = useState(null);   // payroll entry being linked
  const [linkGuardId, setLinkGuardId] = useState('');
  const [linkSearch, setLinkSearch] = useState('');
  const [linkSaving, setLinkSaving] = useState(false);
  function openLink(e) { setLinkEntry(e); setLinkGuardId(''); setLinkSearch(''); }
  async function handleLink() {
    if (!linkGuardId || !linkEntry) return;
    setLinkSaving(true);
    try {
      await api.updatePayroll(linkEntry.id, { expected_revision: linkEntry.revision, user_id: linkGuardId });
      await load();
      setLinkEntry(null);
    } catch (err) { alert(err.message); } finally { setLinkSaving(false); }
  }


  function downloadCsv(rows, fileName) {
    if (!rows.length) return;
    const csv = payrollCsv(rows);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url; link.download = fileName; link.click();
    URL.revokeObjectURL(url);
  }

  function bulkExportCsv() {
    const rows = displayedEntries.filter(e => selectedIds.has(e.id));
    if (rows.length !== selectedIds.size) {
      alert('Some selected records are hidden. Clear the selection and select visible records.');
      return;
    }
    downloadCsv(selectionRows(rows, guardMap), 'payroll-selection.csv');
  }

  // ── Comments (audit trail) ──
  const [newComment, setNewComment] = useState('');

  // ── Timesheet import ──
  const [importStage, setImportStage] = useState(null); // null | 'upload' | 'preview' | 'done'
  const [importFile, setImportFile] = useState(null);
  const [importFromDate, setImportFromDate] = useState('');
  const [importToDate, setImportToDate] = useState('');
  const [importDefaultRate, setImportDefaultRate] = useState('');
  const [importParsing, setImportParsing] = useState(false);
  const [importPreview, setImportPreview] = useState(null);
  const [importRows, setImportRows] = useState([]);
  const [importSearch, setImportSearch] = useState('');
  const [importCreating, setImportCreating] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const [importError, setImportError] = useState('');
  const [importGlobalRate, setImportGlobalRate] = useState('');
  const [acceptExclusions, setAcceptExclusions] = useState(false);

  // ── Timesheet column settings ──
  const TS_COLS = [
    { key: 'guard_name', label: 'Guard Name' },
    { key: 'lic',        label: 'Licence #' },
    { key: 'status',     label: 'Match Status' },
    { key: 'shifts',     label: 'Shifts' },
    { key: 'hours',      label: 'Hours' },
    { key: 'period',     label: 'Period' },
    { key: 'projects',   label: 'Projects' },
    { key: 'rate',       label: 'Rate ($/hr)' },
    { key: 'gross',      label: 'Est. Gross' },
  ];
  const TS_DEFAULTS = { guard_name: true, lic: true, status: true, shifts: true, hours: true, period: true, projects: false, rate: true, gross: true };
  const [tsSettings, setTsSettings] = useState(TS_DEFAULTS);
  const [tsSettingsOpen, setTsSettingsOpen] = useState(false);
  function toggleTsCol(key) {
    const previous = tsSettings;
    const next = { ...tsSettings, [key]: !tsSettings[key] };
    setTsSettings(next);
    savePreferences({ timesheet_columns: next }, () => setTsSettings(previous));
  }

  async function load() {
    const request = ++listRequest.current;
    try {
      const [pd, gd, preferences] = await Promise.all([
        api.payroll(),
        api.payrollGuards(),
        api.payrollPreferences(),
      ]);
      if (request !== listRequest.current) return;
      if (!Array.isArray(pd?.periods) || !Array.isArray(gd?.guards)) throw new Error('Incomplete payroll records. Try again.');
      setSelectedIds(new Set());
      setHours(null);
      setEntries(pd.periods);
      setGuards(gd.guards);
      setFeatures({ ...DEFAULT_FEATURES, ...(preferences.features || {}) });
      setColSettings({ ...COL_DEFAULTS, ...(preferences.columns || {}) });
      setTsSettings({ ...TS_DEFAULTS, ...(preferences.timesheet_columns || {}) });
      setLoadError('');
    } catch (reason) {
      if (request === listRequest.current) setLoadError(reason?.message || 'Payroll information could not be loaded.');
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }
  useEffect(() => { load(); }, []);

  function openCreate() { setForm(EMPTY); setEditing(null); setError(''); setModal('entry'); }
  async function refreshHours() {
    if (saving || refreshing.current || !editing?.line_items?.length || locked(editing)) return;
    if (!window.confirm('Replace the saved hours with completed time entries and recalculate overtime? Other unsaved edits stay in this form.')) return;
    refreshing.current = true;
    setSaving(true);
    setError('');
    setRefreshed('');
    try {
      const updated = await api.refreshPayrollHours(editing.id, editing.revision);
      setEditing(updated);
      setForm(previous => ({ ...previous, hours_regular: updated.hours_regular, hours_overtime: updated.hours_overtime }));
      setRefreshed('Saved ' + totalHours(updated).toFixed(2) + ' hours. Review the updated breakdown before approval.');
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      refreshing.current = false;
      setSaving(false);
    }
  }

  function openEdit(e) {
    setRefreshed('');
    setForm({
      user_id: e.user_id || '',
      period_start: e.period_start?.slice(0,10) || '',
      period_end: e.period_end?.slice(0,10) || '',
      pay_date: e.pay_date?.slice(0,10) || '',
      hours_regular: e.hours_regular ?? e.hours_worked ?? '',
      hours_overtime: e.hours_overtime ?? '0',
      pay_rate: e.pay_rate ?? e.hourly_rate ?? '',
      status: e.status || 'submitted',
      notes: e.notes || '',
      deductions: e.deductions || [],
      paid_via: e.paid_via || '',
      comments: e.comments || [],
      tax_percent: Math.round((e.tax_rate ?? 0) * 10000) / 100,
      overtime_multiplier: e.overtime_multiplier ?? 1.5,
    });
    setEditing(e); setError(''); setNewComment(''); setModal('entry');
  }

  async function handleSave(e) {
    e.preventDefault();
    if (saving || refreshing.current) return;
    setSaving(true); setError(''); setRefreshed('');
    try {
      const body = {
        ...payrollBody(form, editing),
        ...overlapReview(matches, new FormData(e.currentTarget).get('overlap_reason')),
      };
      editing ? await api.updatePayroll(editing.id, body) : await api.createPayroll(body);
      setModal(null); await load();
    } catch (err) {
      if (err.status === 409) await load();
      setError(err.message);
    } finally { setSaving(false); }
  }

  // Deduction helpers
  function addDeduction() {
    setForm(p => ({ ...p, deductions: [...p.deductions, { label: '', amount: '' }] }));
  }
  function updateDeduction(i, field, val) {
    setForm(p => {
      const d = [...p.deductions];
      d[i] = { ...d[i], [field]: val };
      return { ...p, deductions: d };
    });
  }
  function removeDeduction(i) {
    setForm(p => ({ ...p, deductions: p.deductions.filter((_, idx) => idx !== i) }));
  }

  // ── Import handlers ──
  function openImport() {
    setImportStage('upload'); setImportFile(null); setImportFromDate('');
    setImportToDate(''); setImportDefaultRate(''); setImportError('');
    setImportPreview(null); setImportRows([]); setImportSearch(''); setImportResult(null);
  }
  function closeImport() { if (!importParsing && !importCreating) setImportStage(null); }

  async function handleParseTimesheet(e) {
    e.preventDefault();
    if (!importFile) return;
    setImportParsing(true); setImportError('');
    try {
      const fd = new FormData();
      fd.append('file', importFile);
      const params = new URLSearchParams();
      if (importFromDate) params.set('from_date', importFromDate);
      if (importToDate)   params.set('to_date', importToDate);
      const data = await api.parseTimesheet(fd, params.toString());
      setImportPreview(data); setAcceptExclusions(false); setImportGlobalRate(''); setImportSearch('');
      setImportRows(data.guards.map(g => ({ ...g, pay_rate: importDefaultRate, included: true })));
      setImportStage('preview');
    } catch (err) { setImportError(err.message); } finally { setImportParsing(false); }
  }

  function toggleAllImport(val) { setImportRows(r => r.map(x => ({ ...x, included: val }))); }
  function toggleMatchedImport() { setImportRows(r => r.map(x => ({ ...x, included: x.matched }))); }
  function applyGlobalRate(rate) { setImportRows(r => r.map(x => ({ ...x, pay_rate: rate }))); }
  function updateImportRow(idx, field, val) {
    setImportRows(r => r.map((x, i) => i === idx ? { ...x, [field]: val } : x));
  }

  async function handleBulkCreate() {
    if (importCreating) return;
    setImportCreating(true); setImportError('');
    try {
      const payload = importSelection(importPreview, importRows, acceptExclusions);
      const res = await api.bulkCreatePayroll(payload);
      setImportResult(res); setImportStage('done'); await load();
    } catch (err) { setImportError(err.message); } finally { setImportCreating(false); }
  }

  async function handleCalculate(e) {
    e.preventDefault(); setSaving(true); setError(''); setCalcProgress(null);
    try {
      const base = calculationBody(calcForm);
      if (calcMode === 'single') {
        if (!calcGuardId) throw new Error('Please select a guard.');
        await api.calculatePayroll({ ...base, user_id: calcGuardId });
      } else {
        if (!guards.length) throw new Error('No guards available.');
        if (!window.confirm(`Use the same rate and withholding for ${guards.length} guards?`)) return;
        const failures = [];
        let done = 0;
        for (const guard of guards) {
          try {
            await api.calculatePayroll({ ...base, user_id: guard.id });
          } catch (err) { failures.push(`${guard.full_name} — ${err.message}`); }
          setCalcProgress({ done: ++done, total: guards.length, errors: failures.length });
        }
        if (failures.length) {
          await load();
          setError(`${done - failures.length} saved. ${failures.length} failed.\n${failures.join('\n')}`);
          return;
        }
      }
      setCalcModal(false);
      await load();
    } catch (err) { setError(err.message); } finally { setSaving(false); setCalcProgress(null); }
  }

  const guardMap = Object.fromEntries(guards.map(g => [g.id, g]));
  const f = (k) => (e) => setForm(p => ({ ...p, [k]: e.target.value }));
  const fc = (k) => (e) => setCalcForm(p => ({ ...p, [k]: e.target.value }));

  // ── Anomaly detection ──
  const anomalyIds = useMemo(() => {
    const guardGross = new Map();
    allEntries.filter(row => row.status !== 'cancelled').forEach(e => {
      const gross = e.gross ?? e.gross_pay ?? ((e.hours_regular ?? 0) * (e.pay_rate ?? 0));
      const group = guardGross.get(e.user_id) ?? { sum: 0, count: 0 };
      group.sum += gross;
      group.count++;
      guardGross.set(e.user_id, group);
    });
    const bad = new Set();
    allEntries.filter(row => row.status !== 'cancelled').forEach(e => {
      const hrs  = totalHours(e);
      const rate = e.pay_rate ?? e.hourly_rate ?? 0;
      const gross = e.gross ?? e.gross_pay ?? (hrs * rate);
      const { sum, count } = guardGross.get(e.user_id);
      const avg = sum / count;
      if (hrs === 0 || rate === 0 || (count > 1 && Math.abs(gross - avg) > avg * 0.6)) bad.add(e.id);
    });
    return bad;
  }, [allEntries]);

  const overlapIds = useMemo(() => overlappingPeriods(allEntries), [allEntries]);

  // ── Sort toggle ──
  function toggleSort(key) {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('asc'); }
  }

  // ── Filtered + sorted entries ──
  const maxHours = entries.reduce((max, e) => Math.max(max, Math.ceil(totalHours(e))), 0);
  const displayedEntries = [...entries]
    .filter(e => !hours || (totalHours(e) >= hours[0] && totalHours(e) <= hours[1]))
    .filter(e => filterGuardIds.length === 0 || filterGuardIds.includes(e.user_id))
    .filter(e => {
      if (!searchText) return true;
      const q = searchText.toLowerCase();
      return (
        (guardMap[e.user_id]?.full_name || '').toLowerCase().includes(q) ||
        (e.user_name || '').toLowerCase().includes(q) ||
        (e.notes || '').toLowerCase().includes(q) ||
        (e.status || '').toLowerCase().includes(q) ||
        (e.period_start || '').includes(q) ||
        (e.period_end || '').includes(q) ||
        (e.paid_via || '').toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      let av, bv;
      switch (sortKey) {
        case 'guard':      av = guardMap[a.user_id]?.full_name || ''; bv = guardMap[b.user_id]?.full_name || ''; break;
        case 'period_start': av = a.period_start || ''; bv = b.period_start || ''; break;
        case 'hours':      av = totalHours(a); bv = totalHours(b); break;
        case 'rate':       av = a.pay_rate ?? a.hourly_rate ?? 0; bv = b.pay_rate ?? b.hourly_rate ?? 0; break;
        case 'gross': {
          const ag = a.gross ?? a.gross_pay ?? ((a.hours_regular ?? 0) * (a.pay_rate ?? 0));
          const bg = b.gross ?? b.gross_pay ?? ((b.hours_regular ?? 0) * (b.pay_rate ?? 0));
          av = ag; bv = bg; break;
        }
        case 'net': {
          const ag = a.gross ?? a.gross_pay ?? ((a.hours_regular ?? 0) * (a.pay_rate ?? 0));
          const bg = b.gross ?? b.gross_pay ?? ((b.hours_regular ?? 0) * (b.pay_rate ?? 0));
          const ad = a.total_deductions ?? (a.deductions||[]).reduce((s,d)=>s+(d.amount||0),0);
          const bd = b.total_deductions ?? (b.deductions||[]).reduce((s,d)=>s+(d.amount||0),0);
          av = a.net ?? (ag - ad); bv = b.net ?? (bg - bd); break;
        }
        case 'status':    av = a.status || ''; bv = b.status || ''; break;
        default:           av = a.period_start || ''; bv = b.period_start || '';
      }
      if (typeof av === 'string') return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
      return sortDir === 'asc' ? av - bv : bv - av;
    });

  const { totalGross } = summarizePayroll(displayedEntries, guardMap);

  // ── Export helpers ──
  function buildExportRows() {
    return displayedEntries.map(e => {
      const hrs  = e.hours_regular ?? e.hours_worked ?? 0;
      const rate = e.pay_rate ?? e.hourly_rate ?? 0;
      const gross = e.gross ?? e.gross_pay ?? (hrs * rate);
      const ded   = e.total_deductions ?? (e.deductions||[]).reduce((s,d)=>s+(d.amount||0),0);
      const net   = e.net ?? (gross - ded - (e.tax_withheld ?? 0));
      return {
        Guard:       guardMap[e.user_id]?.full_name || e.user_name || e.guard_name_import || '—',
        'Period Start': e.period_start ? e.period_start.slice(0,10) : '—',
        'Period End':   e.period_end   ? e.period_end.slice(0,10)   : '—',
        Hours: Number(totalHours(e).toFixed(2)),
        'Reg Hours':  +hrs.toFixed(2),
        'OT Hours':   +(e.hours_overtime ?? 0).toFixed(2),
        'Rate ($/hr)': +rate.toFixed(2),
        'Gross ($)':   +gross.toFixed(2),
        'Withholding ($)': +(e.tax_withheld ?? Math.max(0, gross - net - ded)).toFixed(2),
        'Deductions ($)': +ded.toFixed(2),
        'Net Pay ($)':    +net.toFixed(2),
        'Paid Via': PAID_VIA_OPTIONS.find(o=>o.value===e.paid_via)?.label || '—',
        Status:      e.status || '—',
        Notes:       e.notes || '',
      };
    });
  }

  function exportCsv() {
    downloadCsv(buildExportRows(), `payroll-export-${new Date().toISOString().slice(0,10)}.csv`);
  }

  async function exportPDF() {
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable'),
    ]);
    const doc = new jsPDF({ orientation: 'landscape' });
    const guardLabel = filterGuardIds.length === 0 ? 'All Guards' : filterGuardIds.map(id => guardMap[id]?.full_name || id).join(', ');
    const statusLabel = filterStatus ? filterStatus.replace(/_/g,' ') : 'All Statuses';
    doc.setFontSize(14);
    doc.text('Payroll Report', 14, 14);
    doc.setFontSize(9);
    doc.setTextColor(120);
    doc.text(`${guardLabel} · ${statusLabel} · ${displayedEntries.length} entries · ${totalGross.toFixed(2)} gross`, 14, 21);
    doc.text(`Exported: ${new Date().toLocaleString()}`, 14, 27);
    const rows = buildExportRows();
    autoTable(doc, {
      startY: 32,
      head: [Object.keys(rows[0] || {})],
      body: rows.map(r => Object.values(r)),
      styles: { fontSize: 8, cellPadding: 2 },
      headStyles: { fillColor: [17, 24, 39], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [249, 250, 251] },
    });
    doc.save(`payroll-export-${new Date().toISOString().slice(0,10)}.pdf`);
  }

  return (
    <div>
      {/* ── Page header ── */}
      <div className="flex items-start justify-between mb-5 gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Payroll</h1>
          <p className="text-gray-400 mt-0.5 text-sm">
            {displayedEntries.length}{displayedEntries.length !== entries.length ? ` of ${entries.length}` : ''} entries · ${totalGross.toFixed(2)} gross
          </p>
        </div>

        {/* Action toolbar */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Export group */}
          <div className="flex items-center border border-gray-200 rounded-lg overflow-hidden">
            <button onClick={exportCsv}
              className="flex items-center gap-1.5 px-3 py-2 text-sm text-gray-600 hover:bg-gray-50 transition-colors border-r border-gray-200">
              <FileDown size={14} className="text-gray-400" /> CSV
            </button>
            <button onClick={exportPDF}
              className="flex items-center gap-1.5 px-3 py-2 text-sm text-gray-600 hover:bg-gray-50 transition-colors">
              <FileDown size={14} className="text-gray-400" /> PDF
            </button>
          </div>

          {/* Import */}
          <button onClick={openImport}
            className="flex items-center gap-1.5 px-3 py-2 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors">
            <Upload size={14} className="text-gray-400" /> Import Timesheet
          </button>

          {/* Calculate */}
          <button onClick={() => { setCalcForm(CALC); setError(''); setCalcModal(true); }}
            className="flex items-center gap-1.5 px-3 py-2 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors">
            <Calculator size={14} className="text-gray-400" /> Calculate
          </button>

          {/* Add Entry — primary CTA */}
          <button onClick={openCreate}
            className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-gray-900 hover:bg-gray-700 rounded-lg transition-colors">
            <Plus size={14} /> Add Entry
          </button>

          {/* Features */}
          <button aria-label="Payroll features" aria-expanded={featurePanelOpen} onClick={() => setFeaturePanelOpen(true)}
            className={`flex items-center gap-1.5 px-3 py-2 text-sm rounded-lg border transition-colors ${Object.values(features).some(Boolean) ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-200 text-gray-500 hover:bg-gray-50'}`}>
            <Settings2 size={14} /> Features
            {Object.values(features).filter(Boolean).length > 0 && (
              <span className="bg-white text-gray-900 rounded-full px-1.5 text-xs font-bold leading-none py-0.5">
                {Object.values(features).filter(Boolean).length}
              </span>
            )}
          </button>
        </div>
      </div>

      {preferenceError && (
        <div role="alert" className="mb-5 flex items-center justify-between gap-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{preferenceError}</span>
          <button type="button" className="font-semibold underline" onClick={() => setPreferenceError('')}>Dismiss</button>
        </div>
      )}

      {/* ── Status tabs ── */}
      <div className="flex gap-1 mb-5 overflow-x-auto whitespace-nowrap border-b border-gray-100 pb-0">
        {['', 'submitted', 'under_review', 'approved', 'released', 'paid', 'cancelled'].map(s => {
          const label = s ? s.replace('_', ' ').charAt(0).toUpperCase() + s.replace('_', ' ').slice(1) : 'All';
          return (
            <button key={s} aria-pressed={filterStatus === s}
              onClick={() => { setSelectedIds(new Set()); setHours(null); setFilterStatus(s); }}
              className={`px-4 py-2.5 text-sm font-medium transition-colors border-b-2 -mb-px ${
                filterStatus === s
                  ? 'border-gray-900 text-gray-900'
                  : 'border-transparent text-gray-400 hover:text-gray-600 hover:border-gray-200'
              }`}>
              {label}
            </button>
          );
        })}
      </div>

      {/* ── Guard filter + sort bar ── */}
      <div className="flex gap-3 mb-5 flex-wrap items-center">
        {/* Guard multi-select picker */}
        <div className="relative">
          <button
            onClick={() => setGuardSearchOpen(o => !o)}
            className={`flex items-center gap-2 border rounded-xl px-3 py-2 text-sm font-medium transition-colors ${filterGuardIds.length > 0 ? 'border-blue-300 bg-blue-50 text-blue-800' : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'}`}>
            <Users size={14} />
            {filterGuardIds.length === 0 ? 'Filter by guard' : `${filterGuardIds.length} guard${filterGuardIds.length > 1 ? 's' : ''} selected`}
            {filterGuardIds.length > 0
              ? <button onClick={e => { e.stopPropagation(); setFilterGuardIds([]); setGuardSearchText(''); }} className="ml-1 text-blue-400 hover:text-blue-700"><X size={13} /></button>
              : <ChevronDown size={13} className="text-gray-400" />}
          </button>

          {guardSearchOpen && (
            <div className="absolute z-30 top-full mt-1 left-0 w-72 bg-white border border-gray-200 rounded-xl shadow-lg">
              {/* Search */}
              <div className="p-2 border-b border-gray-100">
                <div className="relative">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input autoFocus placeholder="Search guard…" className="input pl-7 py-1.5 text-sm"
                    value={guardSearchText} onChange={e => setGuardSearchText(e.target.value)} />
                </div>
              </div>

              {/* Select-all / clear row */}
              <div className="flex justify-between px-3 py-1.5 border-b border-gray-100 text-xs">
                <button onClick={() => setFilterGuardIds(guards.map(g => g.id))} className="text-blue-600 hover:text-blue-800 font-medium">Select all</button>
                <button onClick={() => setFilterGuardIds([])} className="text-gray-400 hover:text-gray-700">Clear</button>
              </div>

              {/* Guard list with checkboxes */}
              <div className="max-h-52 overflow-y-auto py-1">
                {guards
                  .filter(g => !guardSearchText || g.full_name?.toLowerCase().includes(guardSearchText.toLowerCase()))
                  .map(g => {
                    const checked = filterGuardIds.includes(g.id);
                    return (
                      <label key={g.id} className="flex items-center gap-3 px-4 py-2 hover:bg-gray-50 cursor-pointer">
                        <input
                          type="checkbox"
                          className="w-4 h-4 accent-gray-900 cursor-pointer"
                          checked={checked}
                          onChange={() => setFilterGuardIds(prev =>
                            checked ? prev.filter(id => id !== g.id) : [...prev, g.id]
                          )}
                        />
                        <span className="text-sm text-gray-800">{g.full_name}</span>
                      </label>
                    );
                  })
                }
                {guards.filter(g => !guardSearchText || g.full_name?.toLowerCase().includes(guardSearchText.toLowerCase())).length === 0 && (
                  <p className="px-4 py-2 text-xs text-gray-400">No guards found</p>
                )}
              </div>

              {/* Done button */}
              <div className="p-2 border-t border-gray-100">
                <button onClick={() => setGuardSearchOpen(false)} className="w-full btn-primary py-1.5 text-sm">Done</button>
              </div>
            </div>
          )}
        </div>

        {/* Search bar */}
        <div className="relative flex-1 min-w-48 max-w-sm">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
          <input
            type="text"
            placeholder="Search by guard, status, notes…"
            className="input pl-8 py-2 text-sm"
            value={searchText}
            onChange={e => setSearchText(e.target.value)}
          />
          {searchText && (
            <button onClick={() => setSearchText('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700">
              <X size={13} />
            </button>
          )}
        </div>

        {/* View (column visibility) */}
        <div className="relative">
          <button
            onClick={() => setColMenuOpen(o => !o)}
            className={`flex items-center gap-2 border rounded-xl px-3 py-2 text-sm font-medium transition-colors ${Object.values(colSettings).some(v => !v) ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'}`}>
            <Settings2 size={14} /> View
            {Object.values(colSettings).some(v => !v) && (
              <span className="bg-white text-gray-900 rounded-full px-1.5 py-0.5 text-xs font-bold leading-none">
                {Object.values(colSettings).filter(v => !v).length} hidden
              </span>
            )}
          </button>
          {colMenuOpen && (
            <>
              <div className="fixed inset-0 z-20" onClick={() => setColMenuOpen(false)} />
              <div className="absolute z-30 top-full mt-1 left-0 w-56 bg-white border border-gray-200 rounded-xl shadow-lg p-2 space-y-0.5">
                <p className="px-2 py-1 text-xs font-semibold text-gray-400 uppercase tracking-wider">Standard columns</p>
                {TABLE_COLS.filter(c => !c.group).map(col => (
                  <label key={col.key} className="flex items-center gap-3 px-2 py-1.5 rounded-lg hover:bg-gray-50 cursor-pointer">
                    <ToggleSwitch size="sm" label={col.label} isActive={!!colSettings[col.key]} onChange={() => toggleCol(col.key)} />
                    <span className="text-sm text-gray-700">{col.label}</span>
                  </label>
                ))}
                <p className="px-2 pt-2 pb-1 text-xs font-semibold text-gray-400 uppercase tracking-wider border-t border-gray-100 mt-1">Timesheet columns</p>
                {TABLE_COLS.filter(c => c.group === 'Timesheet').map(col => (
                  <label key={col.key} className="flex items-center gap-3 px-2 py-1.5 rounded-lg hover:bg-gray-50 cursor-pointer">
                    <ToggleSwitch size="sm" label={col.label} isActive={!!colSettings[col.key]} onChange={() => toggleCol(col.key)} />
                    <span className="text-sm text-gray-700">{col.label}</span>
                  </label>
                ))}
                <div className="border-t border-gray-100 pt-1 mt-1">
                  <button onClick={() => { const previous = colSettings; setColSettings(COL_DEFAULTS); savePreferences({ columns: COL_DEFAULTS }, () => setColSettings(previous)); }}
                    className="w-full text-xs text-gray-400 hover:text-gray-700 py-1 text-center transition-colors">
                    Reset to default
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Sort control */}
        <div className="flex items-center gap-2 ml-auto">
          <span className="text-xs text-gray-400 font-medium">Sort:</span>
          <select className="input py-1.5 text-sm w-auto pr-8"
            value={sortKey} onChange={e => setSortKey(e.target.value)}>
            <option value="period_start">Period</option>
            <option value="guard">Guard name</option>
            <option value="hours">Hours</option>
            <option value="gross">Gross pay</option>
            <option value="net">Net pay</option>
            <option value="status">Status</option>
          </select>
          <button onClick={() => setSortDir(d => d === 'asc' ? 'desc' : 'asc')}
            className="border border-gray-200 text-gray-500 hover:bg-gray-50 rounded-lg p-1.5 transition-colors" title={sortDir === 'asc' ? 'Ascending' : 'Descending'}>
            {sortDir === 'asc' ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        </div>
      </div>

      {/* ── Dashboard (feature) ── */}
      {features.dashboard && !loading && entries.length > 0 && (
        <PayrollDashboard entries={displayedEntries} guardMap={guardMap} anomalyCount={displayedEntries.filter(e => anomalyIds.has(e.id)).length} />
      )}

      {/* ── Unlinked guard warning banner ── */}
      {!loading && (() => {
        const unlinkedCount = displayedEntries.filter(e => e.user_id?.startsWith('ext:')).length;
        return unlinkedCount > 0 ? (
          <div className="flex items-center gap-3 bg-orange-50 border border-orange-200 rounded-xl px-4 py-3 mb-4 text-sm">
            <UserX size={16} className="text-orange-500 flex-shrink-0" />
            <p className="text-orange-800 flex-1">
              <strong>{unlinkedCount} {unlinkedCount === 1 ? 'entry has' : 'entries have'} no guard profile</strong>
              {' '}— these won't appear in the mobile app until linked. Click <Link2 size={12} className="inline text-orange-600" /> on each row to link them to a guard account.
            </p>
          </div>
        ) : null;
      })()}

      {!loading && !loadError && entries.length > 1 && <RangeFilter label="Total hours" max={maxHours}
        step={0.25} format={v => v + ' h'} value={hours}
        onChange={next => { setSelectedIds(new Set()); setHours(next); }} />}
      {loading ? <LoadingState title="Loading payroll" detail="Retrieving pay period records." /> : loadError ? (
        <LoadFailure message={loadError} onRetry={() => { setLoading(true); load(); }} />
      ) : (
        !displayedEntries.length ? (
          filterGuardIds.length > 0 || filterStatus || searchText || hours
            ? <div className="text-center py-12 text-gray-400 text-sm">No entries match your filters. <button className="underline text-gray-500 hover:text-gray-800" onClick={() => { setFilterGuardIds([]); setFilterStatus(''); setSearchText(''); setHours(null); }}>Clear filters</button></div>
            : guards.length ? <OrbitCta category="payroll" title="Start your first pay period"
                description="Choose a guard, enter their hours and review the pay calculation." cta="Add payroll entry" onAction={openCreate} />
              : <EmptyState icon={DollarSign} title="No payroll entries" subtitle="An employee account is needed to add a payroll entry." />
        ) : (
          <div className="card p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 border-b border-gray-100">
                  <tr>
                    {/* Bulk checkbox */}
                    <th className="table-head w-10">
                      <input type="checkbox" aria-label="Select all visible payroll entries" className="w-4 h-4 accent-gray-900 cursor-pointer"
                        checked={displayedEntries.length > 0 && displayedEntries.every(e => selectedIds.has(e.id))}
                        onChange={toggleSelectAll} />
                    </th>
                    {[
                      { label: 'Guard',      key: 'guard',       sort: 'guard' },
                      { label: 'Period',     key: 'period',      sort: 'period_start' },
                      { label: 'Hours',      key: 'hours',       sort: 'hours' },
                      { label: 'Rate',       key: 'rate',        sort: 'rate' },
                      { label: 'Gross',      key: 'gross',       sort: 'gross' },
                      { label: 'Deductions', key: 'deductions',  sort: null },
                      { label: 'Net Pay',    key: 'net',         sort: 'net' },
                      { label: 'Paid Via',   key: 'paid_via',    sort: null },
                      { label: 'Status',     key: 'status',      sort: 'status' },
                      { label: 'Lic #',      key: 'lic',         sort: null },
                      { label: 'Projects',   key: 'projects',    sort: null },
                      { label: '',           key: '_actions',    sort: null },
                    ].filter(({ key }) => key === '_actions' || colSettings[key] !== false).map(({ label, key, sort }) => (
                      <th key={key} className="table-head">
                        {sort ? (
                          <button onClick={() => toggleSort(sort)}
                            className="flex items-center gap-1 font-semibold text-gray-600 hover:text-gray-900 transition-colors">
                            {label}
                            {sortKey === sort
                              ? (sortDir === 'asc' ? <ChevronUp size={13} /> : <ChevronDown size={13} />)
                              : <ChevronsUpDown size={13} className="text-gray-300" />}
                          </button>
                        ) : label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {displayedEntries.map(e => {
                    const hrs = totalHours(e);
                    const rate = e.pay_rate ?? e.hourly_rate ?? 0;
                    const gross = e.gross ?? e.gross_pay ?? (hrs * rate);
                    const totalDed = e.net != null ? gross - e.net :
                      (e.total_deductions ?? (e.deductions || []).reduce((s, d) => s + (d.amount || 0), 0)) + (e.tax_withheld || 0);
                    const net = e.net ?? (gross - totalDed);
                    const paidViaLabel = PAID_VIA_OPTIONS.find(o => o.value === e.paid_via)?.label || '—';
                    const isAnomaly  = features.anomaly  && anomalyIds.has(e.id);
                    const isOverlap  = features.overlap  && overlapIds.has(e.id);
                    const isSelected = selectedIds.has(e.id);
                    const isUnlinked = e.user_id?.startsWith('ext:');
                    return (
                      <tr key={e.id} onClick={() => setDetailEntry(e)}
                        className={`cursor-pointer transition-colors ${isSelected ? 'bg-gray-900/5' : isUnlinked ? 'bg-orange-50 hover:bg-orange-100/60' : isAnomaly ? 'bg-amber-50 hover:bg-amber-100/60' : isOverlap ? 'bg-red-50 hover:bg-red-100/60' : 'hover:bg-gray-50/50'}`}>

                        {/* Bulk checkbox */}
                        <td className="table-cell" onClick={ev => ev.stopPropagation()}>
                          <input type="checkbox" aria-label={'Select ' + (guardMap[e.user_id]?.full_name || e.guard_name_import || 'payroll') + ' ' + e.period_start}
                            className="w-4 h-4 accent-gray-900 cursor-pointer" checked={isSelected} onChange={() => toggleSelect(e.id)} />
                        </td>

                        {colSettings.guard !== false && (
                          <td className="table-cell">
                            <div className="flex items-center gap-2">
                              <p className="text-gray-900 text-sm font-medium">{guardMap[e.user_id]?.full_name || e.guard_name_import || '—'}</p>
                              {isUnlinked && <span title="No guard profile — won't appear in mobile app"><UserX size={13} className="text-orange-500 flex-shrink-0" /></span>}
                              {isAnomaly  && <span title="Anomaly detected"><AlertTriangle size={13} className="text-amber-500 flex-shrink-0" /></span>}
                              {isOverlap  && <span title="Period overlaps another entry"><Calendar size={13} className="text-red-500 flex-shrink-0" /></span>}
                            </div>
                          </td>
                        )}
                        {colSettings.period !== false && (
                          <td className="table-cell text-xs text-gray-600">
                            {e.period_start ? format(parseISO(e.period_start), 'MMM d, yyyy') : '—'} – {e.period_end ? format(parseISO(e.period_end), 'MMM d, yyyy') : '—'}
                          </td>
                        )}
                        {colSettings.hours      !== false && <td className="table-cell text-sm font-mono">{hrs?.toFixed(2) ?? '—'}h</td>}
                        {colSettings.rate       !== false && <td className="table-cell text-sm font-mono">${rate?.toFixed(2) ?? '—'}</td>}
                        {colSettings.gross      !== false && <td className="table-cell text-sm text-gray-700 font-mono">${gross?.toFixed(2) ?? '—'}</td>}
                        {colSettings.deductions !== false && <td className="table-cell text-sm font-mono text-red-600">{totalDed > 0 ? `−${totalDed.toFixed(2)}` : <span className="text-gray-300">—</span>}</td>}
                        {colSettings.net        !== false && <td className="table-cell text-sm font-bold text-gray-900">${net?.toFixed(2) ?? '—'}</td>}
                        {colSettings.paid_via   !== false && <td className="table-cell text-xs text-gray-500">{paidViaLabel}</td>}
                        {colSettings.status     !== false && <td className="table-cell"><Badge status={e.status} /></td>}
                        {colSettings.lic      && <td className="table-cell font-mono text-xs text-gray-500">{e.lic_number || '—'}</td>}
                        {colSettings.projects && (
                          <td className="table-cell text-xs text-gray-500">
                            {e.notes
                              ? e.notes.replace(/^Imported from timesheet\s*·?\s*\d+\s*shifts?\s*·?\s*/i, '').replace(/·\s*$/, '').trim() || '—'
                              : '—'}
                          </td>
                        )}
                        <td className="table-cell text-right" onClick={ev => ev.stopPropagation()}>
                          <div className="flex items-center gap-0.5 justify-end">
                            {isUnlinked && (
                              <button onClick={() => openLink(e)} title="Link to guard profile"
                                className="text-orange-400 hover:text-orange-700 p-1.5 rounded transition-colors">
                                <Link2 size={15} />
                              </button>
                            )}
                            {features.paystub && ['released', 'paid'].includes(e.status) && e.pay_stub_url && (
                              <a href={e.pay_stub_url} target="_blank" rel="noreferrer"
                                title="Download pay stub"
                                className="text-gray-400 hover:text-blue-600 p-1.5 rounded transition-colors">
                                <FileText size={15} />
                              </a>
                            )}
                            <button title="View payroll details" aria-label="View payroll details" onClick={() => setDetailEntry(e)}
                              className="text-gray-600 hover:text-gray-900 p-1.5"><FileSpreadsheet size={16} /></button>
                            {canChange(e) && <button title="Edit payroll" onClick={() => openEdit(e)} className="text-gray-400 hover:text-gray-900 p-1.5 rounded transition-colors"><Edit2 size={16} /></button>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}

      {/* ── Bulk action bar ── */}
      {selectedIds.size > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex w-max max-w-[95vw] flex-wrap items-center justify-center gap-2 bg-gray-900 text-white p-3 rounded-2xl shadow-2xl border border-white/10">
          <span className="text-sm font-semibold">{selectedIds.size} selected</span>
          <div className="w-px h-5 bg-white/20" />
          <button disabled={bulkSaving} onClick={() => changeSelected('approved')}
            className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 transition-colors disabled:opacity-50">
            <CheckCircle2 size={14} /> Approve
          </button>
          <button disabled={bulkSaving} onClick={() => changeSelected('released')} className="btn-secondary text-gray-800">Release</button>
          <button disabled={bulkSaving} onClick={() => changeSelected('paid')}
            className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg bg-green-600 hover:bg-green-700 transition-colors disabled:opacity-50">
            <DollarSign size={14} /> Mark Paid
          </button>
          <button disabled={bulkSaving} onClick={() => changeSelected('under_review')}
            className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 transition-colors disabled:opacity-50">
            Under Review
          </button>
          <button onClick={bulkExportCsv}
            className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 transition-colors">
            <Download size={14} /> Export
          </button>
          <div className="w-px h-5 bg-white/20" />
          <button disabled={bulkSaving} onClick={() => changeSelected(null)}
            className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 transition-colors disabled:opacity-50">
            <Trash2 size={14} /> Delete
          </button>
          <button aria-label="Clear payroll selection" onClick={() => setSelectedIds(new Set())}
            className="ml-1 text-white/80 hover:text-white transition-colors">
            <X size={16} />
          </button>
        </div>
      )}

      {/* ── Link Guard modal ── */}
      {linkEntry && (
        <Modal title="Link to Guard Profile" onClose={() => setLinkEntry(null)}>
          <div className="space-y-4">
            <div className="bg-orange-50 border border-orange-200 rounded-xl px-4 py-3 text-sm text-orange-800">
              <p className="font-semibold mb-0.5">{linkEntry.guard_name_import || linkEntry.lic_number}</p>
              <p className="text-xs text-orange-600">Lic # {linkEntry.lic_number} · imported from timesheet · not matched to any profile</p>
            </div>

            <div>
              <label className="label">Search guard directory</label>
              <div className="relative mb-2">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input autoFocus placeholder="Name or licence number…" className="input pl-8"
                  value={linkSearch} onChange={e => setLinkSearch(e.target.value)} />
              </div>
              <div className="border border-gray-200 rounded-xl overflow-hidden max-h-56 overflow-y-auto">
                {guards
                  .filter(g => g.licence_number === linkEntry.lic_number)
                  .filter(g => !linkSearch || g.full_name?.toLowerCase().includes(linkSearch.toLowerCase()) || g.licence_number?.includes(linkSearch))
                  .map(g => (
                    <label key={g.id}
                      className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors ${linkGuardId === g.id ? 'bg-gray-900 text-white' : 'hover:bg-gray-50'}`}>
                      <input type="radio" name="link_guard" className="w-4 h-4 accent-gray-900"
                        checked={linkGuardId === g.id} onChange={() => setLinkGuardId(g.id)} />
                      <div>
                        <p className={`text-sm font-medium ${linkGuardId === g.id ? 'text-white' : 'text-gray-900'}`}>{g.full_name}</p>
                        {g.licence_number && <p className={`text-xs font-mono ${linkGuardId === g.id ? 'text-gray-300' : 'text-gray-400'}`}>Lic # {g.licence_number}</p>}
                      </div>
                    </label>
                  ))}
                {!guards.some(g => g.licence_number === linkEntry.lic_number && (!linkSearch || g.full_name?.toLowerCase().includes(linkSearch.toLowerCase()) || g.licence_number?.includes(linkSearch))) && (
                  <p className="text-center py-6 text-sm text-gray-600">No match. Verify this licence in the Guards directory and refresh payroll.</p>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-2 border-t border-gray-100">
              <button className="btn-secondary" onClick={() => setLinkEntry(null)}>Cancel</button>
              <button className="btn-primary flex items-center gap-2" disabled={!linkGuardId || linkSaving} onClick={handleLink}>
                <Link2 size={15} /> {linkSaving ? 'Linking…' : 'Link to this guard'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {modal === 'entry' && (
        <Modal title={editing ? 'Edit Payroll Entry' : 'Add Payroll Entry'} onClose={() => { if (!saving) setModal(null); }} size="lg">
          <form aria-label="Payroll entry" onSubmit={handleSave} className="space-y-5">
            {error && <p role="alert" className="text-red-800 text-sm bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}

            {editing?.line_items?.length > 0 && (
              <section aria-label="Timeclock hours" className="rounded-xl bg-gray-50 border border-gray-200 p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-semibold">{totalHours(editing).toFixed(2)} saved hours · {editing.line_items.length} time entries</h3>
                    <p className="text-gray-600 text-xs mt-1">{editing.time_zone} · Overtime after {editing.overtime_threshold} hours</p>
                  </div>
                  {!locked(editing) && <button type="button" className="btn-secondary" onClick={refreshHours} disabled={saving}>
                    Refresh hours
                  </button>}
                </div>
                <details className="mt-3">
                  <summary className="cursor-pointer text-gray-700">Review time entries</summary>
                  <ul className="max-h-44 overflow-auto mt-2 divide-y divide-gray-200">
                    {editing.line_items.map((item, index) => (
                      <li key={index} className="flex justify-between py-2">
                        <span>{format(parseISO(item.date), 'EEE, MMM d, yyyy')}</span>
                        <span className="tabular-nums">{item.hours.toFixed(2)}h</span>
                      </li>
                    ))}
                  </ul>
                </details>
                {refreshed && <p role="status" className="text-emerald-800 mt-2">{refreshed}</p>}
              </section>
            )}
            <fieldset disabled={Boolean(locked(editing)) || saving} className="space-y-4">
            {/* Guard */}
            <div>
              <label className="label">Guard</label>
              <select className="input" disabled={Boolean(editing?.line_items?.length)} aria-label="Guard" value={form.user_id} onChange={f('user_id')} required>
                <option value="">— Select guard —</option>
                {guards.map(g => <option key={g.id} value={g.id}>{g.full_name}</option>)}
              </select>
            </div>

            {/* Period */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div><FloatingLabelInput label="Period Start" type="date" disabled={Boolean(editing?.line_items?.length)} aria-label="Period Start" value={form.period_start} onChange={f('period_start')} required /></div>
              <div><FloatingLabelInput label="Period End" type="date" disabled={Boolean(editing?.line_items?.length)} aria-label="Period End" value={form.period_end} onChange={f('period_end')} required /></div>
              <div><FloatingLabelInput label="Pay Date" type="date" aria-label="Pay Date" value={form.pay_date} onChange={f('pay_date')} /></div>
            </div>

            {/* Hours & Rate */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div><FloatingLabelInput label="Hours Worked" type="number" step="0.01" min="0" aria-label="Hours Worked" value={form.hours_regular} onChange={f('hours_regular')} required /></div>
              <div><FloatingLabelInput label="Overtime Hours" type="number" step="0.01" min="0" aria-label="Overtime Hours" value={form.hours_overtime} onChange={f('hours_overtime')} /></div>
              <div><FloatingLabelInput label="Hourly Rate ($)" type="number" step="0.01" min="0.01" max="1000" aria-label="Hourly Rate" value={form.pay_rate} onChange={f('pay_rate')} required /></div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <FloatingLabelInput label="Withholding (%)" type="number" min="0" max="100" step="0.01" required value={form.tax_percent} onChange={f('tax_percent')} />
              <FloatingLabelInput label="Overtime multiplier" type="number" min="1" max="10" step="0.01" required value={form.overtime_multiplier} onChange={f('overtime_multiplier')} />
            </div>
            {/* Deductions */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="label mb-0">Deductions</label>
                <button type="button" onClick={addDeduction}
                  className="flex items-center gap-1 text-xs font-medium text-gray-600 hover:text-gray-900 bg-gray-100 hover:bg-gray-200 rounded-lg px-2.5 py-1.5 transition-colors">
                  <Plus size={12} /> Add deduction
                </button>
              </div>
              {form.deductions.length === 0 && (
                <p className="text-xs text-gray-400 py-1">No deductions — click "Add deduction" to include one.</p>
              )}
              <div className="space-y-2">
                {form.deductions.map((d, i) => (
                  <div key={i} className="flex gap-2 items-center">
                    <input
                      type="text" placeholder="Label (e.g. CPP, EI, Uniform)"
                      className="input flex-1 text-sm" value={d.label}
                      onChange={e => updateDeduction(i, 'label', e.target.value)} required />
                    <div className="relative w-32 flex-shrink-0">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">$</span>
                      <input
                        type="number" step="0.01" min="0" placeholder="0.00"
                        className="input pl-6 text-sm" value={d.amount}
                        onChange={e => updateDeduction(i, 'amount', e.target.value)} required />
                    </div>
                    <button type="button" onClick={() => removeDeduction(i)}
                      className="text-gray-300 hover:text-red-500 transition-colors flex-shrink-0">
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            </fieldset>
            {editing?.status === 'approved' && <p className="text-sm">Save as Under Review to unlock the amounts for correction.</p>}
            {/* Paid via & Status */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="payroll-via">Paid Via</label>
                <select className="input" id="payroll-via" value={form.paid_via} onChange={f('paid_via')}>
                  {PAID_VIA_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Status</label>
                <select aria-label="Payroll status" className="input" value={form.status} onChange={f('status')}>
                  {statusOptions(editing).map(s => (
                    <option key={s} value={s}>{s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}</option>
                  ))}
                </select>
              </div>
            </div>

            <PayrollOverlap key={reviewKey} matches={matches} />

            {/* Notes */}
            <div><label className="label" htmlFor="payroll-notes">Notes</label><textarea id="payroll-notes" disabled={locked(editing)} className="input resize-none" rows={2} value={form.notes} onChange={f('notes')} /></div>

            {/* Audit trail comments (feature) */}
            {features.comments && (
              <div>
                <label className="label flex items-center gap-1.5"><MessageSquare size={13} className="text-teal-600" /> Approval Comments</label>
                {/* Existing comments */}
                {(form.comments || []).length > 0 && (
                  <div className="space-y-2 mb-3 max-h-40 overflow-y-auto">
                    {(form.comments || []).map((c, i) => (
                      <div key={i} className="bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                        <div className="flex items-center justify-between text-xs text-gray-400 mb-0.5">
                          <span className="font-semibold text-gray-600">{c.author || 'Manager'}</span>
                          <span>{c.at ? format(parseISO(c.at), 'MMM d, h:mm a') : ''}</span>
                        </div>
                        <p className="text-sm text-gray-800">{c.text}</p>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex gap-2">
                  <input
                    type="text" placeholder="Add a comment (e.g. Approved — pending bank confirmation)…"
                    className="input text-sm flex-1" value={newComment}
                    onChange={e => setNewComment(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && newComment.trim()) {
                        e.preventDefault();
                        const comment = { text: newComment.trim(), at: new Date().toISOString(), author: 'Manager' };
                        setForm(p => ({ ...p, comments: [...(p.comments || []), comment] }));
                        setNewComment('');
                      }
                    }}
                  />
                  <button type="button"
                    onClick={() => {
                      if (!newComment.trim()) return;
                      const comment = { text: newComment.trim(), at: new Date().toISOString(), author: 'Manager' };
                      setForm(p => ({ ...p, comments: [...(p.comments || []), comment] }));
                      setNewComment('');
                    }}
                    className="btn-primary px-3 text-sm">Add</button>
                </div>
              </div>
            )}

            {/* Pay summary */}
            {form.hours_regular && form.pay_rate && (
              <div className="bg-gray-50 border border-gray-200 rounded-xl overflow-hidden">
                {(() => {
                  const { gross, tax, totalDed, net } = preview(form);
                  return (
                    <div className="divide-y divide-gray-200">
                      <div className="flex items-center justify-between px-4 py-2.5">
                        <span className="text-gray-500 text-xs font-semibold uppercase tracking-wider">Gross Pay</span>
                        <span className="text-gray-700 font-semibold">${gross.toFixed(2)}</span>
                      </div>
                      {tax > 0 && <div className="flex justify-between px-4 py-2.5 text-sm"><span>Withholding</span><span>−${tax.toFixed(2)}</span></div>}
                      {totalDed > 0 && (
                        <div className="flex items-center justify-between px-4 py-2.5">
                          <span className="text-gray-500 text-xs font-semibold uppercase tracking-wider">Total Deductions</span>
                          <span className="text-red-600 font-semibold">−${totalDed.toFixed(2)}</span>
                        </div>
                      )}
                      <div className="flex items-center justify-between px-4 py-3 bg-gray-900">
                        <span className="text-gray-300 text-xs font-bold uppercase tracking-wider">Net Pay</span>
                        <span className="text-white font-bold text-xl">${net.toFixed(2)}</span>
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            <div className="flex justify-end gap-3 pt-4 border-t border-gray-100">
              <button type="button" className="btn-secondary" disabled={saving} onClick={() => setModal(null)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save Entry'}</button>
            </div>
          </form>
        </Modal>
      )}

      {/* ── Import Timesheet Modal ── */}
      {importStage === 'upload' && (
        <Modal title="Import Client Timesheet" onClose={closeImport}>
          <form onSubmit={handleParseTimesheet} className="space-y-5">
            {importError && <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-lg px-3 py-2">{importError}</p>}

            {/* File drop zone */}
            <div>
              <label className="label">Timesheet file (.xlsx or .xls)</label>
              <p className="text-xs text-gray-600 mb-2">Use Main Sheet, Sheet1 or a single tab. Put Name, Licence, Date and Project in A–D, shift hours in H. Use Excel dates or YYYY-MM-DD. Maximum 10 MB.</p>
              <label className={`flex flex-col items-center justify-center gap-3 border-2 border-dashed rounded-xl p-8 cursor-pointer transition-colors ${importFile ? 'border-green-400 bg-green-50' : 'border-gray-200 hover:border-gray-400 bg-gray-50'}`}>
                <input type="file" accept=".xlsx,.xls" className="hidden" required={!importFile} aria-label="Timesheet file"
                  onChange={e => setImportFile(e.target.files[0] || null)} />
                {importFile ? (
                  <>
                    <FileSpreadsheet size={32} className="text-green-600" />
                    <div className="text-center">
                      <p className="font-semibold text-gray-900 text-sm">{importFile.name}</p>
                      <p className="text-xs text-gray-500 mt-0.5">{(importFile.size / 1024).toFixed(0)} KB — click to change</p>
                    </div>
                  </>
                ) : (
                  <>
                    <Upload size={32} className="text-gray-400" />
                    <div className="text-center">
                      <p className="font-semibold text-gray-700 text-sm">Click to select file</p>
                      <p className="text-xs text-gray-400 mt-0.5">Supports .xlsx and .xls</p>
                    </div>
                  </>
                )}
              </label>
            </div>

            {/* Optional date range filter */}
            <div>
              <label className="label">Filter by Pay Period <span className="font-normal text-gray-400">(optional — leave blank to import all dates)</span></label>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">From date</label>
                  <input type="date" className="input" value={importFromDate} onChange={e => setImportFromDate(e.target.value)} />
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">To date</label>
                  <input type="date" className="input" value={importToDate} onChange={e => setImportToDate(e.target.value)} />
                </div>
              </div>
            </div>

            {/* Default pay rate */}
            <div>
              <label className="label">Default Pay Rate ($ / hr)</label>
              <div className="relative w-48">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">$</span>
                <input type="number" step="0.01" min="0.01" max="1000" className="input pl-6" aria-label="Default pay rate" value={importDefaultRate}
                  onChange={e => setImportDefaultRate(e.target.value)} required />
              </div>
              <p className="text-xs text-gray-400 mt-1">You can override per-guard in the next step.</p>
            </div>

            {/* Timesheet Settings */}
            <div className="border border-gray-200 rounded-xl overflow-hidden">
              <button type="button"
                onClick={() => setTsSettingsOpen(p => !p)}
                className="w-full flex items-center justify-between px-4 py-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 transition-colors">
                <span className="flex items-center gap-2"><Settings2 size={15} /> Timesheet Settings — visible columns</span>
                {tsSettingsOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>
              {tsSettingsOpen && (
                <div className="px-4 pb-4 pt-1 border-t border-gray-100 grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {TS_COLS.map(col => (
                    <label key={col.key} className="flex items-center gap-2 cursor-pointer select-none text-sm text-gray-700">
                      <ToggleSwitch size="sm" label={col.label} isActive={!!tsSettings[col.key]} onChange={() => toggleTsCol(col.key)} />
                      {col.label}
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-3 pt-4 border-t border-gray-100">
              <button type="button" className="btn-secondary" onClick={closeImport}>Cancel</button>
              <button type="submit" className="btn-primary flex items-center gap-2" disabled={importParsing || !importFile}>
                {importParsing ? 'Parsing…' : <><Search size={15} /> Parse & Preview</>}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {importStage === 'preview' && importPreview && (() => {
        const filtered = importRows.filter(r =>
          !importSearch || r.guard_name.toLowerCase().includes(importSearch.toLowerCase()) || r.lic_number.includes(importSearch)
        );
        const selectedCount = importRows.filter(r => r.included).length;
        const selectedHours = importRows.filter(r => r.included).reduce((s, r) => s + r.total_hours, 0);
        const selected = importRows.filter(r => r.included);
        const invalidRate = selected.some(row => importGrossCents(row) == null);
        const selectedGross = selected.reduce((s, row) => s + (importGrossCents(row) ?? 0), 0) / 100;
        return (
          <Modal title="Import Preview" onClose={closeImport} size="xl">
            {importError && <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-4">{importError}</p>}
            <p className="text-sm mb-3">Preview expires in 30 minutes. {importPreview.outside_period} rows outside the date range. Drafts start with regular hours only. Review overtime and withholding before approval.</p>
            {importPreview.issues.length > 0 && <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
              <strong>{importPreview.issues.length} excluded rows</strong>
              <ul className="max-h-36 overflow-auto my-2">
                {importPreview.issues.map(issue => <li key={issue.row}>Row {issue.row} — {issue.reason}</li>)}
              </ul>
              {importRows.length ? <label><input type="checkbox" checked={acceptExclusions} onChange={e => setAcceptExclusions(e.target.checked)} /> I reviewed the exclusions and want to import only the remaining shifts.</label>
                : <p>No valid shifts. Correct the workbook and upload it again.</p>}
            </div>}

            {/* Summary bar */}
            <div className="grid grid-cols-4 gap-3 mb-4">
              {[
                { label: 'Guards found',    value: importPreview.total_guards },
                { label: 'Total shifts',    value: importPreview.total_shifts },
                { label: 'Total hours',     value: `${importPreview.total_hours.toFixed(2)}h` },
                { label: 'Matched to DB',   value: `${importPreview.matched_guards} / ${importPreview.total_guards}` },
              ].map(s => (
                <div key={s.label} className="bg-gray-50 border border-gray-100 rounded-xl px-4 py-3 text-center">
                  <p className="text-xs text-gray-400 font-medium uppercase tracking-wider mb-0.5">{s.label}</p>
                  <p className="text-gray-900 font-bold text-lg">{s.value}</p>
                </div>
              ))}
            </div>

            {/* Controls row */}
            <div className="flex flex-wrap gap-2 items-center mb-3">
              <div className="relative flex-1 min-w-48">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input placeholder="Search by name or licence #…" className="input pl-8 py-1.5 text-sm"
                  value={importSearch} onChange={e => setImportSearch(e.target.value)} />
              </div>
              <button onClick={() => toggleAllImport(true)} className="text-xs px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium transition-colors">Select all</button>
              <button onClick={() => toggleAllImport(false)} className="text-xs px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium transition-colors">Deselect all</button>
              <button onClick={toggleMatchedImport} className="text-xs px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 font-medium transition-colors">Matched only</button>
              <div className="flex items-center gap-1.5 ml-auto">
                <span className="text-xs text-gray-500">Set all rates:</span>
                <div className="relative w-28">
                  <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">$</span>
                  <input type="number" step="0.01" min="0" placeholder="rate" className="input pl-5 py-1.5 text-sm w-full"
                    value={importGlobalRate} onChange={e => setImportGlobalRate(e.target.value)} />
                </div>
                <button type="button" className="btn-secondary" disabled={!importGlobalRate} onClick={() => applyGlobalRate(importGlobalRate)}>Apply to all</button>
              </div>
            </div>

            {/* Preview table */}
            <div className="border border-gray-200 rounded-xl overflow-hidden mb-4">
              <div className="max-h-80 overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 border-b border-gray-200 sticky top-0 z-10">
                    <tr>
                      <th className="table-head w-8 text-center">✓</th>
                      {tsSettings.guard_name && <th className="table-head">Guard Name</th>}
                      {tsSettings.lic        && <th className="table-head">Lic #</th>}
                      {tsSettings.status     && <th className="table-head text-center">Status</th>}
                      {tsSettings.shifts     && <th className="table-head text-right">Shifts</th>}
                      {tsSettings.hours      && <th className="table-head text-right">Hours</th>}
                      {tsSettings.period     && <th className="table-head">Period</th>}
                      {tsSettings.projects   && <th className="table-head">Projects</th>}
                      {tsSettings.rate       && <th className="table-head text-right">Rate ($/hr)</th>}
                      {tsSettings.gross      && <th className="table-head text-right">Est. Gross</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filtered.map(row => {
                      const realIdx = importRows.findIndex(r => r.lic_number === row.lic_number);
                      const gross = importGrossCents(row);
                      return (
                        <tr key={row.lic_number} className={`transition-colors ${row.included ? 'hover:bg-gray-50' : 'opacity-40 bg-gray-50'}`}>
                          <td className="table-cell text-center">
                            <input type="checkbox" className="w-4 h-4 accent-gray-900 cursor-pointer"
                              checked={row.included} onChange={e => updateImportRow(realIdx, 'included', e.target.checked)} />
                          </td>
                          {tsSettings.guard_name && <td className="table-cell font-medium text-gray-900">{row.guard_name}</td>}
                          {tsSettings.lic        && <td className="table-cell font-mono text-gray-500 text-xs">{row.lic_number}</td>}
                          {tsSettings.status     && (
                            <td className="table-cell text-center">
                              {row.matched ? (
                                <span className="inline-flex items-center gap-1 text-xs text-green-700 bg-green-50 border border-green-200 rounded-full px-2 py-0.5">
                                  <CheckCircle2 size={11} /> {row.matched_name}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5">
                                  <Users size={11} /> Unlinked
                                </span>
                              )}
                            </td>
                          )}
                          {tsSettings.shifts   && <td className="table-cell text-right text-gray-600">{row.shift_count}</td>}
                          {tsSettings.hours    && <td className="table-cell text-right font-mono">{row.total_hours.toFixed(2)}h</td>}
                          {tsSettings.period   && (
                            <td className="table-cell text-xs text-gray-500">
                              {row.period_start} → {row.period_end}
                            </td>
                          )}
                          {tsSettings.projects && (
                            <td className="table-cell text-xs text-gray-500">{(row.projects || []).slice(0, 3).join(', ') || '—'}</td>
                          )}
                          {tsSettings.rate && (
                            <td className="table-cell text-right">
                              <div className="relative w-24 ml-auto">
                                <span className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400 text-xs">$</span>
                                <input type="number" step="0.01" min="0.01" max="1000" aria-label={`Rate for ${row.guard_name}`}
                                  className="input pl-4 py-1 text-xs text-right w-full font-mono"
                                  value={row.pay_rate}
                                  onChange={e => updateImportRow(realIdx, 'pay_rate', e.target.value)} />
                              </div>
                            </td>
                          )}
                          {tsSettings.gross && <td className="table-cell text-right font-semibold text-gray-900">{gross == null ? 'Check rate' : '$' + (gross / 100).toFixed(2)}</td>}
                        </tr>
                      );
                    })}
                    {filtered.length === 0 && (
                      <tr><td colSpan={1 + Object.values(tsSettings).filter(Boolean).length} className="text-center py-8 text-gray-400 text-sm">No guards match your search.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Footer summary + action */}
            {invalidRate && <p role="alert">Check selected rates. Use $0.01–$1,000 with at most two decimals.</p>}
            {selectedCount > 500 && <p role="alert">Select at most 500 guards per batch.</p>}
            <div className="bg-gray-900 rounded-xl px-5 py-4 flex items-center justify-between gap-4">
              <div className="flex gap-6">
                <div>
                  <p className="text-gray-400 text-xs uppercase tracking-wider">Selected</p>
                  <p className="text-white font-bold">{selectedCount} guard{selectedCount !== 1 ? 's' : ''}</p>
                </div>
                <div>
                  <p className="text-gray-400 text-xs uppercase tracking-wider">Total Hours</p>
                  <p className="text-white font-bold">{selectedHours.toFixed(2)}h</p>
                </div>
                <div>
                  <p className="text-gray-400 text-xs uppercase tracking-wider">Total Gross</p>
                  <p className="text-white font-bold">{invalidRate ? '—' : '$' + selectedGross.toFixed(2)}</p>
                </div>
              </div>
              <div className="flex gap-3">
                <button className="px-4 py-2 rounded-lg border border-gray-600 text-gray-300 hover:text-white text-sm font-medium transition-colors"
                  disabled={importCreating} onClick={() => setImportStage('upload')}>← Back</button>
                <button
                  onClick={handleBulkCreate}
                  disabled={importCreating || selectedCount === 0 || selectedCount > 500 || invalidRate || (importPreview.issues.length > 0 && !acceptExclusions)}
                  className="px-5 py-2 rounded-lg bg-white text-gray-900 text-sm font-bold hover:bg-gray-100 transition-colors disabled:opacity-50">
                  {importCreating ? 'Creating…' : `Create ${selectedCount} Payroll Record${selectedCount !== 1 ? 's' : ''}`}
                </button>
              </div>
            </div>
          </Modal>
        );
      })()}

      {importStage === 'done' && (
        <Modal title="Import Complete" onClose={closeImport}>
          <div className="text-center py-6 space-y-4">
            <div className="w-16 h-16 rounded-full bg-green-100 flex items-center justify-center mx-auto">
              <CheckCircle2 size={36} className="text-green-600" />
            </div>
            <div>
              <p className="text-gray-900 font-bold text-xl">{importResult?.created ?? 0} payroll {importResult?.created === 1 ? 'record' : 'records'} created</p>
              <p className="text-gray-500 text-sm mt-1">All entries are in <strong>Submitted</strong> status — review and approve as needed.</p>
            </div>
            <button className="btn-primary mt-4" onClick={closeImport}>Done</button>
          </div>
        </Modal>
      )}

      {calcModal && (() => {
        const filteredCalcGuards = guards.filter(g =>
          !calcGuardSearch || g.full_name?.toLowerCase().includes(calcGuardSearch.toLowerCase())
        );
        const selectedGuard = guards.find(g => g.id === calcGuardId);
        return (
          <Modal title="Calculate Payroll" onClose={() => setCalcModal(false)}>
            <form onSubmit={handleCalculate} className="space-y-4">
              {error && <p role="alert" className="whitespace-pre-line text-red-600 text-sm bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}

              {/* Mode toggle */}
              <div>
                <label className="label">Scope</label>
                <div className="flex rounded-xl border border-gray-200 overflow-hidden">
                  {[['all', 'All Guards'], ['single', 'Single Guard']].map(([val, label]) => (
                    <button key={val} type="button"
                      onClick={() => { setCalcMode(val); setCalcGuardId(''); setCalcGuardSearch(''); }}
                      className={`flex-1 py-2 text-sm font-medium transition-colors ${calcMode === val ? 'bg-gray-900 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}>
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-gray-400 mt-1.5">
                  {calcMode === 'all'
                    ? 'Calculates a payroll entry for every guard from their timeclock records.'
                    : 'Search for one guard and calculate their payroll for the period.'}
                </p>
              </div>

              {/* Single-guard search */}
              {calcMode === 'single' && (
                <div className="relative">
                  <label className="label">Guard</label>
                  {selectedGuard ? (
                    <div className="flex items-center justify-between border border-gray-200 rounded-xl px-4 py-2.5 bg-gray-50">
                      <span className="text-gray-900 font-medium text-sm">{selectedGuard.full_name}</span>
                      <button type="button" onClick={() => { setCalcGuardId(''); setCalcGuardSearch(''); }}
                        className="text-gray-400 hover:text-gray-700 text-xs underline">Change</button>
                    </div>
                  ) : (
                    <div className="relative">
                      <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                      <input
                        type="text"
                        placeholder="Search guard by name…"
                        className="input pl-8"
                        value={calcGuardSearch}
                        onChange={e => setCalcGuardSearch(e.target.value)}
                        autoComplete="off"
                      />
                      {calcGuardSearch && (
                        <div className="absolute z-20 left-0 right-0 top-full mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-48 overflow-y-auto">
                          {filteredCalcGuards.length === 0
                            ? <p className="px-4 py-3 text-sm text-gray-400">No guards found</p>
                            : filteredCalcGuards.map(g => (
                              <button key={g.id} type="button"
                                onClick={() => { setCalcGuardId(g.id); setCalcGuardSearch(''); }}
                                className="w-full text-left px-4 py-2.5 text-sm text-gray-800 hover:bg-gray-50 transition-colors border-b border-gray-100 last:border-0">
                                {g.full_name}
                              </button>
                            ))
                          }
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Period + rate */}
              <div className="grid grid-cols-2 gap-4">
                <div><FloatingLabelInput label="Period Start" type="date" value={calcForm.period_start} onChange={fc('period_start')} required /></div>
                <div><FloatingLabelInput label="Period End" type="date" value={calcForm.period_end} onChange={fc('period_end')} required /></div>
                <div><label className="label">Pay Date <span className="text-gray-400 font-normal">(optional)</span></label><input type="date" className="input" value={calcForm.pay_date} onChange={fc('pay_date')} /></div>
                <div>
                  <label className="label">Hourly Rate ($)</label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">$</span>
                    <input type="number" step="0.01" min="0.01" className="input pl-6" value={calcForm.hourly_rate} onChange={fc('hourly_rate')} required />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <FloatingLabelInput label="Withholding (%)" type="number" min="0" max="100" step="0.01" required value={calcForm.tax_percent} onChange={fc('tax_percent')} />
                <FloatingLabelInput label="Overtime after (hours per period)" type="number" min="0" max="1000" step="0.01" required value={calcForm.overtime_threshold} onChange={fc('overtime_threshold')} />
                <FloatingLabelInput label="Overtime multiplier" type="number" min="1" max="10" step="0.01" required value={calcForm.overtime_multiplier} onChange={fc('overtime_multiplier')} />
              </div>
              <p className="text-xs text-gray-600">Includes completed shifts by clock-in date in {Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'}. Enter your approved rates for the full period.</p>

              {/* Progress bar when running all-guards */}
              {calcProgress && (
                <div className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 space-y-2">
                  <div className="flex justify-between text-xs text-gray-600 font-medium">
                    <span>Processing guards…</span>
                    <span>{calcProgress.done} / {calcProgress.total}</span>
                  </div>
                  <div className="w-full bg-gray-200 rounded-full h-2">
                    <div className="bg-blue-600 h-2 rounded-full transition-all duration-200"
                      style={{ width: `${(calcProgress.done / calcProgress.total) * 100}%` }} />
                  </div>
                  {calcProgress.errors > 0 && (
                    <p className="text-xs text-amber-600">{calcProgress.errors} guard{calcProgress.errors !== 1 ? 's' : ''} could not be calculated</p>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-3 pt-4 border-t border-gray-100 mt-2">
                <button type="button" className="btn-secondary" onClick={() => setCalcModal(false)}>Cancel</button>
                <button type="submit" className="btn-primary bg-blue-600 hover:bg-blue-700" disabled={saving}>
                  {saving ? (calcMode === 'all' ? 'Calculating…' : 'Calculating…') : 'Calculate Run'}
                </button>
              </div>
            </form>
          </Modal>
        );
      })()}

      {/* ── Feature Panel ── */}
      {featurePanelOpen && (
        <PayrollFeaturePanel
          features={features}
          onToggle={toggleFeature}
          onClose={() => setFeaturePanelOpen(false)}
        />
      )}

      {/* ── Entry detail drawer ── */}
      {detailEntry && (() => {
        const de = detailEntry;
        const guard = guardMap[de.user_id];
        const guardName = guard?.full_name || de.guard_name_import || '—';
        const initials = guardName.split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
        const hrs  = de.hours_regular ?? de.hours_worked ?? 0;
        const otHrs = de.hours_overtime ?? 0;
        const rate = de.pay_rate ?? de.hourly_rate ?? 0;
        const regGross = de.regular_pay ?? hrs * rate;
        const otGross  = de.overtime_pay ?? otHrs * rate * (de.overtime_multiplier ?? 1.5);
        const gross = de.gross ?? de.gross_pay ?? (regGross + otGross);
        const deductions = de.deductions || [];
        const totalDed = de.total_deductions ?? deductions.reduce((s, d) => s + (d.amount || 0), 0);
        const net = de.net ?? (gross - totalDed - (de.tax_withheld ?? 0));
        const isUnlinked = de.user_id?.startsWith('ext:');

        // Parse projects from notes if not stored separately
        const projectsFromNotes = de.notes
          ? de.notes.replace(/^Imported from timesheet\s*·?\s*\d+\s*shifts?\s*·?\s*/i, '').replace(/·\s*$/, '').trim()
          : '';

        const STATUS_COLOURS = {
          submitted:    'text-yellow-700',
          under_review: 'text-purple-600',
          approved:     'text-green-600',
          released:     'text-indigo-700',
          paid:         'text-emerald-700',
          cancelled:    'text-gray-400',
        };
        const statusColour = STATUS_COLOURS[de.status] || 'text-gray-500';

        return (
          <PayrollDrawer onClose={() => setDetailEntry(null)}>
              {/* Header */}
              <div className="flex items-start gap-4 px-6 pt-6 pb-5 border-b border-gray-100">
                <div className="w-12 h-12 rounded-full bg-gray-900 flex items-center justify-center text-white font-bold text-lg flex-shrink-0">
                  {initials}
                </div>
                <div className="flex-1 min-w-0">
                  <h2 className="text-lg font-bold text-gray-900 truncate">{guardName}</h2>
                  <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                    {de.lic_number && <span className="text-xs text-gray-400 font-mono">Lic # {de.lic_number}</span>}
                    {isUnlinked && <span className="text-xs text-orange-500 flex items-center gap-1"><UserX size={11} /> No profile</span>}
                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${statusColour}`}>
                      {de.status?.replace('_', ' ')}
                    </span>
                  </div>
                </div>
                <button aria-label="Close payroll details" onClick={() => setDetailEntry(null)}
                  className="grid size-9 place-items-center rounded-full text-gray-600 hover:bg-gray-100">
                  <X size={20} />
                </button>
              </div>

              {/* Scrollable body */}
              <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">

                {/* Period */}
                <div>
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">Period</p>
                  <div className="flex items-center gap-3 text-sm text-gray-700">
                    <span>{de.period_start ? format(parseISO(de.period_start), 'MMM d, yyyy') : '—'}</span>
                    <span className="text-gray-300">→</span>
                    <span>{de.period_end   ? format(parseISO(de.period_end),   'MMM d, yyyy') : '—'}</span>
                  </div>
                  {de.pay_date && (
                    <p className="text-xs text-gray-400 mt-1">
                      Pay date: {format(parseISO(de.pay_date), 'MMM d, yyyy')}
                    </p>
                  )}
                </div>

                {/* Shift dates (timesheet imports) */}
                {de.shift_dates?.length > 0 && (
                  <div>
                    <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">
                      Shifts from timesheet — {de.shift_dates.length} shift{de.shift_dates.length !== 1 ? 's' : ''}
                    </p>
                    <div className="border border-gray-100 rounded-xl overflow-hidden">
                      {de.shift_dates.map((d, i) => (
                        <div key={i} className={`flex items-center justify-between px-4 py-2.5 text-sm ${i % 2 === 0 ? 'bg-white' : 'bg-gray-50/50'}`}>
                          <div className="flex items-center gap-3">
                            <div className="w-7 h-7 rounded-full bg-gray-100 flex items-center justify-center">
                              <span className="text-xs font-semibold text-gray-500">{i + 1}</span>
                            </div>
                            <span className="text-gray-800 font-medium">
                              {format(parseISO(d), 'EEE, MMM d yyyy')}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                    {projectsFromNotes && (
                      <p className="text-xs text-gray-400 mt-2 flex items-center gap-1">
                        <span className="font-medium text-gray-500">Projects:</span> {projectsFromNotes}
                      </p>
                    )}
                  </div>
                )}

                {/* If no shift_dates but has shift_count from notes */}
                {!de.shift_dates?.length && de.notes?.includes('shift') && (
                  <div>
                    <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">Timesheet summary</p>
                    <p className="text-sm text-gray-600 bg-gray-50 rounded-xl px-4 py-3">{de.notes}</p>
                  </div>
                )}

                {/* Pay breakdown */}
                <div>
                  <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">Pay breakdown</p>
                  <div className="border border-gray-100 rounded-xl overflow-hidden text-sm">
                    {/* Regular */}
                    <div className="flex items-center justify-between px-4 py-3 border-b border-gray-50">
                      <span className="text-gray-600">Regular hours</span>
                      <div className="text-right">
                        <span className="text-gray-400 text-xs mr-2">{hrs.toFixed(2)}h × ${rate.toFixed(2)}/hr</span>
                        <span className="text-gray-900 font-medium">${regGross.toFixed(2)}</span>
                      </div>
                    </div>
                    {/* Overtime */}
                    {otHrs > 0 && (
                      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-50">
                        <span className="text-gray-600">Overtime hours</span>
                        <div className="text-right">
                          <span className="text-gray-400 text-xs mr-2">{otHrs.toFixed(2)}h × ${(rate * (de.overtime_multiplier ?? 1.5)).toFixed(2)}/hr</span>
                          <span className="text-gray-900 font-medium">${otGross.toFixed(2)}</span>
                        </div>
                      </div>
                    )}
                    {/* Gross */}
                    <div className="flex items-center justify-between px-4 py-3 bg-gray-50 border-b border-gray-100">
                      <span className="text-gray-700 font-medium">Gross pay</span>
                      <span className="text-gray-900 font-semibold">${gross.toFixed(2)}</span>
                    </div>
                    {/* Deductions */}
                    {deductions.length > 0 ? deductions.map((d, i) => (
                      <div key={i} className="flex items-center justify-between px-4 py-3 border-b border-gray-50">
                        <span className="text-gray-500">{d.label || 'Deduction'}</span>
                        <span className="text-red-500 font-medium">−${(d.amount || 0).toFixed(2)}</span>
                      </div>
                    )) : totalDed > 0 ? (
                      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-50">
                        <span className="text-gray-500">Deductions</span>
                        <span className="text-red-500 font-medium">−${totalDed.toFixed(2)}</span>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-50">
                        <span className="text-gray-500 text-xs">{de.tax_withheld ? "No other deductions" : "No deductions"}</span>
                        <span className="text-gray-300 text-xs">—</span>
                      </div>
                    )}
                    {(de.tax_withheld ?? 0) > 0 && <div className="flex justify-between px-4 py-3"><span>Withholding</span><span>−${de.tax_withheld.toFixed(2)}</span></div>}
                    {/* Net */}
                    <div className="flex items-center justify-between px-4 py-3.5 bg-gray-900">
                      <span className="text-white font-semibold">Net pay</span>
                      <span className="text-white font-bold text-base">${net.toFixed(2)}</span>
                    </div>
                  </div>
                </div>

                <PayrollReviews history={de.history} />
                {/* Notes */}
                {de.notes && !de.notes.includes('Imported from timesheet') && (
                  <div>
                    <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-2">Notes</p>
                    <p className="text-sm text-gray-600 bg-gray-50 rounded-xl px-4 py-3 leading-relaxed">{de.notes}</p>
                  </div>
                )}
              </div>

              {/* Footer actions */}
              <div className="px-6 py-4 border-t border-gray-100 flex flex-wrap items-center gap-3">
                {canChange(de) && <button onClick={() => { setDetailEntry(null); openEdit(de); }}
                  className="flex-1 flex items-center justify-center gap-2 btn-secondary text-sm">
                  <Edit2 size={14} /> Edit entry
                </button>}
                {isUnlinked && (
                  <button onClick={() => { setDetailEntry(null); openLink(de); }}
                    className="flex-1 flex items-center justify-center gap-2 text-sm px-4 py-2 rounded-lg border border-orange-200 text-orange-700 bg-orange-50 hover:bg-orange-100 transition-colors font-medium">
                    <Link2 size={14} /> Link to guard
                  </button>
                )}
              </div>
          </PayrollDrawer>
        );
      })()}
    </div>
  );
}

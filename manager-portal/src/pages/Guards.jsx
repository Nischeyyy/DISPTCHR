import LoadingState from "../components/ui/loading-state";
import FloatingLabelInput from "@/components/ui/floating-label-input";
import { lazy, Suspense, useRef, useState } from 'react';
import { api } from '../api/client.js';
import { useRosterPage } from '../hooks/useRosterPage.js';
import RosterPages from '../components/RosterPages.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Modal from '../components/Modal.jsx';
import Badge from '../components/Badge.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadFailure from '../components/LoadFailure.jsx';
import { Users, Plus, Search, Edit2, Eye, FileText, CheckCircle, Clock, AlertCircle, ExternalLink } from 'lucide-react';
import { format } from 'date-fns';

const EMPTY_FORM = {
  full_name: '', email: '', password: '', phone: '', employee_number: '',
  licence_number: '', licence_expiry: '', employment_status: 'active',
  certifications: [],
};

const DOC_TYPE_LABELS = {
  security_licence: 'Security Licence',
  driver_licence: "Driver's Licence",
  photo_id: 'Government Photo ID',
  cpr: 'CPR Certificate',
  first_aid: 'First Aid Certificate',
  whmis: 'WHMIS',
  smart_serve: 'Smart Serve',
  drivers_licence: "Driver's Licence",
  passport: 'Passport',
  void_cheque: 'Void Cheque',
  sin_card: 'SIN Card',
  other: 'Other',
};

const GuardOnboarding = lazy(() => import('../components/GuardOnboarding.jsx'));

function DocumentCard({ doc }) {
  const type = doc.type || doc.document_type;
  const label = doc.name || (Object.hasOwn(DOC_TYPE_LABELS, type) && DOC_TYPE_LABELS[type]) || type || 'Document';
  const uploaded = new Date(doc.created_at || doc.uploaded_at);
  const filename = /^\/(?:api\/files|uploads)\/attachments\/([\w-][\w.-]*)$/.exec(doc.attachment_url)?.[1];
  const url = filename && `/api/files/attachments/${filename}`;
  const isImage = url && /\.(jpg|jpeg|png|webp|gif)$/i.test(url);

  return (
    <div className="border border-gray-200 rounded-xl overflow-hidden bg-white">
      {isImage ? (
        <a href={url} target="_blank" rel="noopener noreferrer" className="block group relative">
          <img
            src={url}
            alt={label}
            className="w-full h-36 object-cover group-hover:opacity-90 transition-opacity"
            onError={e => { e.target.style.display = 'none'; e.target.nextSibling.style.display = 'flex'; }}
          />
          <div className="hidden w-full h-36 bg-gray-50 items-center justify-center">
            <FileText size={32} className="text-gray-300" />
          </div>
          <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
            <ExternalLink size={20} className="text-white drop-shadow" />
          </div>
        </a>
      ) : (
        <div className="w-full h-36 bg-gray-50 flex items-center justify-center">
          <FileText size={32} className="text-gray-300" />
        </div>
      )}
      <div className="px-3 py-2.5 flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-gray-900">{label}</p>
          {Number.isFinite(uploaded.getTime()) && (
            <p className="text-xs text-gray-400 mt-0.5">
              Uploaded {format(uploaded, 'MMM d, yyyy')}
            </p>
          )}
          <p className="text-xs mt-1">{doc.days_until_expiry == null ? 'Expiry unknown' : `Expires ${doc.expiry.slice(0, 10)}`}</p>
          <Badge status={doc.compliance_status} />
        </div>
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-gray-400 hover:text-gray-900 transition-colors flex-shrink-0"
            title="Open document"
          >
            <ExternalLink size={15} />
          </a>
        )}
      </div>
    </div>
  );
}

export default function Guards() {
  const roster = useRosterPage(api.guards);
  const { guards, loading, loadError, search, setSearch, total, load } = roster;
  const [modal, setModal] = useState(null); // null | 'create' | 'edit' | 'view'
  const [editing, setEditing] = useState(null);
  const viewRequest = useRef(0);
  const [viewing, setViewing] = useState(null); // full guard detail {guard, documents, onboarding, ...}
  const [viewTarget, setViewTarget] = useState(null);
  const [viewLoading, setViewLoading] = useState(false);
  const [viewError, setViewError] = useState('');
  const [viewTab, setViewTab] = useState('documents');
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function openCreate() {
    setForm(EMPTY_FORM);
    setEditing(null);
    setError('');
    setModal('create');
  }

  function openEdit(g) {
    setForm({
      full_name: g.full_name || '', email: g.email || '', password: '',
      phone: g.phone || '', employee_number: g.employee_number || '',
      licence_number: g.licence_number || '', licence_expiry: g.licence_expiry?.slice(0, 10) || '',
      employment_status: g.employment_status || 'unknown',
      certifications: g.certifications || [],
    });
    setEditing(g);
    setError('');
    setModal('edit');
  }

  async function openView(g) {
    const request = ++viewRequest.current;
    setViewTarget(g);
    setViewing(null);
    setViewError('');
    setViewTab('documents');
    setModal('view');
    setViewLoading(true);
    try {
      const detail = await api.guard(g.id);
      if (request === viewRequest.current) setViewing(detail);
    } catch (reason) {
      if (request === viewRequest.current) setViewError(reason.message || 'Guard details could not be loaded.');
    } finally {
      if (request === viewRequest.current) setViewLoading(false);
    }
  }

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      if (modal === 'create') {
        await api.createGuard(form);
      } else {
        const update = { ...form, expected_revision: editing.access_revision ?? 0 };
        if (!update.password) delete update.password;
        delete update.email;
        await api.updateGuard(editing.id, update);
      }
      setModal(null);
      await load();
    } catch (err) {
      setError(err.message);
      if (modal === 'edit') await load();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="Guards"
        subtitle={total == null ? 'Employee directory' : `${total} ${search ? 'matching ' : ''}employee${total !== 1 ? 's' : ''}`}
        action={<button className="btn-primary flex items-center gap-2" onClick={openCreate}><Plus size={16} /> Add Guard</button>}
      />

      {/* Search */}
      <div className="relative mb-5 w-full max-w-sm">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input type="search" maxLength={120} aria-label="Search guards" value={search} onChange={e => setSearch(e.target.value)} className="input pl-9 rounded-full bg-white shadow-sm" placeholder="Name, email, employee # or licence #" />
      </div>

      {loading ? <LoadingState title="Loading guards" detail="Getting the current guard directory." /> : loadError ? (
        <LoadFailure message={loadError} onRetry={load} />
      ) : (
        !guards.length ? <EmptyState icon={Users} title="No guards found" /> : (
          <div className="card p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 border-b border-gray-100">
                  <tr>
                    {['Guard', 'Employee #', 'Sign-in', 'Licence', 'Onboarding', 'Employment', 'Joined', ''].map(h => (
                      <th key={h} className="table-head">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {guards.map(g => (
                    <tr key={g.id} className="hover:bg-gray-50/50 transition-colors">
                      <td className="table-cell">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-full bg-gray-100 flex items-center justify-center text-gray-700 font-semibold text-sm flex-shrink-0">
                            {(g.full_name || '?')[0].toUpperCase()}
                          </div>
                          <div>
                            <p className="text-gray-900 font-medium text-sm">{g.full_name}</p>
                            <p className="text-gray-500 text-xs">{g.email}</p>
                          </div>
                        </div>
                      </td>
                      <td className="table-cell font-mono text-xs text-gray-600">{g.employee_number || '—'}</td>
                      <td className="table-cell"><Badge status={g.access_status === 'disabled' ? 'disabled' : 'enabled'} /></td>
                      <td className="table-cell text-xs text-gray-600">
                        {g.licence_number ? (
                          <div>
                            <p className="font-medium text-gray-900">{g.licence_number}</p>
                            {g.licence_expiry && <p className="text-gray-500">{g.licence_expiry.slice(0, 10)}</p>}
                          </div>
                        ) : '—'}
                      </td>
                      <td className="table-cell">
                        {g.onboarding_complete
                          ? <span className="inline-flex items-center gap-1 text-xs text-green-700 bg-green-50 border border-green-200 rounded-full px-2 py-0.5"><CheckCircle size={11} /> Complete</span>
                          : <span className="inline-flex items-center gap-1 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5"><Clock size={11} /> Pending</span>
                        }
                      </td>
                      <td className="table-cell"><Badge status={g.employment_status || 'unknown'} /></td>
                      <td className="table-cell text-xs text-gray-500">{g.created_at ? format(new Date(g.created_at), 'MMM d, yyyy') : '—'}</td>
                      <td className="table-cell text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button onClick={() => openView(g)} className="text-gray-400 hover:text-gray-900 transition-colors p-1" aria-label={`View profile for ${g.full_name}`} title="View profile & documents">
                            <Eye size={16} />
                          </button>
                          <button onClick={() => openEdit(g)} className="text-gray-400 hover:text-gray-900 transition-colors p-1" aria-label={`Edit guard ${g.full_name}`} title="Edit guard">
                            <Edit2 size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <RosterPages {...roster} />
          </div>
        )
      )}

      {/* Guard Detail / Documents Modal */}
      {modal === 'view' && (
        <Modal title={viewing ? `${viewing.guard?.full_name || 'Guard'} — Profile` : 'Loading…'} onClose={() => { viewRequest.current++; setViewing(null); setModal(null); }} size="xl">
          {viewLoading ? (
            <LoadingState title="Loading profile" detail="Retrieving guard information." compact />
          ) : viewing ? (
            <div>
              {/* Guard summary row */}
              <div className="flex flex-wrap items-center gap-4 mb-6 pb-5 border-b border-gray-100">
                <div className="w-14 h-14 rounded-full bg-gray-100 flex items-center justify-center text-gray-700 font-bold text-xl flex-shrink-0">
                  {(viewing.guard?.full_name || '?')[0].toUpperCase()}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-gray-900 font-semibold text-base">{viewing.guard?.full_name}</p>
                  <p className="text-gray-500 text-sm">{viewing.guard?.email}</p>
                  <p className="text-gray-400 text-xs mt-0.5 font-mono">{viewing.guard?.employee_number}</p>
                </div>
                <div className="flex sm:flex-col items-center sm:items-end gap-1 w-full sm:w-auto">
                  <Badge status={viewing.guard?.employment_status || 'active'} />
                  {viewing.guard?.onboarding_complete
                    ? <span className="inline-flex items-center gap-1 text-xs text-green-700 bg-green-50 border border-green-200 rounded-full px-2 py-0.5"><CheckCircle size={10} /> Onboarding complete</span>
                    : <span className="inline-flex items-center gap-1 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5"><AlertCircle size={10} /> Onboarding incomplete</span>
                  }
                </div>
              </div>

              {/* Tabs */}
              <div className="flex flex-wrap gap-1 mb-5 border-b border-gray-100">
                {[
                  { id: 'documents', label: 'Documents', count: viewing.documents?.length },
                  { id: 'onboarding', label: 'Onboarding' },
                  ...(Array.isArray(viewing.recent_shifts) ? [{ id: 'shifts', label: 'Recent Shifts', count: viewing.recent_shifts.length }] : []),
                ].map(tab => (
                  <button
                    key={tab.id}
                    onClick={() => setViewTab(tab.id)}
                    className={`px-1 sm:px-4 py-2 text-xs sm:text-sm font-medium border-b-2 transition-colors flex items-center gap-1.5 -mb-px ${
                      viewTab === tab.id
                        ? 'border-gray-900 text-gray-900'
                        : 'border-transparent text-gray-500 hover:text-gray-700'
                    }`}
                  >
                    {tab.label}
                    {tab.count !== undefined && (
                      <span className="text-xs bg-gray-100 text-gray-600 rounded-full px-1.5 py-0.5 leading-none">{tab.count}</span>
                    )}
                  </button>
                ))}
              </div>

              {/* Documents tab */}
              {viewTab === 'documents' && (
                <div>
                  {!viewing.documents?.length ? (
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                      <FileText size={36} className="text-gray-200 mb-3" />
                      <p className="text-gray-500 font-medium">No documents uploaded</p>
                      <p className="text-gray-400 text-sm mt-1">Guard has not completed the document upload step yet.</p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                      {viewing.documents.map((doc, i) => (
                        <DocumentCard key={doc.id || i} doc={doc} />
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Onboarding tab */}
              {viewTab === 'onboarding' && (
                <Suspense fallback={<LoadingState title="Loading onboarding" detail="Checking required documents." compact />}>
                  <GuardOnboarding guard={viewing.guard} record={viewing.onboarding} />
                </Suspense>
              )}

              {viewTab === 'shifts' && (
                <div>
                  {!viewing.recent_shifts?.length ? (
                    <div className="flex flex-col items-center justify-center py-10 text-center">
                      <Clock size={32} className="text-gray-200 mb-2" />
                      <p className="text-gray-400 text-sm">No shifts assigned yet.</p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {viewing.recent_shifts.map((s, i) => (
                        <div key={s.id || i} className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-gray-100 bg-gray-50/50">
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-gray-900">{s.project?.name || s.site?.name || 'Unknown assignment'}</p>
                            <p className="text-xs text-gray-500">{s.role || ''}</p>
                          </div>
                          <div className="text-right text-xs text-gray-500 flex-shrink-0">
                            {s.start && <p>{format(new Date(s.start), 'MMM d, yyyy')}</p>}
                            {s.start && s.end && (
                              <p>{format(new Date(s.start), 'h:mm a')} – {format(new Date(s.end), 'h:mm a')}</p>
                            )}
                          </div>
                          <Badge status={s.status || 'scheduled'} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <LoadFailure message={viewError || 'Guard details could not be loaded.'} onRetry={() => openView(viewTarget)} />
          )}
        </Modal>
      )}

      {/* Create / Edit modal */}
      {(modal === 'create' || modal === 'edit') && (
        <Modal title={modal === 'create' ? 'Add Guard' : `Edit — ${editing?.full_name}`} onClose={() => { if (!saving) setModal(null); }}>
          <form onSubmit={handleSave} className="space-y-4">
            {error && <p className="text-red-600 text-sm bg-red-50 rounded-lg px-3 py-2 border border-red-200">{error}</p>}
            <div className="grid grid-cols-2 gap-4">
              <div className="col-span-2">
                <FloatingLabelInput label="Full Name" value={form.full_name} onChange={e => setForm(f => ({...f, full_name: e.target.value}))} required />
              </div>
              <div>
                <FloatingLabelInput label="Email" type="email" value={form.email} onChange={e => setForm(f => ({...f, email: e.target.value}))} required={modal === 'create'} />
              </div>
              <div>
                <FloatingLabelInput label="Phone" value={form.phone} onChange={e => setForm(f => ({...f, phone: e.target.value}))} />
              </div>
              <div>
                <FloatingLabelInput label={modal === 'create' ? 'Password' : 'New Password'} hint={modal === 'edit' ? 'Leave blank to keep the current password. Changing it signs the guard out on all devices.' : undefined} type="password" value={form.password} onChange={e => setForm(f => ({...f, password: e.target.value}))} required={modal === 'create'} minLength={12} maxLength={128} />
              </div>
              <div>
                <FloatingLabelInput label="Employee #" value={form.employee_number} onChange={e => setForm(f => ({...f, employee_number: e.target.value}))} />
              </div>
              <div>
                <FloatingLabelInput label="Licence Number" value={form.licence_number} onChange={e => setForm(f => ({...f, licence_number: e.target.value}))} />
              </div>
              <div>
                <FloatingLabelInput label="Licence Expiry" type="date" value={form.licence_expiry} onChange={e => setForm(f => ({...f, licence_expiry: e.target.value}))} />
              </div>
              <div>
                <label className="label">Employment Status</label>
                <select className="input" value={form.employment_status} onChange={e => setForm(f => ({...f, employment_status: e.target.value}))}>
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                  <option value="suspended">Suspended</option>
                  <option value="terminated">Terminated</option>
                </select>
              </div>
              <div className="col-span-2">
                <FloatingLabelInput label="Certifications (comma separated)" value={form.certifications.join(', ')} onChange={e => setForm(f => ({ ...f, certifications: e.target.value.split(',').map(value => value.trim()).filter(Boolean) }))} hint="First Aid, Use of Force" />
              </div>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button type="button" className="btn-secondary" disabled={saving} onClick={() => setModal(null)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

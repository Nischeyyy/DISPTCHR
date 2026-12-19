import { useState } from 'react';
import { CheckCircle, Clock } from 'lucide-react';
import { format } from 'date-fns';
import FlightPathToc from '@/components/ui/flight-path-toc';

const steps = [
  { id: 'documents_uploaded', label: 'ID documents' },
  { id: 'sin_submitted', label: 'SIN submission' },
  { id: 'direct_deposit_submitted', label: 'Direct deposit' },
  { id: 'emergency_contact_added', label: 'Emergency contact' },
  { id: 'agreements_signed', label: 'Employment agreements' },
];

export default function GuardOnboarding({ record, guard }) {
  const [selection, setSelection] = useState(null);
  if (!record && !guard.emergency_contact) {
    return <p className="text-sm text-gray-600">No onboarding record found.</p>;
  }

  // A profile contact also satisfies the guard app's emergency contact step.
  const status = {
    ...record,
    emergency_contact_added: Boolean(record?.emergency_contact_added || guard.emergency_contact),
  };
  const completed = steps.filter(step => status[step.id]).length;
  const current = steps.find(step => step.id === selection)
    ?? steps.find(step => !status[step.id])
    ?? steps[steps.length - 1];
  const receipt = record?.agreement_receipt;
  const submittedAt = record?.submitted_at?.[current.id];

  return (
    <div className="grid gap-5 sm:grid-cols-2">
      <FlightPathToc
        title="Onboarding steps"
        theme="light"
        items={steps}
        showProgress={false}
        activeId={current.id}
        onSelect={setSelection}
        renderStatus={item => status[item.id]
          ? <CheckCircle size={16} className="ml-auto shrink-0 text-green-700" aria-label="Completed" />
          : <Clock size={16} className="ml-auto shrink-0 text-gray-500" aria-label="Pending" />}
      />
      <section className="rounded-xl border border-gray-200 p-4 self-start bg-gray-50" aria-live="polite">
        <p className="text-sm text-gray-600">{completed} of {steps.length} steps complete</p>
        <progress className="my-3 w-full h-2 accent-gray-900" aria-label="Guard onboarding" value={completed} max={steps.length} />
        <h3 className="font-semibold">{current.label}</h3>
        <p className="text-sm mt-1">{status[current.id] ? 'Completed' : 'Awaiting guard submission'}</p>
        {submittedAt && <p className="mt-2 text-xs text-gray-600">
          Submitted {format(new Date(submittedAt), 'MMM d, yyyy h:mm a')}
        </p>}
        {current.id === 'agreements_signed' && status.agreements_signed && (
          receipt ? <div className="mt-3 space-y-1 text-sm">
            <p>{receipt.company} · Version {receipt.revision}</p>
            <p>Signed by {receipt.signed_by}</p>
            <details><summary className="cursor-pointer">Document fingerprint</summary>
              <code className="break-all text-xs">{receipt.digest}</code>
            </details>
          </div> : <p className="text-sm mt-3">Earlier acknowledgement. No signed version was recorded.</p>
        )}
        {record?.updated_at && <p className="mt-4 text-xs text-gray-600">
          Onboarding updated {format(new Date(record.updated_at), 'MMM d, yyyy h:mm a')}
        </p>}
      </section>
    </div>
  );
}

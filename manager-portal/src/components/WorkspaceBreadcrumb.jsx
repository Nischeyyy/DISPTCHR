import SoftFocusSwap from "@/components/ui/soft-focus-swap";
import { ChevronRight, HouseIcon } from 'lucide-react';
import { Link, Navigate, useOutletContext, useParams } from 'react-router-dom';

function Separator() {
  return <li role="presentation" aria-hidden="true" className="text-gray-400"><ChevronRight size={14} /></li>;
}

export function WorkspaceBreadcrumb({ groups, route, groupId }) {
  const dashboard = groups.some(group => group.items.some(item => item.to === 'dashboard'));
  const directory = route === 'workspaces';
  const group = directory
    ? groups.find(group => group.id && group.id === groupId)
    : groups.find(group => group.items.some(item => item.to === route));
  const item = group?.items.find(item => item.to === route);
  if (item?.to === 'dashboard' || (directory && !group && (!dashboard || groupId))) return null;
  const current = directory ? group?.label || 'Workspaces' : item?.label || 'Access not assigned';
  const linkStyle = 'flex items-center gap-1.5 rounded text-gray-600 hover:text-black hover:underline underline-offset-3 focus-visible:outline-2 focus-visible:outline-offset-3';

  return (
    <footer className="shrink-0 border-t border-gray-200 bg-white px-4 py-2 lg:px-8 print:hidden">
      <nav aria-label="Breadcrumb" className="w-fit max-w-full rounded-xl border border-gray-200 bg-white px-3 py-2 shadow-xs print:hidden">
        <ol className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium sm:text-sm">
          <li>
            <Link className={linkStyle} to={dashboard ? '/dashboard' : '/workspaces'}>
              <HouseIcon size={16} aria-hidden="true" />Home
            </Link>
          </li>
          {!directory && group?.id && <>
            <Separator />
            <li><Link className={linkStyle} to={'/workspaces/' + group.id}>{group.label}</Link></li>
          </>}
          <Separator />
          <li><span aria-current="page" className="font-semibold text-gray-950">{current}</span></li>
        </ol>
      </nav>
    </footer>
  );
}

export function WorkspaceDirectory() {
  const { groups } = useOutletContext();
  const { groupId } = useParams();
  const visible = groupId ? groups.filter(group => group.id === groupId) : groups;
  if (groupId && !visible.length) return <Navigate to="/workspaces" replace />;

  return (
    <section>
      <h1 className="mb-6 text-2xl font-semibold tracking-tight">{groupId ? visible[0].label : 'Workspaces'}</h1>
      {!visible.length && <p>A director can assign your access in Ds Panel under Access &amp; Roles.</p>}
      {visible.map(group => (
        <div key={group.id || 'home'} className="mb-6">
          {!groupId && group.label && <h2 className="mb-2 font-semibold">{group.label}</h2>}
          <SoftFocusSwap duration={0.28} blur={4} offset={5}>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {group.items.map(({ to, label, icon: Icon }) => (
                <li key={to}>
                  <Link to={'/' + to} className="flex items-center gap-3 rounded-2xl border border-gray-200 bg-white p-5 font-medium hover:border-gray-400 focus-visible:outline-2">
                    <Icon size={20} aria-hidden="true" />{label}
                    <ChevronRight className="ml-auto text-gray-400" size={16} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </SoftFocusSwap>
        </div>
      ))}
    </section>
  );
}

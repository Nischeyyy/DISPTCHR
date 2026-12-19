import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { expect, test } from 'vitest';
import { NAV_GROUPS } from './navigation.js';
import { WorkspaceBreadcrumb, WorkspaceDirectory } from './WorkspaceBreadcrumb.jsx';

function render(path, allowed) {
  const groups = NAV_GROUPS.map(group => ({ ...group, items: group.items.filter(item => allowed.includes(item.to)) }))
    .filter(group => group.items.length);
  const [route, groupId] = path.split('/');
  return renderToStaticMarkup(
    <MemoryRouter basename="/manager" initialEntries={['/manager/' + path]}>
      <WorkspaceBreadcrumb groups={groups} route={route} groupId={groupId} />
      {route === 'workspaces' && <Routes>
        <Route element={<Outlet context={{ groups }} />}>
          <Route path="workspaces/:groupId?" element={<WorkspaceDirectory />} />
        </Route>
      </Routes>}
    </MemoryRouter>
  );
}

test('uses actual manager routes and a single current page', () => {
  const html = render('shifts', ['dashboard', 'shifts']);
  expect(html).toContain('href="/manager/dashboard"');
  expect(html).toContain('href="/manager/workspaces/operations"');
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  expect(html).toContain('>Shifts</span>');
  expect(render('dashboard', ['dashboard'])).toBe('');
});

test('restricted Home and group links only offer assigned tools', () => {
  expect(render('guards', ['guards'])).toContain('href="/manager/workspaces"');
  const html = render('workspaces/operations', ['guards', 'incidents']);
  expect(html).toContain('href="/manager/guards"');
  expect(html).not.toMatch(/payroll|sites|incidents|dashboard/i);
  expect(render('payroll', ['guards'])).toContain('Access not assigned');
  expect(render('sos', ['sos'])).not.toContain('/workspaces/');
});

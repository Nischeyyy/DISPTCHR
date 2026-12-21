import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import ShiftFilters from './ShiftFilters.jsx';

test('coverage review stays selected when cleared and only appears for assigned shifts', () => {
  const render = (period, reviewTotal, marketplace = false) => renderToStaticMarkup(
    <ShiftFilters directory={{ period, reviewTotal, maxHours: 0, duration: null, search: '', setSearch: () => {} }}
      marketplace={marketplace} />
  );
  expect(render('all', 3)).toContain('Needs review · 3');
  expect(render('review', 0)).toMatch(/aria-pressed="true"[^>]*>Needs review · 0/);
  expect(render('all', 0)).not.toContain('Needs review');
  expect(render('current', 3, true)).not.toContain('Needs review');
});

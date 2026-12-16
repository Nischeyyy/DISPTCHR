import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { api } from '../api/client.js';
import PrivateImage from './PrivateImage.jsx';

test('incident previews and originals use the same authenticated API route', () => {
  const path = api.incidentPhoto('case/1', 'first photo');
  expect(path).toBe('/api/incidents/case%2F1/photos/first%20photo');
  const html = renderToStaticMarkup(<PrivateImage src={path} label="incident photo 1" />);
  expect(html).toContain(`src="${path}"`);
  expect(html).toContain(`href="${path}"`);
  expect(html).toContain('alt="incident photo 1"');
});

test('clock captures are read through the timeclock manager route', () => {
  expect(api.selfie('entry', 'clock-in')).toBe('/api/admin/timeclock/entry/selfies/clock-in');
  expect(api.selfie('entry', 'clock-out')).toBe('/api/admin/timeclock/entry/selfies/clock-out');
});

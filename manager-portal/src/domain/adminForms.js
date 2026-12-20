// A project can stand alone or be assigned without access to its parent site.
export function selectAssignment(projectId, projects, sites) {
  const project = projects.find(item => item.id === projectId);
  const site = sites.find(item => item.id === project?.site_id);
  return { project_id: project?.id || '', site_id: site?.id || '' };
}

// A new shift can start at any assigned location, including one without shifts yet.
export function shiftLocation(id, kind, sites, projects) {
  if (kind === 'project') return selectAssignment(id, projects, sites);
  return { site_id: kind === 'site' && sites.some(site => site.id === id) ? id : '', project_id: '' };
}

export function sitePayload(form) {
  return {
    ...form,
    latitude: Number(form.latitude),
    longitude: Number(form.longitude),
    geofence_radius_m: Number(form.geofence_radius_m),
    client_name: form.client_name || undefined,
    city: form.city || undefined,
  };
}

// datetime-local is a wall clock value. Send an unambiguous instant to guards.
export function shiftInputTime(timestamp) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function shiftTimes(form, original) {
  const times = {};
  for (const field of ['start', 'end']) {
    const value = form[field];
    if (!value) continue;
    // Preserve seconds and the original offset on edits during the repeated fall hour.
    if (original?.[field] && value === shiftInputTime(original[field])) {
      times[field] = original[field];
      continue;
    }
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()) || shiftInputTime(date) !== value) {
      throw new Error('Choose a valid local time. Check for a daylight saving time change.');
    }
    times[field] = date.toISOString();
  }
  return times;
}

function hourlyRate(value) {
  const rate = Number(value);
  if (!/^\d+(?:\.\d{1,2})?$/.test(String(value)) || rate > 1000) {
    throw new Error('Enter an hourly rate from $0 to $1,000 with up to two decimal places.');
  }
  return rate;
}

export function openShiftPayload(form) {
  return {
    ...form,
    ...shiftTimes(form),
    site_id: form.site_id || undefined,
    project_id: form.project_id || undefined,
    pay_rate: hourlyRate(form.pay_rate),
    spots_available: Number(form.spots_available),
  };
}

export function shiftPayload(form, original) {
  return {
    ...form, ...shiftTimes(form, original), pay_rate: hourlyRate(form.pay_rate),
    ...(original && { expected_revision: original.instructions_revision ?? 0 }),
    site_id: form.site_id || null, project_id: form.project_id || null,
  };
}

export function announcementPayload(form) {
  return { ...form, site_id: form.site_id || undefined };
}

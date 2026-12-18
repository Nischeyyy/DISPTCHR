type Location = {
  name?: string;
  address?: string;
  latitude?: number;
  longitude?: number;
  instructions?: string;
};

type Assignment = {
  project_id?: string | null;
  project?: (Location & { location_name?: string; contact_name?: string; contact_phone?: string }) | null;
  site?: (Location & { supervisor?: string; supervisor_phone?: string }) | null;
};

export function assignmentDetails({ project_id, project, site }: Assignment) {
  // A project can have a parent site at a different address. Never route to
  // that site when the assigned project's record is missing.
  const isProject = Boolean(project_id || project);
  const place = isProject ? project : site;
  const address = place?.address?.trim() || "";
  const contact = isProject ? project?.contact_name?.trim() : site?.supervisor?.trim();
  const phone = (isProject ? project?.contact_phone : site?.supervisor_phone)?.trim() || "";
  const dial = phone.replace(/[().\s-]/g, "");
  const coordinates = Number.isFinite(place?.latitude) && Number.isFinite(place?.longitude)
    ? `${place?.latitude},${place?.longitude}` : "";
  const target = coordinates || address;
  return {
    isProject,
    name: place?.name || "Work location unavailable",
    venue: project?.location_name?.trim(),
    address, contact, phone,
    instructions: place?.instructions?.trim(),
    mapUrl: target ? `https://maps.google.com/?q=${encodeURIComponent(target)}` : null,
    phoneUrl: /^\+?\d{3,15}$/.test(dial) ? `tel:${dial}` : null,
  };
}

export function deviceTimeZone() {
  return encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
}

type ClockShift = { status: string; start: string; end: string };

export function clockShift<T extends ClockShift>(shifts: T[], now: number) {
  // Prefer a shift in progress when adjacent shifts have overlapping grace periods.
  const distance = (shift: T) => Math.max(Date.parse(shift.start) - now, now - Date.parse(shift.end), 0);
  return shifts.filter(s => s.status === "scheduled" && Date.parse(s.end) > Date.parse(s.start) &&
    now >= Date.parse(s.start) - 2 * 3600000 && now <= Date.parse(s.end) + 4 * 3600000)
    .sort((a, b) => distance(a) - distance(b) || Date.parse(b.start) - Date.parse(a.start))[0] ?? null;
}

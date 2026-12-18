export function liveLocation(row) {
  const lat = row.last_lat;
  const lng = row.last_lng;
  const hasPoint = Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180;
  const timestamp = Date.parse(row.last_ping_ts || row.clock_in);
  const observedAt = Number.isFinite(timestamp) ? new Date(timestamp) : null;
  const label = !hasPoint ? 'No GPS' : !observedAt || row.stale !== false ? 'Stale'
    : row.last_ping_ts ? 'Recent GPS' : 'Clock-in only';
  return {
    name: row.project?.name || row.site?.name,
    label, observedAt,
    mapUrl: hasPoint ? `https://maps.google.com/?q=${lat},${lng}` : null,
    coordinates: hasPoint ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : null,
  };
}

export function hasNewSos(previousIds, current) {
  return current.some(alert => isActiveSos(alert) && !previousIds.has(alert.id));
}

export function isActiveSos(alert) {
  return alert?.status === 'active';
}

export function canResolveSos(alert) {
  return alert?.status === 'active' || alert?.status === 'acknowledged';
}

export function sosCreatedAt(alert) {
  return alert?.created_at || null;
}

export function sosMapUrl(alert) {
  if (alert?.location_available === false || !Number.isFinite(alert?.latitude) ||
      !Number.isFinite(alert?.longitude) || Math.abs(alert.latitude) > 90 || Math.abs(alert.longitude) > 180) return null;
  return `https://maps.google.com/?q=${alert.latitude},${alert.longitude}`;
}

import { api } from './client';

export type AppNotification = {
  id: string;
  title: string;
  body: string;
  category: 'timeclock' | 'sos' | 'shift' | 'payroll' | 'announcement' | 'swap' | 'incident' | 'general' | 'community';
  announcement_id?: string;
  timeclock_id?: string;
  sos_alert_id?: string;
  shift_id?: string;
  shift_start?: string;
  former_start?: string;
  open_schedule?: boolean;
  post_id?: string;
  link?: string;
  read: boolean;
  created_at: string;
};

// Only route to known app screens, never a URL from a message.
export function notificationTarget(item: AppNotification) {
  if (item.category === 'sos' && item.sos_alert_id &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(item.sos_alert_id)) {
    return { pathname: '/sos', params: { alertId: item.sos_alert_id } } as const;
  }
  if (item.category === 'timeclock' && item.timeclock_id &&
      /^[a-zA-Z0-9_-]{1,100}$/.test(item.timeclock_id)) {
    return { pathname: '/time-history', params: { entryId: item.timeclock_id } } as const;
  }
  if (item.category === 'announcement') {
    if (item.announcement_id && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(item.announcement_id)) {
      return { pathname: '/announcements', params: { announcementId: item.announcement_id } } as const;
    }
    return { pathname: '/announcements' } as const;
  }
  if (item.category === 'payroll') {
    const match = /^\/payroll\/([a-zA-Z0-9_-]{1,100})$/.exec(item.link ?? '');
    return match ? { pathname: '/payroll', params: { periodId: match[1] } } as const : { pathname: '/payroll' } as const;
  }
  if (item.category === 'swap') {
    return item.link === '/shift-swaps/offers'
      ? { pathname: '/shift-swaps', params: { view: 'offers' } } as const
      : { pathname: '/shift-swaps', params: { view: 'mine' } } as const;
  }
  if (item.category === 'incident') {
    const match = /^\/incidents\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.exec(item.link ?? '');
    if (match) return { pathname: '/incidents', params: { reportId: match[1] } } as const;
  }
  if (item.category === 'shift' && (item.former_start || item.open_schedule)) {
    return { pathname: '/(tabs)/schedule' } as const;
  }
  if (item.category === 'shift' && item.shift_id && /^[a-zA-Z0-9_-]{1,100}$/.test(item.shift_id)) {
    return { pathname: '/shift/[id]', params: { id: item.shift_id } } as const;
  }
  if (item.category === 'community' && item.post_id) {
    return { pathname: '/(tabs)/community', params: { postId: item.post_id } } as const;
  }
  return null;
}

export function fetchNotifications(before?: string, unreadOnly = false) {
  const query = '/notifications?limit=25' + (before ? '&before=' + encodeURIComponent(before) : '')
    + (unreadOnly ? '&unread_only=true' : '');
  return api<{ notifications: AppNotification[]; next_cursor: string | null }>(query);
}

export async function markNotificationRead(id: string): Promise<void> {
  await api('/notifications/' + encodeURIComponent(id) + '/read', { method: 'POST' });
}

export async function markAllNotificationsRead(through?: string): Promise<void> {
  const query = through ? '?through=' + encodeURIComponent(through) : '';
  await api('/notifications/read-all' + query, { method: 'POST' });
}

export async function fetchUnreadCount(): Promise<number> {
  const data = await api<{ count: number }>('/notifications/unread-count');
  return data.count ?? 0;
}

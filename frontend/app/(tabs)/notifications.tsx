import { LoadingState } from "@/src/components/LoadingState";
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet,
  RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused, useRouter } from 'expo-router';
import { LoadError, errorMessage } from '@/src/components/LoadError';
import { formatDateTime } from '@/src/utils/format';
import {
  AppNotification,
  fetchNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  notificationTarget,
} from '@/src/api/notifications';
import { InboxPager } from '@/src/components/InboxPager';
import { useNotifications } from '@/src/context/NotificationsContext';

// ── Light palette (matches the rest of the app) ───────────────────────────────
const C = {
  bg: '#F2F2F7',
  card: '#FFFFFF',
  cardUnread: '#F0F8FF',
  border: '#E5E5EA',
  divider: '#E5E5EA',
  text: '#0B0B0C',
  textSecondary: '#52525B',
  textTertiary: '#62626A',
  accent: '#005EBA',
};

// ── Category styling ──────────────────────────────────────────────────────────
const CATEGORY: Record<string, { icon: string; color: string; label: string }> = {
  sos:          { icon: 'warning',         color: '#AC1C27', label: 'SOS' },
  shift:        { icon: 'calendar',        color: '#184BB0', label: 'Shift' },
  community:    { icon: 'chatbubbles',     color: '#095F57', label: 'Community' },
  timeclock:    { icon: 'time-outline',    color: '#414149', label: 'Time clock' },
  payroll:      { icon: 'cash-outline',    color: '#056040', label: 'Payroll' },
  announcement: { icon: 'megaphone',       color: '#834300', label: 'Announcement' },
  swap:         { icon: 'repeat',          color: '#6433AD', label: 'Swap' },
  incident:     { icon: 'alert-circle',    color: '#943800', label: 'Incident' },
  general:      { icon: 'notifications',   color: C.textSecondary, label: 'General' },
};

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60_000);
  if (m < 1)  return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'yesterday' : `${d}d ago`;
}

// ── Notification card ─────────────────────────────────────────────────────────
function NotificationCard({
  item,
  onRead,
}: {
  item: AppNotification;
  onRead: (id: string) => void;
}) {
  const cfg = CATEGORY[item.category] ?? CATEGORY.general;
  const router = useRouter();
  const target = notificationTarget(item);
  const start = item.former_start ?? item.shift_start;
  return (
    <Pressable
      style={[s.card, !item.read && s.cardUnread]}
      accessibilityRole="button"
      accessibilityHint={target ? "Opens the related record" : "Marks this notification as read"}
      onPress={() => {
        if (!item.read) onRead(item.id);
        if (target) router.push(target);
      }}
      android_ripple={{ color: 'rgba(0,0,0,0.08)' }}
    >
      {/* Category icon */}
      <View style={[s.iconWrap, { backgroundColor: cfg.color + '22' }]}>
        <Ionicons name={cfg.icon as any} size={20} color={cfg.color} />
      </View>

      {/* Content */}
      <View style={s.cardBody}>
        <View style={s.cardTop}>
          <Text style={s.cardTitle} numberOfLines={1}>{item.title}</Text>
          <Text style={s.cardTime}>{timeAgo(item.created_at)}</Text>
        </View>
        <Text style={s.cardText} numberOfLines={3}>
          {start ? formatDateTime(start) + ' · ' : ''}{item.body}
        </Text>
        <View style={[s.chip, { backgroundColor: cfg.color + '22' }]}>
          <Text style={[s.chipText, { color: cfg.color }]}>{cfg.label}</Text>
        </View>
      </View>

      {/* Unread indicator */}
      {!item.read && <View style={s.unreadDot} />}
      {target && <Ionicons name="chevron-forward" color={C.textSecondary} size={15} />}
    </Pressable>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────
export default function NotificationsScreen() {
  const [items, setItems]         = useState<AppNotification[]>([]);
  const [loading, setLoading]     = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const { unreadCount, refresh: refreshBadge } = useNotifications();
  const focused = useIsFocused();
  const sequence = useRef(0);
  const [history, setHistory] = useState<string[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [actionError, setActionError] = useState('');
  const [marking, setMarking] = useState(false);
  const before = history[history.length - 1];

  function navigate(page: string[], filter = unreadOnly) {
    if (page === history && filter === unreadOnly) return;
    sequence.current++;
    setActionError('');
    setLoading(true);
    setHistory(page);
    setUnreadOnly(filter);
  }

  const load = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const data = await fetchNotifications(before, unreadOnly);
      if (request !== sequence.current) return;
      setItems(data.notifications);
      setNext(data.next_cursor);
      setLoadError('');
    } catch (error) {
      if (request !== sequence.current) return;
      setLoadError(errorMessage(error, 'Could not load notifications.'));
    }
    setLoading(false);
    setRefreshing(false);
  }, [before, unreadOnly]);

  // Reuse the existing badge poll so an open inbox receives schedule changes.
  useEffect(() => {
    if (!focused) return;
    const refresh = setTimeout(load, 0);
    return () => clearTimeout(refresh);
  }, [focused, unreadCount, load]);

  const markRead = useCallback(async (id: string) => {
    setActionError('');
    try {
      await markNotificationRead(id);
      setItems(prev => unreadOnly ? prev.filter(n => n.id !== id) : prev.map(n => n.id === id ? { ...n, read: true } : n));
      refreshBadge();
    } catch (error) {
      setActionError(errorMessage(error, 'Could not mark this alert read. Try again.'));
    }
  }, [refreshBadge, unreadOnly]);

  async function markAll() {
    if (!items.length || marking || before) return;
    setActionError('');
    setMarking(true);
    try {
      await markAllNotificationsRead(items[0].id);
      await refreshBadge();
      if (focused) await load();
    } catch (error) {
      setActionError(errorMessage(error, 'Could not mark alerts read. Try again.'));
    } finally {
      setMarking(false);
    }
  }

  const unread = Math.max(unreadCount, items.filter(n => !n.read).length);

  if (loading) {
    return (
      <SafeAreaView style={s.root}>
        <View style={s.center}>
          <LoadingState title="Loading notifications" detail="Checking for new updates." />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.root} edges={['top']}>
      {/* Header */}
      <View style={s.header}>
        <View>
          <Text style={s.heading}>Notifications</Text>
          {unread > 0 && (
            <Text style={s.sub}>{unread} unread</Text>
          )}
        </View>
        {unread > 0 && !before && !loadError && items.length > 0 && (
          <Pressable accessibilityRole="button" disabled={marking} onPress={markAll} style={s.markAllBtn}>
            <Ionicons name="checkmark-done" size={14} color="#184BB0" style={{ marginRight: 4 }} />
            <Text style={s.markAllText}>Mark all read</Text>
          </Pressable>
        )}
      </View>

      <View style={s.filters}>
        {[false, true].map(filter => (
          <Pressable key={String(filter)} accessibilityRole="button" accessibilityState={{ selected: filter === unreadOnly }}
            disabled={marking} onPress={() => filter !== unreadOnly && navigate([], filter)}
            style={[s.filter, filter === unreadOnly && s.selected]}>
            <Text style={[s.label, filter === unreadOnly && s.selectedText]}>{filter ? 'Unread' : 'All alerts'}</Text>
          </Pressable>
        ))}
      </View>
      {!!actionError && <Text accessibilityRole="alert" style={s.error}>{actionError}</Text>}
      {loadError && before ? <Pressable accessibilityRole="button" style={s.filter} onPress={() => navigate([])}>
        <Text style={s.label}>Return to latest alerts</Text>
      </Pressable> : null}
      {loadError ? <LoadError message={loadError} onRetry={() => load()} /> : <FlatList
        data={items}
        ListFooterComponent={<InboxPager history={history} next={next} navigate={page => !marking && navigate(page)} />}
        keyExtractor={n => n.id}
        renderItem={({ item }) => <NotificationCard item={item} onRead={markRead} />}
        contentContainerStyle={items.length === 0 ? s.listEmpty : s.list}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => { setRefreshing(true); void load(); }}
            tintColor={C.accent}
          />
        }
        ListEmptyComponent={
          <View style={s.emptyWrap}>
            <Ionicons name="notifications-off-outline" size={56} color={C.textTertiary} />
            <Text style={s.emptyTitle}>{before ? 'No older alerts' : unreadOnly ? 'All caught up' : 'No notifications'}</Text>
            <Text style={s.emptyHint}>
              You’ll see shift updates, payroll alerts, and announcements here.
            </Text>
          </View>
        }
      />}
    </SafeAreaView>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────
const s = StyleSheet.create({
  filters: { flexDirection: 'row', gap: 4, marginHorizontal: 16, marginBottom: 10, padding: 3,
    backgroundColor: '#e5e5ea', borderRadius: 14 },
  filter: { flex: 1, minHeight: 42, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  selected: { backgroundColor: C.card },
  label: { color: C.textSecondary, fontSize: 14, fontWeight: '600' },
  selectedText: { color: C.text },
  error: { color: '#9b1c28', padding: 16 },
  root:        { flex: 1, backgroundColor: C.bg },
  center:      { flex: 1, alignItems: 'center', justifyContent: 'center' },

  header:      {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingTop: 16, paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.divider,
  },
  heading:     { color: C.text, fontSize: 24, fontWeight: '700', letterSpacing: -0.5 },
  sub:         { color: C.textSecondary, fontSize: 13, marginTop: 2 },
  markAllBtn:  {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: C.card, borderWidth: 1, borderColor: C.border,
    borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8,
  },
  markAllText: { color: C.accent, fontSize: 13, fontWeight: '600' },

  list:        { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 100 },
  listEmpty:   { flexGrow: 1, paddingHorizontal: 16 },

  card: {
    flexDirection: 'row', alignItems: 'flex-start',
    backgroundColor: C.card, borderRadius: 12, padding: 14,
    marginBottom: 10, borderWidth: 1, borderColor: C.border,
  },
  cardUnread: { borderColor: C.accent, backgroundColor: C.cardUnread },

  iconWrap: {
    width: 42, height: 42, borderRadius: 21,
    alignItems: 'center', justifyContent: 'center',
    marginRight: 12, flexShrink: 0,
  },
  cardBody:  { flex: 1, minWidth: 0 },
  cardTop:   { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 4 },
  cardTitle: { color: C.text, fontSize: 14, fontWeight: '600', flex: 1, marginRight: 8 },
  cardTime:  { color: C.textTertiary, fontSize: 11, flexShrink: 0, marginTop: 1 },
  cardText:  { color: C.textSecondary, fontSize: 13, lineHeight: 18, marginBottom: 8 },

  chip: { alignSelf: 'flex-start', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  chipText: { fontSize: 11, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.4 },

  unreadDot: {
    width: 8, height: 8, borderRadius: 4,
    backgroundColor: C.accent, marginTop: 6, marginLeft: 8, flexShrink: 0,
  },

  emptyWrap:  { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 120 },
  emptyTitle: { color: C.text, fontSize: 18, fontWeight: '600', marginTop: 16 },
  emptyHint:  { color: C.textSecondary, fontSize: 14, textAlign: 'center', marginTop: 8, paddingHorizontal: 40, lineHeight: 20 },
});

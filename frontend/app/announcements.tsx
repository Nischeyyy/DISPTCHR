import { LoadingState } from "@/src/components/LoadingState";
import React, { useCallback, useRef, useState } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { theme } from "@/src/theme";
import { api } from "@/src/api/client";
import { relativeTime } from "@/src/utils/format";
import { success as hapticSuccess } from "@/src/utils/haptics";
import { errorMessage, LoadError } from "@/src/components/LoadError";

import { InboxPager } from "@/src/components/InboxPager";
import { useNotifications } from "@/src/context/NotificationsContext";

type Announcement = {
  id: string; title: string; body: string; posted_by: string; posted_at: string;
  severity: string; read: boolean; read_count: number;
};

export default function Announcements() {
  const router = useRouter();
  const { announcementId } = useLocalSearchParams<{ announcementId?: string }>();
  const { refresh } = useNotifications();
  const [items, setItems] = useState<Announcement[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [pending, setPending] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const sequence = useRef(0);
  const before = history[history.length - 1];
  const load = useCallback(async () => {
    const request = ++sequence.current;
    setLoading(true);
    setLoadError("");
    setActionError("");
    const query = announcementId ? "&announcement_id=" + encodeURIComponent(announcementId)
      : before ? "&before=" + encodeURIComponent(before) : "";
    try {
      const d = await api<{ announcements: Announcement[]; next_cursor: string | null }>("/announcements?limit=20" + query);
      if (request !== sequence.current) return;
      setItems(d.announcements);
      setNext(d.next_cursor);
    } catch (error) {
      if (request === sequence.current) setLoadError(errorMessage(error, "Unable to load announcements."));
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, [announcementId, before]);
  useFocusEffect(useCallback(() => {
    void load();
    return () => { sequence.current++; };
  }, [load]));

  const ack = async (id: string) => {
    if (pending) return;
    setPending(id);
    setActionError("");
    try {
      const result = await api<{ read_count: number }>("/announcements/" + encodeURIComponent(id) + "/acknowledge", { method: "POST" });
      hapticSuccess();
      setItems(prev => prev.map(a => a.id === id ? { ...a, read: true, read_count: result.read_count } : a));
      void refresh();
    } catch (error) {
      setActionError(errorMessage(error, "Unable to mark this announcement as read."));
    } finally {
      setPending("");
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Pressable testID="back-btn" accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)/notifications")} hitSlop={12} style={{ paddingRight: 12 }}>
          <Ionicons name="chevron-back" size={26} color={theme.colors.text} />
        </Pressable>
        <Text style={styles.title}>Announcements</Text>
      </View>
      {!!actionError && <Text accessibilityRole="alert" style={styles.error}>{actionError}</Text>}
      {loadError && before ? <Pressable accessibilityRole="button" onPress={() => setHistory([])}>
        <Text style={styles.empty}>Return to latest announcements</Text>
      </Pressable> : null}
      {loading ? (
        <LoadingState title="Loading announcements" detail="Checking for company updates." dark />
      ) : loadError ? (
        <LoadError message={loadError} onRetry={load} />
      ) : (
        <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
          {items.length === 0 && <Text style={styles.empty}>{announcementId ? "This announcement is no longer available." : before ? "No older announcements" : "No announcements"}</Text>}
          {items.map((a, i) => (
            <View key={a.id} testID={`ann-${a.id}`} style={[styles.item, i < items.length - 1 && styles.itemBorder]}>
              <View style={styles.metaRow}>
                {!a.read && <View style={styles.unreadDot} />}
                <Text style={styles.postedBy}>{a.posted_by}</Text>
                <Text style={styles.time}>· {relativeTime(a.posted_at)}</Text>
                {a.severity === "critical" && <Text style={styles.critical}>Critical</Text>}
              </View>
              <Text style={styles.annTitle}>{a.title}</Text>
              <Text style={styles.annBody}>{a.body}</Text>
              <View style={styles.footer}>
                <Text style={styles.readCount}>{a.read_count} read</Text>
                {!a.read ? (
                  <Pressable testID={`ack-${a.id}`} accessibilityRole="button" disabled={!!pending} onPress={() => ack(a.id)} hitSlop={8}>
                    <Text style={styles.ackText}>{pending === a.id ? "Saving…" : "Mark as Read"}</Text>
                  </Pressable>
                ) : (
                  <Text style={styles.readBadge}>✓ Read</Text>
                )}
              </View>
            </View>
          ))}
          {!announcementId && <InboxPager history={history} next={next} navigate={setHistory} />}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  error: { color: theme.colors.error, padding: 16 },
  safe: { flex: 1, backgroundColor: theme.colors.bg },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingTop: 8, paddingBottom: 16 },
  title: { color: theme.colors.text, fontSize: 20, fontWeight: "600" },
  item: { paddingVertical: 18 },
  itemBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.divider },
  metaRow: { flexWrap: "wrap", flexDirection: "row", alignItems: "center", gap: 6 },
  unreadDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.text },
  postedBy: { color: theme.colors.textSecondary, fontSize: 13 },
  time: { color: theme.colors.textSecondary, fontSize: 13 },
  critical: { color: theme.colors.error, fontSize: 12, marginLeft: 6, fontWeight: "600" },
  annTitle: { color: theme.colors.text, fontSize: 17, fontWeight: "600", marginTop: 8 },
  annBody: { color: theme.colors.text, fontSize: 15, marginTop: 6, lineHeight: 21 },
  footer: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 14 },
  readCount: { color: theme.colors.textSecondary, fontSize: 13 },
  ackText: { color: theme.colors.text, fontSize: 14, fontWeight: "500" },
  readBadge: { color: theme.colors.textSecondary, fontSize: 13 },
  empty: { color: theme.colors.textSecondary, textAlign: "center", marginTop: 60, fontSize: 15 },
});

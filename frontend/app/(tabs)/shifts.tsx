import { LoadingState } from "@/src/components/LoadingState";
import { Alert } from "@/src/components/ui/alert";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, RefreshControl } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { changePosting, readMarketplace, type PostingAction } from "@/src/api/schedule";
import { assignmentDetails } from "@/src/utils/assignment";
import { errorMessage, LoadError } from "@/src/components/LoadError";
import { formatShiftRange, formatDate, hoursBetween, formatCurrency, hourlyRate, isShiftRate } from "@/src/utils/format";
import { success as hapticSuccess, impact as hapticImpact } from "@/src/utils/haptics";

// ─── Light palette (matches Profile / Community / Wallet) ──────────────────
const C = {
  bg: "#F2F2F7",
  card: "#FFFFFF",
  border: "#E5E5EA",
  divider: "#E5E5EA",
  text: "#0B0B0C",
  textSecondary: "#6C6C70",
  textTertiary: "#AEAEB2",
  accent: "#0A84FF",
  accentSoft: "rgba(10,132,255,0.12)",
  warning: "#C77700",
  warningSoft: "rgba(199,119,0,0.12)",
  verified: "#2FAE59",
  bannerBg: "#E8F1FF",
  black: "#111112",
  green: "#2FAE59",
  greenSoft: "#EAF6EE",
};

function UrgentBadge() {
  return (
    <View style={[styles.badge, { backgroundColor: C.warningSoft }]}>
      <Ionicons name="flash" size={11} color={C.warning} />
      <Text style={[styles.badgeText, { color: C.warning }]}>Urgent</Text>
    </View>
  );
}

export default function OpenShifts() {
  const router = useRouter();
  const [data, setData] = useState<Awaited<ReturnType<typeof readMarketplace>> | null>(null);
  const [cursors, setCursors] = useState<string[]>([]);
  const [cutoff, setCutoff] = useState<string>();
  const version = useRef(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [claiming, setClaiming] = useState<string | null>(null);
  const sending = useRef(false);
  const [notice, setNotice] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const nextSevenDaysOnly = Boolean(cutoff);
  const [loadError, setLoadError] = useState("");


  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(timer);
  }, [toast]);

  const load = useCallback(async () => {
    const request = ++version.current;
    try {
      const page = await readMarketplace(cursors.at(-1), cutoff);
      if (request !== version.current) return;
      setData(page);
      setLoadError("");
    } catch (error) {
      if (request !== version.current) return;
      setData(null);
      setLoadError(errorMessage(error, "Unable to load open shifts."));
    } finally {
      if (request === version.current) setLoading(false);
    }
  }, [cursors, cutoff]);
  useFocusEffect(useCallback(() => {
    void load();
    return () => { version.current++; };
  }, [load]));

  function changePage(next: string[]) {
    setNotice("");
    setExpandedId(null);
    setData(null);
    setLoading(true);
    setCursors(next);
  }

  function toggleWeek() {
    const end = new Date();
    end.setDate(end.getDate() + 7);
    setCutoff(nextSevenDaysOnly ? undefined : end.toISOString());
    changePage([]);
  }

  async function respond(id: string, request: PostingAction) {
    if (sending.current) return;
    sending.current = true;
    hapticImpact();
    setClaiming(id);
    setNotice("");
    setToast(null);
    try {
      await changePosting(id, request);
      hapticSuccess();
      setToast({
        claim: "Shift claimed", join_waitlist: "Added to waitlist",
        leave_waitlist: "Left waitlist", cancel_claim: "Claim cancelled",
      }[request.action]);
    } catch (error) {
      const known = error instanceof Error && "status" in error;
      setNotice(known ? error.message : "Couldn’t confirm the change. Check your latest shifts before trying again.");
    } finally {
      // The request may have committed even if its response was lost.
      await load();
      sending.current = false;
      setClaiming(null);
    }
  }

  const shifts = data?.shifts ?? [];
  const busy = loading || refreshing || Boolean(claiming);

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>Open Shifts</Text>
          <Text style={styles.subtitle} accessibilityLiveRegion="polite">
            {nextSevenDaysOnly ? "Next 7 days" : "All postings"} · Page {cursors.length + 1}
          </Text>
        </View>
        <Pressable testID="filter-btn" hitSlop={10} style={[styles.filterBtn, nextSevenDaysOnly && { backgroundColor: C.accentSoft }]} onPress={toggleWeek} disabled={busy}
          accessibilityRole="button" accessibilityState={{ selected: nextSevenDaysOnly, disabled: busy }} accessibilityLabel="Show shifts in the next seven days">
          <Ionicons name="filter" size={18} color={nextSevenDaysOnly ? C.accent : C.text} />
        </Pressable>
      </View>
      <Pressable testID="view-swaps" accessibilityRole="button" accessibilityLabel="Shift swaps"
        style={styles.swaps} onPress={() => router.push({ pathname: "/shift-swaps", params: { view: "market" } })}>
        <Ionicons name="swap-horizontal-outline" size={21} color={C.text} />
        <Text style={styles.swapLabel}>Shift swaps</Text>
        <Ionicons name="chevron-forward" size={17} color={C.textSecondary} />
      </Pressable>
      {notice ? (
        <View style={styles.notice}>
          <Text accessibilityRole="alert" style={styles.noticeText}>{notice}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss shift update" hitSlop={10}
            onPress={() => setNotice("")}>
            <Ionicons name="close" size={20} color={C.text} />
          </Pressable>
        </View>
      ) : null}
      {loading ? (
        <LoadingState title="Loading shifts" detail="Checking available shifts and assignments." />
      ) : loadError ? (
        <View>
          <LoadError message={loadError} onRetry={load} />
          {cursors.length > 0 && <Pressable accessibilityRole="button" style={styles.pageButton} onPress={() => changePage([])}>
            <Text style={styles.pageLabel}>Back to first page</Text>
          </Pressable>}
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 120 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={C.textSecondary} />}
          showsVerticalScrollIndicator={false}
        >
          {shifts.length === 0 && <Text style={styles.empty}>
            {nextSevenDaysOnly ? "No open shifts in the next 7 days" : "No open shifts"}
          </Text>}
          {shifts.map((s) => {
            const assigned = s.assignment;
            const shift = assigned ?? s;
            const hrs = hoursBetween(shift.start, shift.end);
            const location = assignmentDetails(shift);
            const spotsLeft = Math.max(0, s.spots_available - s.claimed_count);
            const claimed = s.already_claimed;
            const waitlisted = s.on_waitlist;
            const expanded = expandedId === s.id;
            return (
              <Pressable
                key={s.id}
                testID={`open-shift-${s.id}`}
                onPress={() => setExpandedId((id) => (id === s.id ? null : s.id))}
                style={styles.card}
              >
                <View style={styles.itemHeader}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1, flexWrap: "wrap" }}>
                    <Text style={styles.itemDate}>{formatDate(shift.start)}</Text>
                    {s.urgent && <UrgentBadge />}
                  </View>
                  <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={18} color={C.textTertiary} />
                </View>
                <Text style={styles.itemTime}>{formatShiftRange(shift.start, shift.end)}</Text>
                <View style={styles.metaRow}>
                  <Ionicons name="business-outline" size={14} color={C.textSecondary} />
                  <Text style={styles.itemSite}>{location.name}</Text>
                </View>
                <View style={styles.metaRow}>
                  <Ionicons name="shield-outline" size={14} color={C.textSecondary} />
                  <Text style={styles.itemMeta}>{shift.role} · {hrs}h · {claimed ? "Your shift" : waitlisted && s.waitlist_position
                    ? "Waitlist position " + s.waitlist_position : spotsLeft + (spotsLeft === 1 ? " spot" : " spots")}</Text>
                </View>

                {expanded && (
                  <View style={styles.details}>
                    <View style={styles.divider} />
                    <View style={styles.detailRow}>
                      <Ionicons name="location-outline" size={14} color={C.textSecondary} />
                      <Text style={styles.detailText}>{[location.venue, location.address].filter(Boolean).join(" · ") || "Address unavailable"}</Text>
                    </View>
                    <View style={styles.detailRow}>
                      <Ionicons name="cash-outline" size={14} color={C.textSecondary} />
                      <Text style={styles.detailText}>{hourlyRate(shift.pay_rate)}{isShiftRate(shift.pay_rate) && " · Est. " + formatCurrency(hrs * shift.pay_rate)}</Text>
                    </View>
                  </View>
                )}

                <View style={styles.claimWrap}>
                  {waitlisted ? (
                    <View>
                      <Pressable testID={`leave-waitlist-${s.id}`} accessibilityRole="button" onPress={() => respond(s.id, { action: "leave_waitlist" })} disabled={busy} style={styles.primaryBtn}>
                        {claiming === s.id ? (
                          <ActivityIndicator color="#fff" size="small" />
                        ) : (
                          <Text style={styles.primaryText}>On Waitlist · Leave</Text>
                        )}
                      </Pressable>
                    </View>
                  ) : claimed ? (
                    <View>
                      <Pressable testID={`view-claim-${s.id}`} style={[styles.primaryBtn, styles.successBtn]}
                        onPress={() => s.assigned_shift_id
                          ? router.push({ pathname: "/shift/[id]", params: { id: s.assigned_shift_id } })
                          : router.push("/(tabs)/schedule")}>
                        <Ionicons name="checkmark" size={18} color="#fff" />
                        <Text style={styles.primaryText}>View claimed shift</Text>
                      </Pressable>
                      {s.can_cancel && assigned && assigned.id === s.assigned_shift_id && <Pressable testID={`cancel-claim-${s.id}`} disabled={busy}
                        accessibilityRole="button" onPress={() => Alert.alert("Cancel this claim?",
                          location.name + " · " + formatDate(assigned.start) + "\n" +
                          formatShiftRange(assigned.start, assigned.end) + "\nThis spot may go to someone on the waitlist.", [
                          { text: "Keep shift", style: "cancel" },
                          { text: "Cancel claim", style: "destructive", onPress: () => respond(s.id, {
                            action: "cancel_claim", assignment_id: assigned.id, expected_revision: assigned.instructions_revision,
                          }) },
                        ])} style={styles.cancelLink}>
                        <Text style={styles.cancelLinkText}>Cancel claim</Text>
                      </Pressable>}
                    </View>
                  ) : !isShiftRate(shift.pay_rate) ? (
                    <Text style={styles.itemMeta}>Contact your manager to confirm the rate before claiming.</Text>
                  ) : (
                    <View>
                      {spotsLeft === 0 && <Text style={styles.waitlistHelp}>If a spot opens and you’re available, you’ll be assigned automatically.</Text>}
                      <Pressable testID={`claim-${s.id}`} accessibilityRole="button"
                        onPress={() => respond(s.id, { action: spotsLeft > 0 ? "claim" : "join_waitlist" })} disabled={busy} style={styles.primaryBtn}>
                        {claiming === s.id ? (
                          <ActivityIndicator color="#fff" size="small" />
                        ) : (
                          <>
                            <Text style={styles.primaryText}>{spotsLeft > 0 ? "Claim" : "Join Waitlist"}</Text>
                            <Ionicons name="arrow-forward" size={16} color="#fff" />
                          </>
                        )}
                      </Pressable>
                    </View>
                  )}
                </View>
              </Pressable>
            );
          })}

          {(cursors.length > 0 || data?.next_cursor) && (
            <View style={styles.pages}>
              <Pressable accessibilityRole="button" disabled={busy || !cursors.length} style={styles.pageButton}
                onPress={() => changePage(cursors.slice(0, -1))}>
                <Text style={[styles.pageLabel, !cursors.length && styles.disabled]}>Previous</Text>
              </Pressable>
              <Text style={styles.subtitle}>Page {cursors.length + 1}</Text>
              <Pressable accessibilityRole="button" disabled={busy || !data?.next_cursor} style={styles.pageButton}
                onPress={() => data?.next_cursor && changePage([...cursors, data.next_cursor])}>
                <Text style={[styles.pageLabel, !data?.next_cursor && styles.disabled]}>Next</Text>
              </Pressable>
            </View>
          )}
          {shifts.length > 0 && (
            <View style={styles.banner} testID="alerts-banner">
              <View style={styles.bannerIcon}>
                <Ionicons name="calendar" size={16} color={C.accent} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.bannerTitle}>Shift reminders</Text>
                <Text style={styles.bannerSub}>Manage reminders for shifts on your schedule.</Text>
              </View>
              <Pressable testID="turn-on-alerts" hitSlop={8} onPress={() => router.push("/settings")}>
                <Text style={styles.bannerLink}>Settings</Text>
              </Pressable>
            </View>
          )}
        </ScrollView>
      )}
      {toast && (
        <View testID="toast" style={styles.toast}>
          <Text accessibilityLiveRegion="polite" style={styles.toastText}>{toast}</Text>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  header: {
    flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between",
    paddingHorizontal: 20, paddingTop: 10, paddingBottom: 16,
  },
  swaps: { marginHorizontal: 20, marginBottom: 14, minHeight: 48, borderRadius: 15, backgroundColor: C.card,
    flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16 },
  swapLabel: { flex: 1, color: C.text, fontWeight: "600", fontSize: 15 },
  title: { color: C.text, fontSize: 32, fontWeight: "700", letterSpacing: -0.5 },
  subtitle: { color: C.textSecondary, fontSize: 14, marginTop: 4 },
  filterBtn: {
    width: 38, height: 38, borderRadius: 19, backgroundColor: C.card,
    alignItems: "center", justifyContent: "center", marginTop: 2,
    shadowColor: "#000", shadowOpacity: 0.05, shadowRadius: 4, shadowOffset: { width: 0, height: 1 },
  },
  notice: { marginHorizontal: 20, marginBottom: 12, padding: 14, borderRadius: 12, flexDirection: "row",
    alignItems: "center", gap: 10, backgroundColor: "#FFF2CF" },
  noticeText: { flex: 1, color: "#653C03", fontSize: 14, lineHeight: 20 },
  waitlistHelp: { color: C.textSecondary, fontSize: 13, lineHeight: 18, marginBottom: 10 },
  card: {
    backgroundColor: C.card, borderRadius: 18, padding: 18, marginBottom: 14,
    shadowColor: "#000", shadowOpacity: 0.05, shadowRadius: 6, shadowOffset: { width: 0, height: 2 },
  },
  itemHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  itemDate: { color: C.textSecondary, fontSize: 13, fontWeight: "500" },
  badge: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10 },
  badgeText: { fontSize: 11, fontWeight: "700" },
  itemTime: { color: C.text, fontSize: 19, fontWeight: "700", marginTop: 10 },
  itemSite: { color: C.text, fontSize: 15, marginLeft: 4, fontWeight: "500" },
  itemMeta: { color: C.textSecondary, fontSize: 13, marginLeft: 4 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 7 },
  primaryBtn: {
    backgroundColor: C.black,
    borderRadius: 14,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 6,
  },
  primaryBtnPressed: {
    backgroundColor: C.green,
  },
  successBtn: {
    backgroundColor: C.green,
  },
  primaryText: { color: "#fff", fontSize: 15, fontWeight: "600" },
  cancelLink: {
    alignItems: "center",
    paddingVertical: 10,
    marginTop: 2,
  },
  cancelLinkText: { color: C.textSecondary, fontSize: 13, fontWeight: "500" },
  claimWrap: { marginTop: 14, width: "100%" },
  empty: { color: C.textSecondary, textAlign: "center", marginTop: 60, fontSize: 15 },
  divider: { height: 1, backgroundColor: C.divider, marginVertical: 14 },
  details: { marginTop: 2 },
  detailRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginBottom: 8 },
  detailText: { color: C.text, fontSize: 13.5, lineHeight: 19, flex: 1, marginTop: 1 },
  pages: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 14 },
  pageButton: { alignItems: "center", justifyContent: "center", backgroundColor: C.card, minHeight: 44, paddingHorizontal: 14, borderRadius: 14 },
  pageLabel: { color: C.text, fontWeight: "600" },
  disabled: { color: C.textTertiary },
  banner: {
    flexDirection: "row", alignItems: "center", gap: 12,
    backgroundColor: C.bannerBg, borderRadius: 16, padding: 16, marginTop: 4, marginBottom: 12,
  },
  bannerIcon: {
    width: 32, height: 32, borderRadius: 16, backgroundColor: "#FFFFFF",
    alignItems: "center", justifyContent: "center",
  },
  bannerTitle: { color: C.text, fontSize: 13.5, fontWeight: "600" },
  bannerSub: { color: C.textSecondary, fontSize: 12, marginTop: 2, lineHeight: 16 },
  bannerLink: { color: C.accent, fontSize: 12.5, fontWeight: "600" },
  toast: {
    position: "absolute", bottom: 90, left: 20, right: 20,
    backgroundColor: C.card, padding: 14, borderRadius: 14,
    shadowColor: "#000", shadowOpacity: 0.08, shadowRadius: 8, shadowOffset: { width: 0, height: 3 },
  },
  toastText: { color: C.text, textAlign: "center", fontSize: 14 },
});

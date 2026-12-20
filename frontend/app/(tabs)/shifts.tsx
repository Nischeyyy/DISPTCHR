import { Alert } from "@/src/components/ui/alert";
import React, { useCallback, useState } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, RefreshControl } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/src/api/client";
import { assignmentDetails } from "@/src/utils/assignment";
import { errorMessage, LoadError } from "@/src/components/LoadError";
import { formatShiftTime, formatDate, hoursBetween, formatCurrency, hourlyRate, isShiftRate } from "@/src/utils/format";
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
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [claiming, setClaiming] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [nextSevenDaysOnly, setNextSevenDaysOnly] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [sevenDayCutoff, setSevenDayCutoff] = useState(0);

  const showToast = useCallback((message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 2500);
  }, []);

  const load = useCallback(async () => {
    try {
      const d = await api("/open-shifts");
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() + 7);
      setSevenDayCutoff(cutoff.getTime());
      setData(d);
      setLoadError("");
    } catch (error) {
      setLoadError(errorMessage(error, "Unable to load open shifts."));
    }
    setLoading(false);
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const claim = async (id: string) => {
    hapticImpact();
    setClaiming(id);
    try {
      const r: any = await api(`/open-shifts/${id}/claim`, { method: "POST" });
      hapticSuccess();
      showToast(r.status === "waitlisted" ? "Added to waitlist" : "Shift claimed");
      await load();
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setClaiming(null);
    }
  };

  const cancel = async (id: string, waitlist = false) => {
    hapticImpact();
    setClaiming(id);
    try {
      await api(`/open-shifts/${id}/cancel-claim`, { method: "POST" });
      hapticSuccess();
      showToast(waitlist ? "Left waitlist" : "Claim cancelled");
      await load();
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setClaiming(null);
    }
  };

  const allShifts: any[] = data?.shifts || [];
  const shifts: any[] = nextSevenDaysOnly ? allShifts.filter((shift) => new Date(shift.start).getTime() <= sevenDayCutoff) : allShifts;

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>Open Shifts</Text>
          <Text style={styles.subtitle}>{shifts.length} available</Text>
        </View>
        <Pressable testID="filter-btn" hitSlop={10} style={[styles.filterBtn, nextSevenDaysOnly && { backgroundColor: C.accentSoft }]} onPress={() => setNextSevenDaysOnly((value) => !value)} accessibilityLabel="Show shifts in the next seven days">
          <Ionicons name="filter" size={18} color={nextSevenDaysOnly ? C.accent : C.text} />
        </Pressable>
      </View>
      {loading ? (
        <ActivityIndicator color={C.textSecondary} style={{ marginTop: 40 }} />
      ) : loadError ? (
        <LoadError message={loadError} onRetry={load} />
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 120 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={C.textSecondary} />}
          showsVerticalScrollIndicator={false}
        >
          {shifts.length === 0 && <Text style={styles.empty}>No open shifts</Text>}
          {shifts.map((s) => {
            const hrs = hoursBetween(s.start, s.end);
            const location = assignmentDetails(s);
            const spotsLeft = Math.max(0, s.spots_available - (s.claimed_count ?? s.claimed_by?.length ?? 0));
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
                    <Text style={styles.itemDate}>{formatDate(s.start)}</Text>
                    {s.urgent && <UrgentBadge />}
                  </View>
                  <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={18} color={C.textTertiary} />
                </View>
                <Text style={styles.itemTime}>{formatShiftTime(s.start)} – {formatShiftTime(s.end)}</Text>
                <View style={styles.metaRow}>
                  <Ionicons name="business-outline" size={14} color={C.textSecondary} />
                  <Text style={styles.itemSite}>{location.name}</Text>
                </View>
                <View style={styles.metaRow}>
                  <Ionicons name="shield-outline" size={14} color={C.textSecondary} />
                  <Text style={styles.itemMeta}>{s.role} · {hrs}h · {spotsLeft} spot{spotsLeft !== 1 ? "s" : ""}</Text>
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
                      <Text style={styles.detailText}>{hourlyRate(s.pay_rate)}{isShiftRate(s.pay_rate) && " · Est. " + formatCurrency(hrs * s.pay_rate)}</Text>
                    </View>
                  </View>
                )}

                <View style={styles.claimWrap}>
                  {waitlisted ? (
                    <View>
                      <Pressable testID={`leave-waitlist-${s.id}`} onPress={() => cancel(s.id, true)} disabled={claiming === s.id} style={styles.primaryBtn}>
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
                      {s.can_cancel !== false && <Pressable testID={`cancel-claim-${s.id}`} disabled={claiming === s.id}
                        onPress={() => Alert.alert("Cancel this claim?", location.name + " · " + formatDate(s.start), [
                          { text: "Keep shift", style: "cancel" },
                          { text: "Cancel claim", style: "destructive", onPress: () => cancel(s.id) },
                        ])} style={styles.cancelLink}>
                        <Text style={styles.cancelLinkText}>Cancel claim</Text>
                      </Pressable>}
                    </View>
                  ) : !isShiftRate(s.pay_rate) ? (
                    <Text style={styles.itemMeta}>Contact your manager to confirm the rate before claiming.</Text>
                  ) : (
                    <View>
                      <Pressable testID={`claim-${s.id}`} onPress={() => claim(s.id)} disabled={claiming === s.id} style={styles.primaryBtn}>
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

          {shifts.length > 0 && (
            <View style={styles.banner} testID="alerts-banner">
              <View style={styles.bannerIcon}>
                <Ionicons name="calendar" size={16} color={C.accent} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.bannerTitle}>New shifts are posted daily</Text>
                <Text style={styles.bannerSub}>Check back often to grab the best opportunities.</Text>
              </View>
              <Pressable testID="turn-on-alerts" hitSlop={8} onPress={() => router.push("/settings")}>
                <Text style={styles.bannerLink}>Turn on alerts</Text>
              </Pressable>
            </View>
          )}
        </ScrollView>
      )}
      {toast && (
        <View testID="toast" style={styles.toast}>
          <Text style={styles.toastText}>{toast}</Text>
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
  title: { color: C.text, fontSize: 32, fontWeight: "700", letterSpacing: -0.5 },
  subtitle: { color: C.textSecondary, fontSize: 14, marginTop: 4 },
  filterBtn: {
    width: 38, height: 38, borderRadius: 19, backgroundColor: C.card,
    alignItems: "center", justifyContent: "center", marginTop: 2,
    shadowColor: "#000", shadowOpacity: 0.05, shadowRadius: 4, shadowOffset: { width: 0, height: 1 },
  },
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

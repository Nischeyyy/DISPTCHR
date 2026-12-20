import { useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Alert } from "@/src/components/ui/alert";
import { errorMessage } from "@/src/components/LoadError";
import { changeSwap, initialSwapView, type Swap, type SwapAction } from "@/src/api/swaps";
import { useSwapPage } from "@/src/hooks/useSwapPage";
import { SwapPages } from "@/src/components/SwapPages";
import { light } from "@/src/theme/light";
import { formatShiftTime, formatDate, hourlyRate } from "@/src/utils/format";
import { success } from "@/src/utils/haptics";

const TABS = [
  ["mine", "Requests", "Request coverage from a scheduled shift to see it here."],
  ["offers", "My offers", "Volunteer in the marketplace to track your offers here."],
  ["market", "Marketplace", "No shifts need coverage right now."],
] as const;
const STATUS: Record<string, string> = {
  open: "Awaiting volunteer", accepted: "Awaiting approval", approved: "Approved", rejected: "Declined",
  expired: "Expired", cancelled: "Cancelled", processing: "In review",
};
const ACTIONS = {
  cancel: ["Cancel request", "You will keep the shift. Any pending offer will close.", "Request cancelled."],
  volunteer: ["Offer coverage", "A manager must approve your offer before the shift becomes yours.", "Offer sent for approval."],
  withdraw: ["Withdraw offer", "Another guard will be able to offer coverage.", "Offer withdrawn."],
} as const;

function shiftTime(swap: Swap) {
  const overnight = new Date(swap.start).toDateString() !== new Date(swap.end).toDateString();
  return formatShiftTime(swap.start) + " – " + (overnight ? formatDate(swap.end) + " " : "") + formatShiftTime(swap.end);
}

export default function ShiftSwaps() {
  const router = useRouter();
  const { view: requested } = useLocalSearchParams<{ view?: string }>();
  const { swaps, total, view, page, pages, select, load, loading, loadError } = useSwapPage(initialSwapView(requested));
  const [message, setMessage] = useState("");
  const [acting, setActing] = useState<string>();
  const pending = useRef(false);

  function confirm(swap: Swap, action: SwapAction) {
    const [label, description, done] = ACTIONS[action];
    Alert.alert(label + "?", [swap.project_name || swap.site_name, formatDate(swap.start), shiftTime(swap)]
      .filter(Boolean).join(" · ") + "\n" + description, [
      { text: "Go back", style: "cancel" },
      { text: label, style: action === "volunteer" ? "default" : "destructive", onPress: async () => {
        if (pending.current) return;
        pending.current = true;
        setActing(swap.id);
        try {
          await changeSwap(swap, action);
          success();
          setMessage(done);
          if (action === "volunteer") select("offers");
          else await load();
        } catch (error) {
          setMessage(errorMessage(error, "Unable to confirm the change."));
          await load();
        } finally {
          pending.current = false;
          setActing(undefined);
        }
      } },
    ]);
  }

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" style={styles.icon}
          onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)/shifts")}>
          <Ionicons name="chevron-back" size={24} color={light.text} />
        </Pressable>
        <Text style={styles.title} accessibilityRole="header">Shift swaps</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh swaps" disabled={!!acting || loading}
          style={styles.icon} onPress={() => { setMessage(""); void load(); }}>
          <Ionicons name="refresh" size={20} color={light.text} />
        </Pressable>
      </View>

      <View style={styles.tabs} accessibilityRole="tablist">
        {TABS.map(([key, label]) => <Pressable key={key} testID={"swaps-" + key}
          accessibilityRole="tab" accessibilityState={{ selected: view === key }} disabled={!!acting}
          onPress={() => { setMessage(""); select(key); }} style={[styles.tab, view === key && styles.selected]}>
          <Text style={[styles.tabText, view === key && styles.active]}>{label}</Text>
        </Pressable>)}
      </View>
      {!!message && <Text accessibilityRole="alert" style={styles.notice}>{message}</Text>}
      {loading ? <ActivityIndicator color={light.textSecondary} style={styles.loader} />
        : loadError ? <View style={styles.empty}>
          <Text accessibilityRole="alert" style={styles.hint}>{loadError}</Text>
          <Pressable accessibilityRole="button" onPress={load} style={[styles.action, styles.primary]}>
            <Text style={[styles.actionText, styles.primaryText, { paddingHorizontal: 24 }]}>Try again</Text>
          </Pressable>
        </View> : (
          <ScrollView key={view + page} contentContainerStyle={styles.list}>
            {!total ? <View style={styles.empty}>
              <Ionicons name="swap-horizontal-outline" size={36} color={light.textSecondary} />
              <Text style={styles.hint}>{TABS.find(([key]) => key === view)?.[2]}</Text>
            </View> : <Text style={styles.summary} accessibilityLiveRegion="polite">
              {total} {view === "offers" ? (total === 1 ? "offer" : "offers") : (total === 1 ? "request" : "requests")}
            </Text>}
            {swaps.map(swap => {
              const open = swap.status === "open" || swap.status === "accepted";
              const action = !open ? null : view === "market" ? "volunteer" : view === "mine" ? "cancel" : "withdraw";
              const note = view === "mine" ? swap.manager_note : view === "offers" ? swap.shared_note : null;
              return (
                <View key={swap.id} testID={"swap-" + swap.id} style={styles.card}>
                  <View style={styles.top}>
                    <Text style={styles.detail}>{formatDate(swap.start)}</Text>
                    <Text style={styles.badge}>{view === "market" ? hourlyRate(swap.pay_rate) : STATUS[swap.status] || swap.status}</Text>
                  </View>
                  <Text style={styles.time}>{shiftTime(swap)}</Text>
                  <Text style={styles.detail}>{[swap.project_name || swap.site_name || "Work location unavailable", swap.role].filter(Boolean).join(" · ")}</Text>
                  {view === "mine" && !!swap.reason && <Text style={styles.detail}>Your reason · {swap.reason}</Text>}
                  {view === "mine" && !!swap.volunteer_name && (swap.status === "accepted" || swap.status === "approved") &&
                    <Text style={styles.detail}>{swap.status === "approved" ? "Transferred to " : "Offered by "}{swap.volunteer_name}</Text>}
                  {view === "offers" && swap.status === "accepted" &&
                    <Text style={styles.detail}>You’ll receive a decision before this shift is added to your schedule.</Text>}
                  {!!note && <Text style={styles.detail}>Manager note · {note}</Text>}
                  {action && <Pressable testID={action + "-" + swap.id} accessibilityRole="button" disabled={!!acting}
                    style={[styles.action, action === "volunteer" && styles.primary]} onPress={() => confirm(swap, action)}>
                    {acting === swap.id ? <ActivityIndicator color={action === "volunteer" ? "#fff" : light.black} /> :
                      <Text style={[styles.actionText, action === "volunteer" && styles.primaryText]}>{ACTIONS[action][0]}</Text>}
                  </Pressable>}
                </View>
              );
            })}
            <SwapPages page={page} pages={pages} select={next => { setMessage(""); select(view, next); }} disabled={!!acting} />
          </ScrollView>
        )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#F2F2F7" },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 6, paddingVertical: 10 },
  title: { color: light.text, fontWeight: "700", fontSize: 23, flex: 1 },
  icon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  tabs: { flexDirection: "row", backgroundColor: "#E6E6EB", marginHorizontal: 14, borderRadius: 14, padding: 3 },
  tab: { flex: 1, minHeight: 42, alignItems: "center", justifyContent: "center", borderRadius: 11 },
  selected: { backgroundColor: light.card },
  tabText: { fontSize: 13, color: "#4A4A51", fontWeight: "500" },
  active: { color: light.text, fontWeight: "600" },
  notice: { fontSize: 14, marginHorizontal: 18, marginTop: 14, color: light.text },
  list: { paddingHorizontal: 16, paddingVertical: 16, paddingBottom: 68, gap: 12 },
  summary: { color: light.textSecondary, fontSize: 13, paddingHorizontal: 4 },
  empty: { paddingVertical: 60, alignItems: "center", gap: 14 },
  hint: { color: light.textSecondary, textAlign: "center", maxWidth: 260, lineHeight: 20 },
  loader: { marginTop: 42 },
  card: { borderRadius: 18, padding: 16, gap: 7, backgroundColor: light.card },
  top: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 },
  badge: { color: light.text, fontSize: 12, fontWeight: "600", backgroundColor: light.chip, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12 },
  time: { color: light.text, fontSize: 19, fontWeight: "600" },
  detail: { color: light.textSecondary, fontSize: 14, lineHeight: 20 },
  action: { minHeight: 44, marginTop: 6, borderRadius: 12, backgroundColor: light.chip, alignItems: "center", justifyContent: "center" },
  actionText: { color: light.text, fontSize: 15, fontWeight: "600" },
  primary: { backgroundColor: light.black },
  primaryText: { color: light.card },
});

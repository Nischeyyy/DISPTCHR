import { LoadingState } from "@/src/components/LoadingState";
import { Alert } from "@/src/components/ui/alert";
import React, { useCallback, useState } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator, Linking, Modal, TextInput } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Button } from "@/src/ui";
import { api } from "@/src/api/client";
import { assignmentDetails } from "@/src/utils/assignment";
import { formatShiftRange, formatDate, hoursBetween, formatCurrency, hourlyRate, isShiftRate } from "@/src/utils/format";
import { errorMessage, LoadError } from "@/src/components/LoadError";

const C = {
  bg: "#F2F2F7",
  card: "#FFFFFF",
  border: "#E5E5EA",
  divider: "#E5E5EA",
  text: "#0B0B0C",
  textSecondary: "#6C6C70",
  textTertiary: "#AEAEB2",
  accent: "#0A84FF",
};

const STATUS_CONFIG: Record<string, { label: string; color: string; bg: string; icon: any }> = {
  active: { label: "On duty", color: "#0D9488", bg: "rgba(13,148,136,0.12)", icon: "time-outline" },
  scheduled: { label: "Scheduled", color: "#3B82F6", bg: "rgba(59,130,246,0.12)", icon: "calendar-outline" },
  completed: { label: "Completed", color: "#22C55E", bg: "rgba(34,197,94,0.12)", icon: "checkmark-circle-outline" },
  cancelled: { label: "Cancelled", color: "#EF4444", bg: "rgba(239,68,68,0.12)", icon: "close-circle-outline" },
};

export default function ShiftDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [s, setS] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [ackError, setAckError] = useState("");
  const [acking, setAcking] = useState(false);
  const [swapModal, setSwapModal] = useState(false);
  const [swapReason, setSwapReason] = useState("");
  const [swapError, setSwapError] = useState("");
  const [submittingSwap, setSubmittingSwap] = useState(false);
  const [loadError, setLoadError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    setAckError("");
    try {
      const d: any = await api(`/shifts/${id}`);
      setS(d);
    } catch (error) {
      setLoadError(errorMessage(error, "Unable to load this shift."));
    } finally {
      setLoading(false);
    }
  }, [id]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const ackInstructions = async () => {
    if (acking || s?.id !== id || s.status !== "scheduled") return;
    setAcking(true);
    setAckError("");
    try {
      await api(`/shifts/${id}/acknowledge-instructions`, {
        method: "POST", body: { expected_revision: s.instructions_revision },
      });
      setS((prev: any) => prev === s ? { ...prev, instructions_acknowledged: true } : prev);
    } catch (error) {
      if (error instanceof Error && "status" in error && (error.status === 409 || error.status === 404)) {
        await load();
        setAckError("This shift changed. Review the updated details before confirming.");
      } else {
        setAckError(errorMessage(error, "Unable to acknowledge these instructions. Please try again."));
      }
    } finally {
      setAcking(false);
    }
  };

  const submitSwapRequest = async () => {
    if (submittingSwap || s?.id !== id || s?.status !== 'scheduled') return;
    setSubmittingSwap(true);
    setSwapError("");
    try {
      await api(`/shifts/${id}/request-swap`, {
        method: "POST",
        body: { reason: swapReason.trim() || null, expected_revision: s.instructions_revision ?? 0 },
      });
      setSwapModal(false);
      setSwapReason("");
      router.push("/shift-swaps");
    } catch (error: any) {
      setSwapError(error.message || "Unable to submit the swap request");
    } finally {
      setSubmittingSwap(false);
    }
  };

  if (loading) return <SafeAreaView style={styles.safe}><LoadingState title="Loading shift details" detail="Retrieving your assignment and instructions." /></SafeAreaView>;
  if (loadError || !s) return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="Go back" hitSlop={12}
          onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)/schedule")}>
          <Ionicons name="chevron-back" size={26} color={C.text} />
        </Pressable>
      </View>
      <LoadError message={loadError || "This shift is unavailable."} onRetry={load} />
    </SafeAreaView>
  );

  const scheduledHrs = hoursBetween(s.start, s.end);
  const actualHrs = s.hours_worked ?? null;
  const rate = isShiftRate(s.pay_rate) ? s.pay_rate : null;
  const statusCfg = STATUS_CONFIG[s.status] ?? STATUS_CONFIG.scheduled;
  const isCompleted = s.status === "completed";
  const location = assignmentDetails(s);
  const openLink = async (url: string) => {
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert("Unable to open link", "Use the contact or address shown on this shift.");
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Pressable testID="back-btn" onPress={() => router.back()} hitSlop={12} style={{ paddingRight: 12 }}>
          <Ionicons name="chevron-back" size={26} color={C.text} />
        </Pressable>
        <Text style={styles.title}>Shift Details</Text>
        <View style={[styles.statusBadge, { backgroundColor: statusCfg.bg }]}>
          <Ionicons name={statusCfg.icon} size={13} color={statusCfg.color} />
          <Text style={[styles.statusBadgeText, { color: statusCfg.color }]}>{statusCfg.label}</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
        <View style={styles.hero}>
          <Text style={styles.date}>{formatDate(s.start)}</Text>
          <Text style={styles.time}>{formatShiftRange(s.start, s.end)}</Text>
          <Text style={styles.site}>{location.name}</Text>
          <Text style={styles.role}>{s.role}</Text>
        </View>

        {s.status !== "cancelled" && <>
          <Text style={styles.groupLabel}>Pay Details</Text>
          <View style={styles.group}>
            <Row label="Scheduled Hours" value={`${scheduledHrs}h`} />
            <Row label="Rate" value={hourlyRate(rate)} last={rate === null && !(isCompleted && actualHrs !== null)} />
            {isCompleted && actualHrs !== null ? (
              <>
                <Row label="Actual Hours" value={`${actualHrs}h`} highlight last={rate === null} />
                {rate !== null && <Row label="Actual Earnings" value={formatCurrency(actualHrs * rate)} highlight last />}
              </>
            ) : rate !== null && (
              <Row label="Est. Earnings" value={formatCurrency(scheduledHrs * rate)} last />
            )}
          </View>
        </>}

        <Text style={styles.groupLabel}>{location.isProject ? "Project location" : "Site"}</Text>
        <View style={styles.group}>
          {location.venue && <Row label="Venue" value={location.venue} />}
          <Row label="Address" value={location.address || "Address unavailable"} />
          <Row label={location.isProject ? "On-site contact" : "Supervisor"} value={location.contact || "Unlisted"} last={!location.phone} />
          {location.phone ? <Row label="Phone" value={location.phone} last /> : null}
        </View>

        <View style={{ marginTop: 14, gap: 10 }}>
          {location.mapUrl && <Button testID="navigate-btn" variant="secondary" label="Open in Maps"
            onPress={() => openLink(location.mapUrl!)} />}
          {location.phoneUrl && <Button testID="call-supervisor" variant="secondary" label={`Call ${location.contact || location.phone}`}
            onPress={() => openLink(location.phoneUrl!)} />}
        </View>

        <Text style={styles.groupLabel}>{location.isProject ? "Project instructions" : "Site instructions"}</Text>
        <View style={styles.instructionsCard}>
          <Text style={styles.instructions}>{location.instructions || "No special instructions."}</Text>
        </View>

        {s.notes ? (
          <>
            <Text style={styles.groupLabel}>Manager Notes</Text>
            <View style={[styles.instructionsCard, styles.notesCard]}>
              <Ionicons name="information-circle-outline" size={16} color={C.accent} style={{ marginBottom: 4 }} />
              <Text style={styles.notesText}>{s.notes}</Text>
            </View>
          </>
        ) : null}

        {!s.instructions_acknowledged && s.status === "scheduled" ? (
          <View style={{ marginTop: 14 }}>
            {ackError ? <Text accessibilityRole="alert" style={styles.notesText}>{ackError}</Text> : null}
            <Button testID="ack-instructions" label={acking ? "…" : "Acknowledge Instructions"} onPress={ackInstructions} disabled={acking} />
          </View>
        ) : s.instructions_acknowledged ? (
          <View style={styles.ackedRow}>
            <Ionicons name="checkmark-circle" size={16} color="#22C55E" />
            <Text style={styles.ackedText}>Instructions acknowledged</Text>
          </View>
        ) : null}

        {s.status === "scheduled" && (
          <View style={{ marginTop: 20, gap: 10 }}>
            <Button testID="clock-in-shift" label="Go to Time Clock"
              onPress={() => router.push({ pathname: "/timeclock", params: { shift_id: s.id } })} />
            {s.swap_available && (s.swap_pending ? (
              <Button variant="secondary" label="View swap request" onPress={() => router.push("/shift-swaps")} />
            ) : (
              <Button testID="request-swap-btn" variant="secondary" label="Request Shift Swap"
                onPress={() => { setSwapError(""); setSwapModal(true); }} />
            ))}
          </View>
        )}

        {isCompleted && (
          <View style={styles.completedBanner}>
            <Ionicons name="checkmark-circle" size={20} color="#22C55E" />
            <Text style={styles.completedText}>
              {actualHrs === null ? "Shift completed" : `Clocked ${actualHrs}h`}
              {actualHrs !== null && rate !== null && ` — ${formatCurrency(actualHrs * rate)} earned`}
            </Text>
          </View>
        )}
      </ScrollView>
      <Modal visible={swapModal} transparent animationType="fade" onRequestClose={() => { if (!submittingSwap) setSwapModal(false); }}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Request Shift Swap</Text>
            <Text style={styles.modalCopy}>You keep this shift until a manager approves a volunteer. Only you and authorized managers can see your reason.</Text>
            <Text style={styles.modalLabel}>Reason (optional)</Text>
            <TextInput
              testID="swap-reason"
              style={styles.reasonInput}
              value={swapReason}
              onChangeText={setSwapReason}
              placeholder="Explain why you need coverage"
              placeholderTextColor={C.textTertiary}
              multiline
              maxLength={500}
              editable={!submittingSwap}
            />
            <Text style={styles.characterCount}>{swapReason.length}/500</Text>
            {swapError ? <Text style={styles.modalError}>{swapError}</Text> : null}
            <View style={styles.modalActions}>
              <Pressable style={styles.modalCancel} disabled={submittingSwap} onPress={() => setSwapModal(false)}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </Pressable>
              <Pressable testID="submit-swap-request" style={[styles.modalSubmit, submittingSwap && styles.disabled]} disabled={submittingSwap} onPress={submitSwapRequest}>
                {submittingSwap ? <ActivityIndicator color="#FFFFFF" size="small" /> : <Text style={styles.modalSubmitText}>Post Request</Text>}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function Row({ label, value, last, highlight }: { label: string; value?: string | null; last?: boolean; highlight?: boolean }) {
  return (
    <View style={[styles.row, !last && styles.rowBorder]}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, highlight && styles.rowValueHighlight]} numberOfLines={2}>{value ?? "—"}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 },
  title: { color: C.text, fontSize: 20, fontWeight: "600", flex: 1 },
  statusBadge: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20 },
  statusBadgeText: { fontSize: 12, fontWeight: "600" },
  hero: { paddingVertical: 20 },
  date: { color: C.textSecondary, fontSize: 13, textTransform: "uppercase", letterSpacing: 0.6 },
  time: { color: C.text, fontSize: 26, fontWeight: "600", marginTop: 4, letterSpacing: -0.3 },
  site: { color: C.text, fontSize: 17, marginTop: 10 },
  role: { color: C.textSecondary, fontSize: 14, marginTop: 2 },
  groupLabel: { color: C.textSecondary, fontSize: 12, textTransform: "uppercase", letterSpacing: 0.6, marginTop: 20, marginBottom: 8, paddingHorizontal: 4 },
  group: { backgroundColor: C.card, borderRadius: 14, paddingHorizontal: 16 },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 12 },
  rowBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.divider },
  rowLabel: { color: C.text, fontSize: 15 },
  rowValue: { color: C.textSecondary, fontSize: 14, maxWidth: "60%", textAlign: "right" },
  rowValueHighlight: { color: "#22C55E", fontWeight: "600" },
  instructionsCard: { backgroundColor: C.card, borderRadius: 14, padding: 16 },
  notesCard: { borderLeftWidth: 3, borderLeftColor: C.accent },
  instructions: { color: C.text, fontSize: 14, lineHeight: 21 },
  notesText: { color: C.text, fontSize: 14, lineHeight: 21 },
  ackedRow: { flexDirection: "row", alignItems: "center", gap: 6, justifyContent: "center", marginTop: 16 },
  ackedText: { color: C.textSecondary, fontSize: 13 },
  completedBanner: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "rgba(34,197,94,0.1)", borderRadius: 14, padding: 14, marginTop: 20 },
  completedText: { color: "#22C55E", fontSize: 14, fontWeight: "600" },
  modalOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.45)", justifyContent: "center", padding: 24 },
  modalCard: { backgroundColor: C.card, borderRadius: 18, padding: 20 },
  modalTitle: { color: C.text, fontSize: 20, fontWeight: "700" },
  modalCopy: { color: C.textSecondary, fontSize: 14, lineHeight: 20, marginTop: 8 },
  modalLabel: { color: C.text, fontSize: 13, fontWeight: "600", marginTop: 18, marginBottom: 8 },
  reasonInput: { minHeight: 100, borderWidth: 1, borderColor: C.border, borderRadius: 12, padding: 12, color: C.text, fontSize: 15, textAlignVertical: "top" },
  characterCount: { color: C.textTertiary, fontSize: 11, textAlign: "right", marginTop: 5 },
  modalError: { color: "#DC2626", fontSize: 13, marginTop: 8 },
  modalActions: { flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 18 },
  modalCancel: { borderWidth: 1, borderColor: C.border, borderRadius: 10, paddingHorizontal: 18, paddingVertical: 12 },
  modalCancelText: { color: C.text, fontSize: 14, fontWeight: "600" },
  modalSubmit: { minWidth: 124, alignItems: "center", backgroundColor: C.accent, borderRadius: 10, paddingHorizontal: 18, paddingVertical: 12 },
  modalSubmitText: { color: "#FFFFFF", fontSize: 14, fontWeight: "700" },
  disabled: { opacity: 0.6 },
});

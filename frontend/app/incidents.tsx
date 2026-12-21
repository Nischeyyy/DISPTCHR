import { LoadingState } from "@/src/components/LoadingState";
import FloatingLabelInput from "@/src/components/ui/floating-label-input";
import React, { useCallback, useRef, useState } from "react";
import { Image, View, Text, StyleSheet, ScrollView, Pressable, TextInput, KeyboardAvoidingView, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { Ionicons } from "@expo/vector-icons";
import { theme } from "@/src/theme";
import { InboxPager } from "@/src/components/InboxPager";
import { Button } from "@/src/ui";
import { createIncidentAttempt, photoPayload } from "@/src/api/incidents";
import { api } from "@/src/api/client";
import { relativeTime } from "@/src/utils/format";
import { success as hapticSuccess } from "@/src/utils/haptics";
import { errorMessage, LoadError } from "@/src/components/LoadError";

const TYPES = [
  { id: "incident", label: "Incident" },
  { id: "injury", label: "Injury" },
  { id: "lost_found", label: "Lost & Found" },
  { id: "property_damage", label: "Property" },
];
const SEVERITIES = ["low", "medium", "high", "critical"].map(id => ({
  id, label: id[0].toUpperCase() + id.slice(1),
}));

function ReportChoices({ label, prefix, options, value, disabled, onChange }: {
  label: string;
  prefix: string;
  options: typeof TYPES;
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  const choices = useRef<(React.ComponentRef<typeof Pressable> | null)[]>([]);
  return (
    <>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.chipRow} accessibilityRole="radiogroup" accessibilityLabel={label}>
        {options.map(({ id, label: name }, index) => {
          const selected = value === id;
          const keyboard: Pick<React.ComponentProps<typeof Pressable>, "tabIndex" | "onKeyDown"> = Platform.OS === "web" ? {
            tabIndex: selected && !disabled ? 0 : -1,
            onKeyDown(event) {
              if (disabled) return;
              if (event.nativeEvent.key === " ") {
                event.preventDefault();
                return; // This group only tabs to the selected option.
              }
              const step = ["ArrowRight", "ArrowDown"].includes(event.nativeEvent.key) ? 1
                : ["ArrowLeft", "ArrowUp"].includes(event.nativeEvent.key) ? -1 : 0;
              if (!step) return;
              event.preventDefault();
              const next = (index + step + options.length) % options.length;
              onChange(options[next].id);
              choices.current[next]?.focus();
            },
          } : {};
          return (
            <Pressable key={id} ref={node => { choices.current[index] = node; }} testID={`${prefix}-${id}`} disabled={disabled} {...keyboard}
              onPress={() => { if (!selected) onChange(id); }}
              style={[styles.chip, selected && styles.chipActive]}
              accessibilityLabel={name} accessibilityRole="radio" aria-checked={selected}>
              <Text style={[styles.chipText, selected && styles.chipTextActive]}>{name}</Text>
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

export default function Incidents() {
  const router = useRouter();
  const { reportId } = useLocalSearchParams<{ reportId?: string }>();
  const [selectedId, setSelectedId] = useState(
    typeof reportId === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(reportId) ? reportId : undefined
  );
  const [tab, setTab] = useState<"new" | "history">(selectedId ? "history" : "new");
  const sending = useRef(false);
  const [retry, setRetry] = useState<ReturnType<typeof createIncidentAttempt>>();
  const [history, setHistory] = useState<string[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const before = history[history.length - 1];
  const historyVersion = useRef(0);
  const [type, setType] = useState("incident");
  const [description, setDescription] = useState("");
  const [severity, setSeverity] = useState("medium");
  const [witnessName, setWitnessName] = useState("");
  const [witnessPhone, setWitnessPhone] = useState("");
  const [photos, setPhotos] = useState<{ uri: string; base64: string }[]>([]);
  const [attested, setAttested] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const locked = submitting || !!retry;
  const [items, setItems] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState("");

  const loadHistory = useCallback(async () => {
    const version = ++historyVersion.current;
    setHistoryError("");
    setHistoryLoading(true);
    try {
      const page = selectedId
        ? { incidents: [await api("/incidents/" + encodeURIComponent(selectedId))], next_cursor: null }
        : await api("/incidents?limit=20" + (before ? "&before=" + encodeURIComponent(before) : ""));
      if (version !== historyVersion.current) return;
      setItems(page.incidents);
      setNext(page.next_cursor);
    } catch (loadFailure) {
      if (version === historyVersion.current) setHistoryError(errorMessage(loadFailure, "Unable to load incident history."));
    } finally {
      if (version === historyVersion.current) setHistoryLoading(false);
    }
  }, [selectedId, before]);
  useFocusEffect(useCallback(() => {
    if (tab === "history") void loadHistory();
    return () => { historyVersion.current++; };
  }, [loadHistory, tab]));

  function edit(update: () => void) {
    if (sending.current || locked) return;
    setAttested(false);
    setError(null);
    update();
  }

  const pickPhoto = async () => {
    setError(null);
    try {
      const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.4, base64: true });
      if (r.canceled) return;
      const { uri } = r.assets[0];
      const base64 = photoPayload(r.assets[0].base64 || "");
      if (!base64) { setError("Could not read this photo. Choose another image."); return; }
      if (base64.length > 500_000) { setError("This photo is too large. Choose a smaller image (up to 375 KB)."); return; }
      edit(() => setPhotos(prev => [...prev, { uri, base64 }].slice(0, 5)));
    } catch (reason) {
      setError(errorMessage(reason, "Unable to open the photo library."));
    }
  };

  const submit = async () => {
    if (sending.current) return;
    setError(null);
    if (description.trim().length < 10) { setError("Description too short (min 10 chars)"); return; }
    if (!attested) { setError("You must certify the report before submitting it."); return; }
    sending.current = true;
    setSubmitting(true);
    try {
      const send = retry ?? createIncidentAttempt({
        type, description: description.trim(), severity,
        witness_name: witnessName || undefined, witness_contact: witnessPhone || undefined,
        photos: photos.map(photo => photo.base64),
      });
      try {
        await send();
      } catch (reason) {
        const status = (reason as { status?: number })?.status;
        if (!status || status >= 500 || status === 408) {
          setRetry(() => send);
          setError("Submission unconfirmed. Check History or retry this same report.");
          return;
        }
        setRetry(undefined);
        throw reason;
      }
      setRetry(undefined);
      setHistory([]);
      setSelectedId(undefined);
      hapticSuccess();
      setToast("Report submitted");
      setTimeout(() => setToast(null), 2500);
      setDescription(""); setWitnessName(""); setWitnessPhone(""); setPhotos([]); setAttested(false);
      setTab("history");
    } catch (reason) { setError(errorMessage(reason, "Could not submit this report.")); }
    finally { sending.current = false; setSubmitting(false); }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Pressable testID="back-btn" onPress={() => router.back()} hitSlop={12} style={{ paddingRight: 12 }} accessibilityLabel="Go back" accessibilityRole="button">
          <Ionicons name="chevron-back" size={26} color={theme.colors.text} />
        </Pressable>
        <Text style={styles.title}>Incident Report</Text>
      </View>

      <View style={styles.segmented}>
        <Pressable testID="tab-new" disabled={submitting} onPress={() => setTab("new")}
          style={[styles.segBtn, tab === "new" && styles.segActive]} accessibilityRole="button"
          accessibilityLabel="New incident" accessibilityState={{ selected: tab === "new" }}
          {...(Platform.OS === "web" && { "aria-pressed": tab === "new" })}>
          <Text style={[styles.segText, tab === "new" && styles.segTextActive]}>New</Text>
        </Pressable>
        <Pressable testID="tab-history" disabled={submitting} onPress={() => {
          if (tab === "history" && !selectedId) void loadHistory();
          setSelectedId(undefined);
          setTab("history");
        }} style={[styles.segBtn, tab === "history" && styles.segActive]} accessibilityRole="button"
          accessibilityState={{ selected: tab === "history" }}
          {...(Platform.OS === "web" && { "aria-pressed": tab === "history" })}>
          <Text style={[styles.segText, tab === "history" && styles.segTextActive]}>History</Text>
        </Pressable>
      </View>

      {tab === "new" ? (
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 60 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <ReportChoices label="Type" prefix="type" options={TYPES} value={type}
              disabled={locked} onChange={value => edit(() => setType(value))} />
            <ReportChoices label="Severity" prefix="sev" options={SEVERITIES} value={severity}
              disabled={locked} onChange={value => edit(() => setSeverity(value))} />

            <Text style={styles.label}>Description</Text>
            <TextInput
              testID="incident-description" accessibilityLabel="Description" value={description} editable={!locked} maxLength={5000} onChangeText={value => edit(() => setDescription(value))}
              placeholder="What happened? Include location, time, involved parties…"
              placeholderTextColor={theme.colors.textTertiary}
              multiline numberOfLines={5}
              style={[styles.input, { height: 120, textAlignVertical: "top" }]}
            />

            <Text style={styles.label}>Witness (optional)</Text>
            <FloatingLabelInput dark label="Name" testID="witness-name" value={witnessName} editable={!locked} maxLength={200} onChangeText={value => edit(() => setWitnessName(value))} placeholder="Name" placeholderTextColor={theme.colors.textTertiary} style={{ marginBottom: 8 }} />
            <FloatingLabelInput dark label="Phone" testID="witness-phone" value={witnessPhone} editable={!locked} maxLength={200} onChangeText={value => edit(() => setWitnessPhone(value))} placeholder="Phone" placeholderTextColor={theme.colors.textTertiary} keyboardType="phone-pad" style={{ marginBottom: 8 }} />

            <Text style={styles.label}>Photos ({photos.length}/5)</Text>
            <View style={styles.photoRow}>
              {photos.map((photo, i) => (
                <View key={i} testID={`photo-${i}`} style={styles.photoThumb}>
                  <Image source={{ uri: photo.uri }} style={styles.photoThumb} accessibilityLabel={`Photo ${i + 1}`} />
                  <Pressable accessibilityRole="button" accessibilityLabel={`Remove photo ${i + 1}`} hitSlop={6}
                    disabled={locked} style={{ position: "absolute", top: 0, right: 0, backgroundColor: theme.colors.card }}
                    onPress={() => { setPhotos(prev => prev.filter((_, index) => index !== i)); setAttested(false); }}>
                    <Ionicons name="close" size={22} color={theme.colors.text} />
                  </Pressable>
                </View>
              ))}
              {photos.length < 5 && <Pressable testID="add-photo-btn" disabled={locked} onPress={pickPhoto} style={styles.addPhoto} accessibilityLabel="Add photo" accessibilityRole="button">
                <Ionicons name="add" size={22} color={theme.colors.textSecondary} />
              </Pressable>}
            </View>

            <Text style={styles.label}>Certification</Text>
            <Pressable testID="incident-attestation" disabled={locked}
              onPress={() => setAttested(v => !v)}
              onKeyDown={Platform.OS === "web" ? event => {
                // React Native Web only maps Space to a press for buttons.
                const key = event.nativeEvent;
                if (!locked && key.key === " ") {
                  event.preventDefault();
                  if (!("repeat" in key && key.repeat)) setAttested(v => !v);
                }
              } : undefined}
              style={[styles.sigPad, attested && styles.sigPadSigned]}
              accessibilityRole="checkbox" aria-checked={attested}>
              <Text style={[styles.sigText, attested && { color: theme.colors.text }]}>
                {attested ? "✓ Certified as complete and accurate" : "I certify this report is complete and accurate to the best of my knowledge"}
              </Text>
            </Pressable>

            {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
            {retry && !submitting && (
              <Pressable accessibilityRole="button" onPress={() => {
                setRetry(undefined);
                setAttested(false);
                setError("Edits create a new submission. Check History before certifying again.");
              }}>
                <Text style={styles.label}>Edit as a new report</Text>
              </Pressable>
            )}
            <View style={{ marginTop: 20 }}>
              <Button testID="submit-incident-btn" label={submitting ? "Submitting…" : retry ? "Retry report" : "Submit Report"} onPress={submit} disabled={submitting} />
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      ) : (
        historyLoading ? <LoadingState title="Loading reports" detail="Retrieving your incident history." dark compact /> :
        historyError ? <View>
          <LoadError message={historyError} onRetry={loadHistory} />
          {(selectedId || before) && <Pressable accessibilityRole="button" onPress={() => { setSelectedId(undefined); setHistory([]); }}>
            <Text style={styles.reportLink}>View latest reports</Text>
          </Pressable>}
        </View> : <ScrollView key={selectedId ? "report-" + selectedId : before || "latest"} contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
          {selectedId && (
            <Pressable accessibilityRole="button" onPress={() => setSelectedId(undefined)}>
              <Text style={styles.reportLink}>View all reports</Text>
            </Pressable>
          )}
          {items.length === 0 && <Text style={styles.empty}>No incident reports</Text>}
          {items.map((i, idx) => {
            const statusColor =
              i.status === "resolved" ? theme.colors.verified
              : i.status === "escalated" ? theme.colors.danger
              : i.status === "under_review" ? theme.colors.accent
              : i.status === "open" ? theme.colors.warning
              : theme.colors.textTertiary;
            const severityColor =
              i.severity === "critical" ? theme.colors.danger
              : i.severity === "high" ? theme.colors.warning
              : theme.colors.textTertiary;
            return (
            <View key={i.id} testID={`hist-${i.id}`} style={[styles.histRow, idx < items.length - 1 && styles.histRowBorder]}>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 }}>
                  <View style={[styles.severityDot, { backgroundColor: severityColor }]} />
                  <Text style={styles.histType}>{(i.type || "Incident").replace(/_/g, " ")}</Text>
                </View>
                <Text style={styles.histDesc} numberOfLines={selectedId ? undefined : 2}>{i.description}</Text>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 6 }}>
                  <Text style={styles.histMeta}>{i.created_at ? selectedId ? new Date(i.created_at).toLocaleString() : relativeTime(i.created_at) : "Date unavailable"}</Text>
                  <View style={[styles.statusChip, { borderColor: statusColor }]}>
                    <Text style={[styles.statusChipText, { color: statusColor }]}>
                      {(i.status || "Unknown").replace(/_/g, " ")}
                    </Text>
                  </View>
                </View>
                {i.audit_trail?.slice(selectedId ? 0 : -1).map((event: { ts: string; by: string; status: string; note?: string }, index: number) => (
                  <Text key={index} style={styles.lastUpdate}>
                    {event.by} · {relativeTime(event.ts)} · {(event.status || "Update").replace(/_/g, " ")}
                    {event.note ? " — " + event.note : ""}
                  </Text>
                ))}
                {selectedId ? i.attestation?.statement && <Text style={styles.histDesc}>{i.attestation.statement}</Text> : (
                  <Pressable accessibilityRole="button" onPress={() => setSelectedId(i.id)}>
                    <Text style={styles.reportLink}>View report</Text>
                  </Pressable>
                )}
              </View>
            </View>
            );
          })}
          {!selectedId && <InboxPager dark history={history} next={next} navigate={setHistory} />}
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
  safe: { flex: 1, backgroundColor: theme.colors.bg },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 },
  title: { color: theme.colors.text, fontSize: 20, fontWeight: "600" },
  segmented: { flexDirection: "row", marginHorizontal: 20, backgroundColor: theme.colors.card, borderRadius: theme.radius.md, padding: 3 },
  segBtn: { flex: 1, paddingVertical: 7, alignItems: "center", borderRadius: theme.radius.sm },
  segActive: { backgroundColor: theme.colors.cardElevated },
  segText: { color: theme.colors.textSecondary, fontSize: 13 },
  segTextActive: { color: theme.colors.text, fontWeight: "500" },
  label: { color: theme.colors.textSecondary, fontSize: 12, textTransform: "uppercase", letterSpacing: 0.6, marginTop: 22, marginBottom: 8 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { paddingHorizontal: 14, height: 32, borderRadius: theme.radius.pill, backgroundColor: theme.colors.card, alignItems: "center", justifyContent: "center" },
  chipActive: { backgroundColor: theme.colors.text },
  chipText: { color: theme.colors.textSecondary, fontSize: 13 },
  chipTextActive: { color: theme.colors.bg, fontWeight: "600" },
  input: { backgroundColor: theme.colors.card, color: theme.colors.text, borderRadius: theme.radius.md, padding: 14, fontSize: 15, marginBottom: 8 },
  photoRow: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  photoThumb: { width: 66, height: 66, borderRadius: theme.radius.sm, backgroundColor: theme.colors.card, alignItems: "center", justifyContent: "center" },
  addPhoto: { width: 66, height: 66, borderRadius: theme.radius.sm, borderWidth: 1, borderStyle: "dashed", borderColor: theme.colors.border, alignItems: "center", justifyContent: "center" },
  sigPad: { padding: 20, backgroundColor: theme.colors.card, borderRadius: theme.radius.md, alignItems: "center" },
  sigPadSigned: { borderWidth: 1, borderColor: theme.colors.text },
  sigText: { color: theme.colors.textSecondary, fontSize: 14 },
  error: { color: theme.colors.error, textAlign: "center", marginTop: 10, fontSize: 13 },
  reportLink: { color: theme.colors.text, fontSize: 14, fontWeight: "600", paddingVertical: 14 },
  histRow: { paddingVertical: 16 },
  histRowBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.divider },
  histType: { color: theme.colors.text, fontSize: 15, fontWeight: "500", textTransform: "capitalize" },
  histDesc: { color: theme.colors.textSecondary, fontSize: 13, marginTop: 4, lineHeight: 18 },
  histMeta: { color: theme.colors.textTertiary, fontSize: 12, marginTop: 4, textTransform: "capitalize" },
  empty: { color: theme.colors.textSecondary, textAlign: "center", marginTop: 60, fontSize: 15 },
  severityDot: { width: 8, height: 8, borderRadius: 4 },
  statusChip: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 7, paddingVertical: 2 },
  statusChipText: { fontSize: 11, fontWeight: "500" as const, textTransform: "capitalize" as const },
  lastUpdate: { color: theme.colors.textTertiary, fontSize: 11, marginTop: 4, fontStyle: "italic" as const },
  toast: { position: "absolute", bottom: 30, left: 20, right: 20, backgroundColor: theme.colors.card, padding: 12, borderRadius: theme.radius.md, alignItems: "center" },
  toastText: { color: theme.colors.text, fontSize: 14 },
});

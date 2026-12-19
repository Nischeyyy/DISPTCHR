import FloatingLabelInput from "@/src/components/ui/floating-label-input";
import React, { useCallback, useState } from "react";
import { Image, View, Text, StyleSheet, ScrollView, Pressable, TextInput, KeyboardAvoidingView, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { Ionicons } from "@expo/vector-icons";
import { theme } from "@/src/theme";
import { Button } from "@/src/ui";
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
const SEVERITIES = ["low", "medium", "high", "critical"];

export default function Incidents() {
  const router = useRouter();
  const [tab, setTab] = useState<"new" | "history">("new");
  const [type, setType] = useState("incident");
  const [description, setDescription] = useState("");
  const [severity, setSeverity] = useState("medium");
  const [witnessName, setWitnessName] = useState("");
  const [witnessPhone, setWitnessPhone] = useState("");
  const [photos, setPhotos] = useState<{ uri: string; base64: string }[]>([]);
  const [attested, setAttested] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [items, setItems] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState("");

  const loadHistory = useCallback(async () => {
    setHistoryError("");
    try {
      const d = await api("/incidents");
      setItems(d.incidents);
    } catch (loadFailure) {
      setHistoryError(errorMessage(loadFailure, "Unable to load incident history."));
    }
  }, []);
  useFocusEffect(useCallback(() => { loadHistory(); }, [loadHistory]));

  const pickPhoto = async () => {
    setError(null);
    try {
      const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.4, base64: true });
      if (r.canceled) return;
      const { uri, base64 } = r.assets[0];
      if (!base64) { setError("Could not read this photo. Choose another image."); return; }
      if (base64.length > 500_000) { setError("This photo is too large. Choose a smaller image (up to 375 KB)."); return; }
      setPhotos(prev => [...prev, { uri, base64 }].slice(0, 5));
      setAttested(false);
    } catch (reason) {
      setError(errorMessage(reason, "Unable to open the photo library."));
    }
  };

  const submit = async () => {
    setError(null);
    if (description.trim().length < 10) { setError("Description too short (min 10 chars)"); return; }
    if (!attested) { setError("You must certify the report before submitting it."); return; }
    setSubmitting(true);
    try {
      await api("/incidents", { method: "POST", body: {
        type, description: description.trim(), severity,
        witness_name: witnessName || undefined, witness_contact: witnessPhone || undefined,
        photos: photos.map(photo => photo.base64), attested: true,
      } });
      hapticSuccess();
      setToast("Report submitted");
      setTimeout(() => setToast(null), 2500);
      setDescription(""); setWitnessName(""); setWitnessPhone(""); setPhotos([]); setAttested(false);
      setTab("history");
      await loadHistory();
    } catch (e: any) { setError(e.message); }
    finally { setSubmitting(false); }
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
        <Pressable testID="tab-new" onPress={() => setTab("new")} style={[styles.segBtn, tab === "new" && styles.segActive]} accessibilityLabel="New incident" accessibilityRole="tab" accessibilityState={{ selected: tab === "new" }}>
          <Text style={[styles.segText, tab === "new" && styles.segTextActive]}>New</Text>
        </Pressable>
        <Pressable testID="tab-history" onPress={() => setTab("history")} style={[styles.segBtn, tab === "history" && styles.segActive]} accessibilityLabel="Incident history" accessibilityRole="tab" accessibilityState={{ selected: tab === "history" }}>
          <Text style={[styles.segText, tab === "history" && styles.segTextActive]}>History · {items.length}</Text>
        </Pressable>
      </View>

      {tab === "new" ? (
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 60 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Text style={styles.label}>Type</Text>
            <View style={styles.chipRow}>
              {TYPES.map((t) => (
                <Pressable key={t.id} testID={`type-${t.id}`} onPress={() => setType(t.id)} style={[styles.chip, type === t.id && styles.chipActive]} accessibilityLabel={t.label} accessibilityRole="radio" accessibilityState={{ checked: type === t.id }}>
                  <Text style={[styles.chipText, type === t.id && styles.chipTextActive]}>{t.label}</Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.label}>Severity</Text>
            <View style={styles.chipRow}>
              {SEVERITIES.map((s) => (
                <Pressable key={s} testID={`sev-${s}`} onPress={() => setSeverity(s)} style={[styles.chip, severity === s && styles.chipActive]} accessibilityLabel={s[0].toUpperCase() + s.slice(1)} accessibilityRole="radio" accessibilityState={{ checked: severity === s }}>
                  <Text style={[styles.chipText, severity === s && styles.chipTextActive]}>{s[0].toUpperCase() + s.slice(1)}</Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.label}>Description</Text>
            <TextInput
              testID="incident-description" value={description} onChangeText={setDescription}
              placeholder="What happened? Include location, time, involved parties…"
              placeholderTextColor={theme.colors.textTertiary}
              multiline numberOfLines={5}
              style={[styles.input, { height: 120, textAlignVertical: "top" }]}
            />

            <Text style={styles.label}>Witness (optional)</Text>
            <FloatingLabelInput dark label="Name" testID="witness-name" value={witnessName} onChangeText={setWitnessName} placeholder="Name" placeholderTextColor={theme.colors.textTertiary} style={{ marginBottom: 8 }} />
            <FloatingLabelInput dark label="Phone" testID="witness-phone" value={witnessPhone} onChangeText={setWitnessPhone} placeholder="Phone" placeholderTextColor={theme.colors.textTertiary} keyboardType="phone-pad" style={{ marginBottom: 8 }} />

            <Text style={styles.label}>Photos ({photos.length}/5)</Text>
            <View style={styles.photoRow}>
              {photos.map((photo, i) => (
                <View key={i} testID={`photo-${i}`} style={styles.photoThumb}>
                  <Image source={{ uri: photo.uri }} style={styles.photoThumb} accessibilityLabel={`Photo ${i + 1}`} />
                  <Pressable accessibilityRole="button" accessibilityLabel={`Remove photo ${i + 1}`} hitSlop={6}
                    disabled={submitting} style={{ position: "absolute", top: 0, right: 0, backgroundColor: theme.colors.card }}
                    onPress={() => { setPhotos(prev => prev.filter((_, index) => index !== i)); setAttested(false); }}>
                    <Ionicons name="close" size={22} color={theme.colors.text} />
                  </Pressable>
                </View>
              ))}
              {photos.length < 5 && <Pressable testID="add-photo-btn" disabled={submitting} onPress={pickPhoto} style={styles.addPhoto} accessibilityLabel="Add photo" accessibilityRole="button">
                <Ionicons name="add" size={22} color={theme.colors.textSecondary} />
              </Pressable>}
            </View>

            <Text style={styles.label}>Certification</Text>
            <Pressable testID="incident-attestation" onPress={() => setAttested((v) => !v)} style={[styles.sigPad, attested && styles.sigPadSigned]} accessibilityLabel={attested ? "Report certified. Tap to withdraw certification." : "Certify this incident report."} accessibilityRole="checkbox" accessibilityState={{ checked: attested }}>
              <Text style={[styles.sigText, attested && { color: theme.colors.text }]}>
                {attested ? "✓ Certified as complete and accurate" : "I certify this report is complete and accurate to the best of my knowledge"}
              </Text>
            </Pressable>

            {error && <Text style={styles.error}>{error}</Text>}
            <View style={{ marginTop: 20 }}>
              <Button testID="submit-incident-btn" label={submitting ? "Submitting…" : "Submit Report"} onPress={submit} disabled={submitting} />
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      ) : (
        historyError ? <LoadError message={historyError} onRetry={loadHistory} /> : <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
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
                  <Text style={styles.histType}>{i.type.replace(/_/g, " ")}</Text>
                </View>
                <Text style={styles.histDesc} numberOfLines={2}>{i.description}</Text>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 6 }}>
                  <Text style={styles.histMeta}>{relativeTime(i.created_at)}</Text>
                  <View style={[styles.statusChip, { borderColor: statusColor }]}>
                    <Text style={[styles.statusChipText, { color: statusColor }]}>
                      {i.status.replace(/_/g, " ")}
                    </Text>
                  </View>
                </View>
                {i.audit_trail && i.audit_trail.length > 0 && (
                  <Text style={styles.lastUpdate}>
                    {i.audit_trail[i.audit_trail.length - 1].by} — {i.audit_trail[i.audit_trail.length - 1].note || i.audit_trail[i.audit_trail.length - 1].status}
                  </Text>
                )}
              </View>
            </View>
            );
          })}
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

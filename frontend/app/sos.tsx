import React, { useState, useEffect, useRef } from "react";
import {
  View, Text, StyleSheet, Pressable, TextInput,
  Animated, Vibration, Platform, ScrollView, ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as Location from "expo-location";
import { Ionicons } from "@expo/vector-icons";
import { theme } from "@/src/theme";
import { createSosAttempt, readSosStatus, type AlertStatus } from "@/src/api/sos";
import { formatDateTime } from "@/src/utils/format";

type Phase = "standby" | "confirm" | "sending";

export default function SOSScreen() {
  const { alertId } = useLocalSearchParams<{ alertId?: string }>();
  if (alertId) return <SosStatus key={alertId} id={alertId} />;
  return <NewSos />;
}

function SosStatus({ id, initial }: { id: string; initial?: AlertStatus }) {
  const router = useRouter();
  const [alert, setAlert] = useState(initial);
  const [stale, setStale] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (initial?.status === "resolved") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const current = await readSosStatus(id);
        if (cancelled) return;
        setStale(false);
        setAlert(current);
        if (current.status === "resolved") return;
      } catch {
        if (!cancelled) setStale(true);
      }
      if (!cancelled) timer = setTimeout(poll, 5000);
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [id, initial, refresh]);

  const active = alert?.status === "active";
  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <ScrollView contentContainerStyle={styles.sentContainer}>
        {alert ? (
          <>
            <Ionicons name={active ? "warning" : "checkmark-circle"} size={72} color={active ? theme.colors.danger : theme.colors.verified} />
            <Text style={styles.sentTitle} accessibilityLiveRegion="polite">
              {alert.status === "resolved" ? "SOS closed" : alert.status === "acknowledged" ? "SOS acknowledged" : "SOS recorded"}
            </Text>
            <Text style={styles.sentSub}>Recorded {formatDateTime(alert.created_at)}</Text>
            <Text style={styles.sentSub}>
              {alert.status === "resolved" ? "A supervisor closed your alert."
                : alert.status === "acknowledged" ? "A supervisor acknowledged your alert."
                : alert.dispatch === "unassigned" ? "No authorized supervisor is assigned. Contact dispatch directly."
                : alert.dispatch === "portal_only" ? "Alert recorded in the portal only. Contact your supervisor directly."
                : "Waiting for a supervisor to acknowledge your alert."}
            </Text>
            {alert.location_available !== undefined && <Text style={styles.sentSub}>
              {alert.location_available ? "GPS coordinates included." : "GPS unavailable."}
            </Text>}
          </>
        ) : !stale && <ActivityIndicator accessibilityLabel="Checking SOS status" size="large" />}
        {stale && <>
          <Text accessibilityRole="alert" style={styles.error}>Unable to refresh the alert status. Contact your supervisor directly.</Text>
          <Pressable onPress={() => setRefresh(value => value + 1)} accessibilityRole="button" style={styles.doneBtn}>
            <Text style={styles.doneBtnText}>Check again</Text>
          </Pressable>
        </>}
        <Text style={styles.sentSub}>In immediate danger, call emergency services.</Text>
        <Pressable style={styles.doneBtn} onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)")} accessibilityRole="button">
          <Text style={styles.doneBtnText}>Back to App</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

function NewSos() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("standby");
  const [message, setMessage] = useState("");
  const [recorded, setRecorded] = useState<AlertStatus & { id: string }>();
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<ReturnType<typeof createSosAttempt> | null>(null);
  const busy = useRef(false);
  const [pulseAnim] = useState(() => new Animated.Value(1));

  useEffect(() => {
    if (phase !== "standby") return;
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1.18, duration: 800, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 1, duration: 800, useNativeDriver: true }),
      ])
    );
    pulse.start();
    return () => pulse.stop();
  }, [pulseAnim, phase]);

  const getLocation = async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status === "granted") {
        const l = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
        return { latitude: l.coords.latitude, longitude: l.coords.longitude };
      }
    } catch {
      // The emergency alert must still be sent when the device cannot resolve GPS.
    }
    return null;
  };

  const pressSOS = () => {
    setPhase("confirm");
    if (Platform.OS !== "web") Vibration.vibrate(200);
  };

  const cancelSOS = () => {
    setPhase("standby");
    setMessage("");
    setError(null);
    attempt.current = null;
  };

  const sendSOS = async () => {
    if (busy.current) return;
    busy.current = true;
    setPhase("sending");
    setError(null);
    try {
      attempt.current ??= createSosAttempt(message, getLocation);
      const created = await attempt.current();
      attempt.current = null;
      setRecorded(created);
      if (Platform.OS !== "web") Vibration.vibrate([0, 100, 100, 100]);
    } catch {
      setError("Could not confirm the SOS. Retry with the same details or check your inbox. Contact your supervisor directly. In immediate danger, call emergency services.");
      setPhase("confirm");
    } finally {
      busy.current = false;
    }
  };

  if (recorded) return <SosStatus id={recorded.id} initial={recorded} />;

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Go back" accessibilityRole="button">
          <Ionicons name="chevron-back" size={26} color={theme.colors.text} />
        </Pressable>
        <Text style={styles.title}>Emergency SOS</Text>
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {phase === "standby" && (
          <>
            <Text style={styles.hint}>
              Press and hold the button below to send an emergency alert to authorized supervisors. The app will include GPS when available.
            </Text>
            <View style={styles.sosWrapper}>
              <Animated.View style={[styles.sosPulse, { transform: [{ scale: pulseAnim }] }]} />
              <Pressable
                onLongPress={pressSOS}
                delayLongPress={800}
                style={styles.sosBtn}
                accessible
                accessibilityLabel="Emergency SOS. Hold to activate."
                accessibilityRole="button"
              >
                <Text style={styles.sosBtnLabel}>SOS</Text>
                <Text style={styles.sosBtnSub}>Hold 1 second</Text>
              </Pressable>
            </View>
            <Text style={styles.footer}>
              This files a critical incident report. In immediate danger, call emergency services.
            </Text>
          </>
        )}

        {(phase === "confirm" || phase === "sending") && (
          <>
            <View style={styles.confirmBox}>
              <Ionicons name="warning" size={30} color={theme.colors.danger} />
              <Text style={styles.confirmTitle}>Send Emergency Alert?</Text>
              <Text style={styles.confirmSub}>
                This sends an alert to the Manager Portal with your GPS coordinates when available. Check for a supervisor’s acknowledgement.
              </Text>
            </View>

            <Text style={styles.fieldLabel}>Add a message (optional)</Text>
            <TextInput
              style={styles.messageInput}
              value={message}
              onChangeText={setMessage}
              placeholder="e.g. Intruder on floor 3, need backup now"
              placeholderTextColor={theme.colors.textTertiary}
              multiline
              numberOfLines={3}
              maxLength={500}
              editable={phase !== "sending" && !error}
            />

            {error && <Text style={styles.error}>{error}</Text>}

            <View style={styles.confirmActions}>
              {phase === "sending" ? (
                <View style={{ alignItems: "center", paddingVertical: 20 }}>
                  <ActivityIndicator color={theme.colors.danger} size="large" />
                  <Text style={{ color: theme.colors.textSecondary, marginTop: 12, fontSize: 14 }}>Sending alert…</Text>
                </View>
              ) : (
                <>
                  <Pressable style={styles.sendBtn} onPress={sendSOS} accessibilityLabel={error ? "Retry SOS" : "Send SOS Now"} accessibilityRole="button">
                    <Ionicons name="alert-circle" size={20} color="#fff" />
                    <Text style={styles.sendBtnText}>{error ? "Retry SOS" : "Send SOS Now"}</Text>
                  </Pressable>
                  <Pressable style={styles.cancelBtn} onPress={cancelSOS} accessibilityLabel={error ? "Back to standby" : "Cancel SOS"} accessibilityRole="button">
                    <Text style={styles.cancelBtnText}>{error ? "Back to standby" : "Cancel"}</Text>
                  </Pressable>
                </>
              )}
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.colors.bg },
  header: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12,
  },
  title: { color: theme.colors.text, fontSize: 20, fontWeight: "600" },
  content: { padding: 24, alignItems: "center", paddingBottom: 60 },
  hint: {
    color: theme.colors.textSecondary, fontSize: 15, textAlign: "center",
    lineHeight: 22, marginBottom: 52, maxWidth: 300,
  },
  sosWrapper: { alignItems: "center", justifyContent: "center", marginBottom: 52 },
  sosPulse: {
    position: "absolute",
    width: 200, height: 200, borderRadius: 100,
    backgroundColor: "rgba(255,69,58,0.15)",
  },
  sosBtn: {
    width: 160, height: 160, borderRadius: 80,
    backgroundColor: theme.colors.danger,
    alignItems: "center", justifyContent: "center",
    shadowColor: theme.colors.danger,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.6,
    shadowRadius: 24,
    elevation: 16,
  },
  sosBtnLabel: { color: "#fff", fontSize: 40, fontWeight: "800", letterSpacing: 1 },
  sosBtnSub: { color: "rgba(255,255,255,0.65)", fontSize: 12, marginTop: 4 },
  footer: {
    color: theme.colors.textTertiary, fontSize: 13, textAlign: "center",
    lineHeight: 19, maxWidth: 280,
  },
  confirmBox: {
    backgroundColor: "rgba(255,69,58,0.07)",
    borderWidth: 1, borderColor: "rgba(255,69,58,0.28)",
    borderRadius: theme.radius.lg,
    padding: 20, alignItems: "center", gap: 10,
    marginBottom: 28, width: "100%",
  },
  confirmTitle: { color: theme.colors.text, fontSize: 20, fontWeight: "700" },
  confirmSub: {
    color: theme.colors.textSecondary, fontSize: 14,
    textAlign: "center", lineHeight: 20,
  },
  fieldLabel: {
    color: theme.colors.textSecondary, fontSize: 12,
    textTransform: "uppercase", letterSpacing: 0.6,
    alignSelf: "flex-start", marginBottom: 8,
  },
  messageInput: {
    backgroundColor: theme.colors.card, color: theme.colors.text,
    borderRadius: theme.radius.md, padding: 14, fontSize: 15,
    width: "100%", textAlignVertical: "top", minHeight: 90, marginBottom: 8,
  },
  error: { color: theme.colors.danger, fontSize: 13, textAlign: "center", marginBottom: 12 },
  confirmActions: { width: "100%", gap: 12, marginTop: 12 },
  sendBtn: {
    backgroundColor: theme.colors.danger,
    borderRadius: theme.radius.md, paddingVertical: 16,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
  },
  sendBtnText: { color: "#fff", fontSize: 17, fontWeight: "700" },
  cancelBtn: { paddingVertical: 14, alignItems: "center" },
  cancelBtnText: { color: theme.colors.textSecondary, fontSize: 16 },
  sentContainer: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 36, gap: 16 },
  sentTitle: { color: theme.colors.text, fontSize: 32, fontWeight: "700" },
  sentSub: {
    color: theme.colors.textSecondary, fontSize: 16,
    textAlign: "center", lineHeight: 24, marginBottom: 16,
  },
  doneBtn: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.radius.md,
    paddingHorizontal: 40, paddingVertical: 14,
  },
  doneBtnText: { color: theme.colors.text, fontSize: 16, fontWeight: "600" },
});

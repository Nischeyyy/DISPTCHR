import { LoadingState } from "@/src/components/LoadingState";
import { Alert } from "@/src/components/ui/alert";
import GlassSwitch from "@/src/components/ui/toggle-switch-glass";
import React, { useState, useCallback } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useAuth } from "@/src/auth/AuthContext";
import { setLocationSharing, stopDutyLocationTracking } from "@/src/background/locationTracking";
import { api } from "@/src/api/client";
import { errorMessage, LoadError } from "@/src/components/LoadError";

// ─── Light palette (matches Profile / Schedule) ─────────────────────────────
const C = {
  bg: "#F2F2F7",
  card: "#FFFFFF",
  border: "#E5E5EA",
  divider: "#E5E5EA",
  text: "#0B0B0C",
  textSecondary: "#6C6C70",
  textTertiary: "#AEAEB2",
  accent: "#0A84FF",
  red: "#E13B3B",
};

function ToggleRow({ icon, label, value, onChange, disabled, last }: { disabled: boolean; icon: any; label: string; value: boolean; onChange: (v: boolean) => void; last?: boolean }) {
  return (
    <View style={[styles.row, !last && styles.rowBorder]}>
      <Ionicons name={icon} size={19} color={C.text} style={{ marginRight: 14 }} />
      <Text style={styles.rowLabel}>{label}</Text>
      <GlassSwitch disabled={disabled} label={label} value={value} onChange={onChange} />
    </View>
  );
}

function NavRow({ icon, label, onPress, last, danger, testID }: any) {
  return (
    <Pressable testID={testID} onPress={onPress} style={[styles.row, !last && styles.rowBorder]}>
      <Ionicons name={icon} size={19} color={danger ? C.red : C.text} style={{ marginRight: 14 }} />
      <Text style={[styles.rowLabel, danger && { color: C.red }]}>{label}</Text>
      {!danger && <Ionicons name="chevron-forward" size={14} color={C.textTertiary} />}
    </Pressable>
  );
}

export default function Settings() {
  const router = useRouter();
  const { logout, user } = useAuth();
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [pushEnabled, setPushEnabled] = useState(true);
  const [reminders, setReminders] = useState(true);
  const [replies, setReplies] = useState(true);
  const [locationEnabled, setLocationEnabled] = useState(true);

  const load = useCallback(async () => {
    setLoaded(false);
    setLoadError("");
    try {
      const settings = await api("/settings");
      setPushEnabled(settings.push_notifications);
      setReminders(settings.shift_reminders);
      setReplies(settings.community_notifications);
      setLocationEnabled(settings.location_sharing);
      if (settings.location_sharing === false) await stopDutyLocationTracking().catch(() => undefined);
    } catch (error) {
      setLoadError(errorMessage(error, "Unable to load settings."));
    } finally {
      setLoaded(true);
    }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const updateSetting = async (key: "push_notifications" | "shift_reminders" | "community_notifications" | "location_sharing", value: boolean) => {
    if (saving) return;
    setSaving(true);
    try {
      if (key === "location_sharing") {
        const stopped = await setLocationSharing(value);
        setLocationEnabled(value);
        if (!stopped) Alert.alert("Sharing is off", "The server stopped accepting updates. Turn off location access in device settings to stop the phone’s GPS task.");
      } else {
        const saved = await api("/settings", { method: "PUT", body: { [key]: value } });
        setPushEnabled(saved.push_notifications);
        setReminders(saved.shift_reminders);
        setReplies(saved.community_notifications);
      }
    } catch (error) {
      Alert.alert("Setting not saved", errorMessage(error, "Unable to save this setting."));
      await load();
    } finally {
      setSaving(false);
    }
  };

  if (!loaded) {
    return (
      <SafeAreaView style={[styles.safe, { alignItems: "center", justifyContent: "center" }]} edges={["top"]}>
        <LoadingState title="Loading settings" detail="Retrieving your preferences." />
      </SafeAreaView>
    );
  }

  if (loadError) {
    return <SafeAreaView style={styles.safe} edges={["top"]}><LoadError message={loadError} onRetry={load} /></SafeAreaView>;
  }

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Pressable testID="back-btn" onPress={() => router.back()} hitSlop={12} style={{ paddingRight: 12 }}>
          <Ionicons name="chevron-back" size={26} color={C.text} />
        </Pressable>
        <Text style={styles.title}>Settings</Text>
      </View>

      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
        <Text style={styles.sectionLabel}>Notifications and privacy</Text>
        <View style={styles.card}>
          <ToggleRow disabled={saving} icon="notifications-outline" label="Push Notifications" value={pushEnabled} onChange={(v) => updateSetting("push_notifications", v)} />
          <ToggleRow disabled={saving} icon="alarm-outline" label="Shift Reminders" value={reminders} onChange={(v) => updateSetting("shift_reminders", v)} />
          <ToggleRow disabled={saving} icon="chatbubbles-outline" label="Community Replies" value={replies} onChange={(v) => updateSetting("community_notifications", v)} last />
        </View>
        <Text style={styles.note}>
          Get a reminder an hour before your shift and a notice when someone comments on your post.
          Turning off push keeps these updates in the app.
        </Text>
        <View style={styles.card}>
          <ToggleRow disabled={saving} icon="location-outline" label="Shift Location Tracking" value={locationEnabled} onChange={(v) => updateSetting("location_sharing", v)} last />
        </View>

        <Text style={styles.note}>
          {locationEnabled ? "While clocked in, you share live updates with authorized managers. Open Time Clock to resume sharing after enabling it." : "Live location sharing is off."}
          {" "}Clock-in and clock-out still use your location to verify attendance.
        </Text>

        <Text style={styles.sectionLabel}>Account</Text>
        <View style={styles.card}>
          <NavRow testID="go-employment" icon="briefcase-outline" label="Employment Details" onPress={() => router.push("/employment")} />
          <NavRow testID="go-payroll" icon="cash-outline" label="Payroll" onPress={() => router.push("/payroll")} />
          <NavRow testID="go-change-password" icon="lock-closed-outline" label="Change Password" onPress={() => router.push("/change-password" as any)} last />
        </View>

        <Text style={styles.sectionLabel}>About</Text>
        <View style={styles.card}>
          <View style={[styles.row, styles.rowBorder]}>
            <Ionicons name="information-circle-outline" size={19} color={C.text} style={{ marginRight: 14 }} />
            <Text style={styles.rowLabel}>Version</Text>
            <Text style={styles.rowValue}>1.0.0</Text>
          </View>
          <View style={[styles.row]}>
            <Ionicons name="mail-outline" size={19} color={C.text} style={{ marginRight: 14 }} />
            <Text style={styles.rowLabel}>Signed in as</Text>
            <Text style={styles.rowValue} numberOfLines={1}>{user?.email || "—"}</Text>
          </View>
        </View>

        <View style={styles.card}>
          <NavRow testID="settings-logout-btn" icon="log-out-outline" label="Sign Out" onPress={logout} last danger />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 },
  title: { color: C.text, fontSize: 20, fontWeight: "600" },

  note: { color: C.textSecondary, fontSize: 13, lineHeight: 18, marginHorizontal: 10 },
  sectionLabel: { color: C.textSecondary, fontSize: 13, fontWeight: "500", marginTop: 20, marginBottom: 8 },

  card: { backgroundColor: C.card, borderRadius: 14, paddingHorizontal: 16, marginBottom: 8, shadowColor: "#000", shadowOpacity: 0.04, shadowRadius: 4, shadowOffset: { width: 0, height: 1 } },
  row: { flexDirection: "row", alignItems: "center", paddingVertical: 14 },
  rowBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.divider },
  rowLabel: { flex: 1, color: C.text, fontSize: 15 },
  rowValue: { color: C.textSecondary, fontSize: 13, maxWidth: 180 },
});

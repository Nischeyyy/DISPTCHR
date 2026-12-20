import { Alert } from "@/src/components/ui/alert";
import FloatingLabelInput from "@/src/components/ui/floating-label-input";
import React, { useState } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable, ActivityIndicator } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { api } from "@/src/api/client";
import { useAuth } from "@/src/auth/AuthContext";
import { success as hapticSuccess } from "@/src/utils/haptics";

// ─── Light palette (matches Profile / Schedule / Settings) ──────────────────
const C = {
  bg: "#F2F2F7",
  card: "#FFFFFF",
  border: "#E5E5EA",
  divider: "#E5E5EA",
  text: "#0B0B0C",
  textSecondary: "#6C6C70",
  textTertiary: "#AEAEB2",
  accent: "#151515",
  red: "#B42318",
};

export default function ChangePassword() {
  const router = useRouter();
  const { logout } = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (submitting) return;
    setError(null);
    if (!currentPassword) { setError("Enter your current password"); return; }
    if (newPassword.length < 12) { setError("New password must be at least 12 characters"); return; }
    if (newPassword.length > 128) { setError("New password must be at most 128 characters"); return; }
    if (newPassword !== confirmPassword) { setError("New passwords do not match"); return; }
    setSubmitting(true);
    try {
      await api("/auth/change-password", {
        method: "POST",
        body: { current_password: currentPassword, new_password: newPassword },
      });
      hapticSuccess();
      await logout();
      Alert.alert("Password updated", "Sign in again with your new password.");
    } catch (e: any) {
      setError(e.message || "Could not update password");
    }
    setSubmitting(false);
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <Pressable testID="back-btn" accessibilityRole="button" accessibilityLabel="Back" disabled={submitting}
          onPress={() => router.canGoBack() ? router.back() : router.replace("/settings")}
          style={{ width: 44, height: 44, justifyContent: "center" }}>
          <Ionicons name="chevron-back" size={26} color={C.text} />
        </Pressable>
        <Text style={styles.title}>Change Password</Text>
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <Text style={styles.hint}>Use 12 to 128 characters. You’ll sign in again after changing your password.</Text>
        <View style={styles.card}>
          <View style={[styles.field, styles.fieldBorder]}>
            <FloatingLabelInput label="Current password"
              testID="current-password-input"
              autoComplete="current-password" autoCapitalize="none" autoCorrect={false} editable={!submitting}
              value={currentPassword}
              onChangeText={setCurrentPassword}
              secureTextEntry
              placeholder="••••••••"
              placeholderTextColor={C.textTertiary}
              />
          </View>
          <View style={[styles.field, styles.fieldBorder]}>
            <FloatingLabelInput label="New password"
              testID="new-password-input"
              autoComplete="new-password" autoCapitalize="none" autoCorrect={false} editable={!submitting}
              value={newPassword}
              onChangeText={setNewPassword}
              secureTextEntry
              placeholder="12–128 characters"
              placeholderTextColor={C.textTertiary}
              />
          </View>
          <View style={styles.field}>
            <FloatingLabelInput label="Confirm new password"
              testID="confirm-password-input"
              autoComplete="new-password" autoCapitalize="none" autoCorrect={false} editable={!submitting}
              returnKeyType="go" onSubmitEditing={submit}
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              secureTextEntry
              placeholder="Re-enter new password"
              placeholderTextColor={C.textTertiary}
              />
          </View>
        </View>

        {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}

        <Pressable
          testID="submit-password-btn"
          onPress={submit}
          accessibilityRole="button" accessibilityLabel="Update Password" accessibilityState={{ busy: submitting, disabled: submitting }}
          disabled={submitting}
          style={[styles.submitBtn, submitting && styles.submitBtnDisabled]}
        >
          {submitting
            ? <ActivityIndicator color="#FFFFFF" />
            : <Text style={styles.submitBtnText}>Update Password</Text>}
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  header: { alignSelf: "center", width: "100%", maxWidth: 520, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 },
  content: { alignSelf: "center", width: "100%", maxWidth: 520, paddingHorizontal: 20, paddingBottom: 40 },
  hint: { fontSize: 14, lineHeight: 21, color: "#52565D" },
  title: { color: C.text, fontSize: 20, fontWeight: "600" },

  card: { backgroundColor: C.card, borderRadius: 14, paddingHorizontal: 16, marginTop: 12, marginBottom: 16, shadowColor: "#000", shadowOpacity: 0.04, shadowRadius: 4, shadowOffset: { width: 0, height: 1 } },
  field: { paddingVertical: 12 },
  fieldBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.divider },

  error: { color: C.red, fontSize: 13, marginBottom: 12, paddingHorizontal: 4 },

  submitBtn: { backgroundColor: C.accent, borderRadius: 14, paddingVertical: 15, alignItems: "center" },
  submitBtnDisabled: { opacity: 0.7 },
  submitBtnText: { color: "#FFFFFF", fontSize: 15, fontWeight: "600" },
});

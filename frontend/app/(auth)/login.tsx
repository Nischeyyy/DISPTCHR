import React, { useEffect, useState } from "react";
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Pressable,
  Image,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAuth } from "@/src/auth/AuthContext";
import { useRouter } from "expo-router";
import { api } from "@/src/api/client";

// ── Light-theme palette (auth screens only) ───────────────────────────────────
const W = {
  bg: "#FFFFFF",
  input: "#F2F2F7",
  border: "#E5E5EA",
  text: "#000000",
  textSecondary: "#6C6C70",
  textTertiary: "#AEAEB2",
  danger: "#FF3B30",
};

export default function Login() {
  const router = useRouter();
  const { login, sessionExpired, clearSessionExpired } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [requestingCode, setRequestingCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetMessage, setResetMessage] = useState<string | null>(null);

  const [company, setCompany] = useState("");
  useEffect(() => {
    let active = true;
    api<{ display: string }>("/organization", { auth: false, timeoutMs: 8000 })
      .then(data => {
        if (active && typeof data?.display === "string") setCompany(data.display);
      })
      .catch(() => { /* Network errors must not block the sign-in form. */ });
    return () => { active = false; };
  }, []);

  const requestPasswordReset = async () => {
    setError(null);
    setResetMessage(null);
    if (!email.trim()) {
      setError("Enter your work email first.");
      return;
    }
    setRequestingCode(true);
    try {
      await api('/auth/forgot-password', { method: 'POST', body: { email: email.trim() }, auth: false });
      setResetMessage("If you have an active guard account, check your work email for a link and code. Only the latest code works.");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setRequestingCode(false);
    }
  };

  const submit = async () => {
    setError(null);
    clearSessionExpired();
    setLoading(true);
    try {
      await login(email.trim(), password);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={{ flex: 1 }}
      >
        <ScrollView
          contentContainerStyle={styles.container}
          keyboardShouldPersistTaps="handled"
        >
          {/* ── Brand ── */}
          <View style={styles.brandWrap}>
            <Image
              source={require("../../assets/images/disptchr-hawk.png")}
              style={styles.logo}
              resizeMode="contain"
            />
            <Text style={styles.wordmark}>{company || "disptchr"}</Text>
          </View>

          {/* ── Context ── */}
          <Text style={styles.context}>
            Access your shifts, payroll and credentials.
          </Text>

          {/* ── Session expired ── */}
          {sessionExpired && (
            <View style={styles.sessionBanner}>
              <Text style={styles.sessionText}>
                Your session expired. Please sign in again.
              </Text>
            </View>
          )}

          {/* ── Form ── */}
          <View style={styles.form}>
            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Email</Text>
              <TextInput
                testID="login-email-input"
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                autoComplete="email"
                keyboardType="email-address"
                placeholder="you@example.com"
                placeholderTextColor={W.textTertiary}
                style={styles.input}
              />
            </View>

            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Password</Text>
              <TextInput
                testID="login-password-input"
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                placeholder="••••••••"
                placeholderTextColor={W.textTertiary}
                style={styles.input}
              />
              <View style={styles.resetActions}>
                <Pressable accessibilityRole="button" style={styles.forgotWrap} onPress={() => router.push("/reset-password")} disabled={loading || requestingCode}>
                  <Text style={styles.forgotText}>Enter reset code</Text>
                </Pressable>
                <Pressable accessibilityRole="button" style={styles.forgotWrap} onPress={requestPasswordReset} disabled={loading || requestingCode}>
                  <Text style={styles.forgotText}>{requestingCode ? "Requesting…" : "Forgot Password?"}</Text>
                </Pressable>
              </View>
            </View>

            {error && <Text style={styles.error}>{error}</Text>}
            {resetMessage && <Text style={styles.resetMessage}>{resetMessage}</Text>}
          </View>

          {/* ── Sign In button ── */}
          <Pressable
            testID="login-submit-button"
            onPress={submit}
            disabled={loading || requestingCode || !email || !password}
            style={({ pressed }) => [
              styles.signInBtn,
              (loading || requestingCode || !email || !password) && styles.signInBtnDisabled,
              pressed && styles.signInBtnPressed,
            ]}
          >
            <Text style={styles.signInLabel}>
              {loading ? "Signing in…" : "Sign In"}
            </Text>
          </Pressable>

          {/* Accounts are provisioned by an authorized manager. */}
          <View style={styles.footer}>
            <View style={styles.divider} />
            <Text style={styles.footerLabel}>Need an account? Contact your manager.</Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  resetActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 8 },
  safe: { flex: 1, backgroundColor: W.bg },
  container: { paddingHorizontal: 28, paddingTop: 56, paddingBottom: 48 },

  // Brand
  brandWrap: { alignItems: "center", marginBottom: 18 },
  logo: { width: 120, height: 120 },
  wordmark: {
    textAlign: "center",
    color: W.text,
    fontSize: 32,
    fontWeight: "700",
    letterSpacing: -0.8,
    marginTop: 8,
  },

  // Context
  context: {
    color: W.textSecondary,
    fontSize: 15,
    textAlign: "center",
    lineHeight: 22,
    marginBottom: 36,
    paddingHorizontal: 8,
  },

  // Session banner
  sessionBanner: {
    backgroundColor: "rgba(255,59,48,0.08)",
    borderRadius: 10,
    padding: 12,
    marginBottom: 20,
    borderLeftWidth: 3,
    borderLeftColor: W.danger,
  },
  sessionText: { color: W.danger, fontSize: 13, textAlign: "center" },

  // Form
  form: { gap: 8, marginBottom: 28 },
  fieldGroup: { gap: 0 },
  label: {
    color: W.textSecondary,
    fontSize: 14,
    fontWeight: "500",
    marginBottom: 6,
    marginTop: 14,
  },
  input: {
    backgroundColor: W.input,
    color: W.text,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 15,
    fontSize: 16,
    borderWidth: 1,
    borderColor: W.border,
  },
  forgotWrap: { alignSelf: "flex-end", marginTop: 10 },
  forgotText: { color: W.textSecondary, fontSize: 13 },
  error: {
    color: W.danger,
    fontSize: 13,
    marginTop: 8,
    textAlign: "center",
  },
  resetMessage: { color: "#207A3E", fontSize: 13, marginTop: 8, textAlign: "center" },

  // Sign In button — black, monochrome
  signInBtn: {
    backgroundColor: "#000000",
    borderRadius: 14,
    height: 56,
    alignItems: "center",
    justifyContent: "center",
  },
  signInBtnDisabled: { backgroundColor: "#D1D1D6" },
  signInBtnPressed: { opacity: 0.88 },
  signInLabel: { color: "#FFFFFF", fontSize: 16, fontWeight: "600" },

  // Footer
  footer: { alignItems: "center", marginTop: 48, gap: 10 },
  divider: {
    width: 48,
    height: 1,
    backgroundColor: W.border,
    marginBottom: 6,
  },
  footerLabel: { color: W.textTertiary, fontSize: 13 },
  footerLink: { color: W.text, fontSize: 14, fontWeight: "500" },
});

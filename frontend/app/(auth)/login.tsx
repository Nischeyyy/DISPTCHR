import FloatingLabelInput from "@/src/components/ui/floating-label-input";
import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Pressable,
  Image,
  type TextInputInstance,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAuth } from "@/src/auth/AuthContext";
import { useRouter } from "expo-router";
import { api } from "@/src/api/client";

// ── Light-theme palette (auth screens only) ───────────────────────────────────
const W = {
  bg: "#FFFFFF",
  border: "#E5E5EA",
  text: "#000000",
  textSecondary: "#6C6C70",
  textTertiary: "#AEAEB2",
  danger: "#B42318",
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
  const passwordInput = useRef<TextInputInstance>(null);
  const busy = loading || requestingCode;
  const canSignIn = !busy && !!email.trim() && !!password;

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
    if (!canSignIn) return;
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
              accessible={false}
              source={require("../../assets/images/disptchr-hawk.png")}
              style={styles.logo}
              resizeMode="contain"
            />
            <Text accessibilityRole="header" style={styles.wordmark}>{company || "disptchr"}</Text>
          </View>

          {/* ── Context ── */}
          <Text style={styles.context}>
            Access your shifts, payroll and credentials.
          </Text>

          {/* ── Session expired ── */}
          {sessionExpired && (
            <View style={styles.sessionBanner}>
              <Text accessibilityRole="alert" style={styles.sessionText}>
                Your session expired. Please sign in again.
              </Text>
            </View>
          )}

          {/* ── Form ── */}
          <View style={styles.form}>
            <View style={styles.fieldGroup}>
              <FloatingLabelInput label="Email"
                testID="login-email-input"
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="username"
                keyboardType="email-address"
                returnKeyType="next"
                onSubmitEditing={() => passwordInput.current?.focus()}
                editable={!busy}
                placeholder="you@example.com"
                placeholderTextColor={W.textTertiary}
              />
            </View>

            <View style={styles.fieldGroup}>
              <FloatingLabelInput label="Password"
                ref={passwordInput}
                testID="login-password-input"
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                autoCapitalize="none"
                autoComplete="current-password"
                autoCorrect={false}
                returnKeyType="go"
                onSubmitEditing={submit}
                editable={!busy}
                placeholder="••••••••"
                placeholderTextColor={W.textTertiary}
              />
              <View style={styles.resetActions}>
                <Pressable accessibilityRole="button" style={styles.forgotWrap} onPress={() => router.push("/reset-password")} disabled={busy}>
                  <Text style={styles.forgotText}>Enter reset code</Text>
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityState={{ busy: requestingCode }} style={styles.forgotWrap} onPress={requestPasswordReset} disabled={busy}>
                  <Text style={styles.forgotText}>{requestingCode ? "Requesting…" : "Forgot Password?"}</Text>
                </Pressable>
              </View>
            </View>

            {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
            {resetMessage && <Text accessibilityLiveRegion="polite" role="status" style={styles.resetMessage}>{resetMessage}</Text>}
          </View>

          {/* ── Sign In button ── */}
          <Pressable
            testID="login-submit-button"
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSignIn, busy: loading }}
            onPress={submit}
            disabled={!canSignIn}
            style={({ pressed }) => [
              styles.signInBtn,
              !canSignIn && styles.signInBtnDisabled,
              pressed && styles.signInBtnPressed,
            ]}
          >
            <Text style={[styles.signInLabel, !canSignIn && styles.signInLabelDisabled]}>
              {loading ? "Signing in…" : "Sign In"}
            </Text>
          </Pressable>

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
  form: { gap: 16, marginBottom: 28 },
  fieldGroup: { gap: 0 },
  forgotWrap: { minHeight: 44, justifyContent: "center" },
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
    minHeight: 56,
    alignItems: "center",
    justifyContent: "center",
  },
  signInBtnDisabled: { backgroundColor: "#D1D1D6" },
  signInLabelDisabled: { color: "#424246" },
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
  footerLabel: { color: W.textSecondary, fontSize: 13, textAlign: "center" },
});

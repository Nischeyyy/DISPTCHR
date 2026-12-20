import FloatingLabelInput from "@/src/components/ui/floating-label-input";
import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  Image,
  type TextInputInstance,
} from "react-native";
import { AuthFrame } from "@/src/components/ui/auth-frame";
import { useAuth } from "@/src/auth/AuthContext";
import { useRouter } from "expo-router";
import { api } from "@/src/api/client";

// ── Light-theme palette (auth screens only) ───────────────────────────────────
const W = {
  text: "#000000",
  textSecondary: "#575C65",
  textTertiary: "#AEAEB2",
  danger: "#B42318",
};

export default function Login() {
  const router = useRouter();
  const { login, sessionExpired, clearSessionExpired } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordFieldKey, setPasswordFieldKey] = useState(0);
  const [loading, setLoading] = useState(false);
  const [requestingCode, setRequestingCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const passwordInput = useRef<TextInputInstance>(null);
  const busy = loading || requestingCode;
  const canSignIn = !busy && !!email.trim() && !!password;

  function openReset() {
    if (busy) return;
    setPassword("");
    // Remount the secure input so the previous visibility toggle is cleared too.
    setPasswordFieldKey(key => key + 1);
    setError(null);
    setResetMessage(null);
    router.push("/reset-password");
  }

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
    if (busy) return;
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
    setResetMessage(null);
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
    <AuthFrame>
      <View style={styles.brandWrap}>
        <Image
          accessible={false}
          source={require("../../assets/images/disptchr-hawk.png")}
          style={styles.logo}
          resizeMode="contain"
        />
        <Text style={styles.wordmark}>{company || "DISPTCHR"}</Text>
      </View>

      <Text accessibilityRole="header" style={styles.title}>Guard sign in</Text>
      <Text style={styles.context}>
        View your shifts, pay and credentials.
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
            key={passwordFieldKey}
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
            <Pressable accessibilityRole="button" style={styles.forgotWrap} onPress={openReset} disabled={busy}>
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
          {loading ? "Signing in…" : "Sign in"}
        </Text>
      </Pressable>

      <View style={styles.footer}>
        <View style={styles.divider} />
        <Text style={styles.footerLabel}>Need an account? Contact your manager.</Text>
      </View>
    </AuthFrame>
  );
}

const styles = StyleSheet.create({
  resetActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 8 },
  brandWrap: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, marginBottom: 12 },
  logo: { width: 54, height: 54, marginLeft: -12 },
  wordmark: { flexShrink: 1, fontSize: 13, color: W.text, fontWeight: "700", letterSpacing: 1.3, textTransform: "uppercase" },
  title: { textAlign: "center", color: W.text, fontSize: 30, fontWeight: "700", letterSpacing: -1.2, marginBottom: 6 },
  context: { color: W.textSecondary, fontSize: 14, textAlign: "center", lineHeight: 20, marginBottom: 24 },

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
  form: { gap: 16, marginBottom: 10 },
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
    borderRadius: 11,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  signInBtnDisabled: { backgroundColor: "#D1D1D6" },
  signInLabelDisabled: { color: "#424246" },
  signInBtnPressed: { opacity: 0.88 },
  signInLabel: { color: "#FFFFFF", fontSize: 16, fontWeight: "600" },

  // Footer
  footer: { alignItems: "center", marginTop: 24, gap: 10 },
  divider: {
    width: 48,
    height: 1,
    backgroundColor: "#E5E5EA",
    marginBottom: 6,
  },
  footerLabel: { color: W.textSecondary, fontSize: 13, textAlign: "center" },
});

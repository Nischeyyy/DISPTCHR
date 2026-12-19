import FloatingLabelInput from "@/src/components/ui/floating-label-input";
import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, Pressable, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { api } from "@/src/api/client";
import { useAuth } from "@/src/auth/AuthContext";
import { resetCode } from "@/src/auth/navigation";

export default function ResetPassword() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  const initial = resetCode(token);
  return <ResetForm key={initial} initial={initial} />;
}

function ResetForm({ initial }: { initial: string }) {
  const router = useRouter();
  const { user, refresh } = useAuth();
  const [code, setCode] = useState(initial);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [complete, setComplete] = useState(false);

  const submit = async () => {
    if (busy || complete) return;
    setError(null);
    const token = resetCode(code);
    if (!token) return setError("Paste the full code from your latest reset email.");
    if (password.length < 12) return setError("Use at least 12 characters.");
    if (password.length > 128) return setError("Use at most 128 characters.");
    if (password !== confirmation) return setError("The passwords do not match.");
    setBusy(true);
    try {
      await api('/auth/reset-password', {
        method: 'POST',
        body: { token, new_password: password },
        auth: false,
      });
      setPassword("");
      setConfirmation("");
      setCode("");
      setComplete(true);
      if (user) await refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      <View style={styles.card}>
        <Text accessibilityRole="header" style={styles.title}>Reset Password</Text>
        {complete ? (
          <>
            <Text role="status" accessibilityLiveRegion="polite" style={styles.body}>Your password has been changed. You can now sign in.</Text>
          </>
        ) : (
          <>
            <Text style={styles.body}>Choose a password with 12 to 128 characters for your guard account.</Text>
            <FloatingLabelInput label="Reset code" accessibilityLabel="Reset code" secureTextEntry editable={!busy} value={code} onChangeText={setCode} placeholder="Paste the code from your email" autoCapitalize="none" autoCorrect={false} />
            <FloatingLabelInput label="New password" accessibilityHint="Use 12 to 128 characters." secureTextEntry editable={!busy} value={password} onChangeText={setPassword} autoComplete="new-password" autoCapitalize="none" autoCorrect={false} />
            <FloatingLabelInput label="Confirm password" secureTextEntry editable={!busy} value={confirmation} onChangeText={setConfirmation} autoComplete="new-password" autoCapitalize="none" autoCorrect={false} returnKeyType="go" onSubmitEditing={submit} />
            {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} style={[styles.button, busy && styles.disabled]} disabled={busy} onPress={submit}>
              <Text style={styles.buttonText}>{busy ? "Updating…" : "Update Password"}</Text>
            </Pressable>
          </>
        )}
        <Pressable accessibilityRole="button" style={styles.returnButton} disabled={busy} onPress={() => router.replace(user ? "/(tabs)" : "/(auth)/login")}>
          <Text style={styles.back}>{user ? "Return to app" : "Return to Sign In"}</Text>
        </Pressable>
      </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 1, justifyContent: "center" },
  returnButton: { minHeight: 44, justifyContent: "center" },
  back: { color: "#135FAE", fontWeight: "600", textAlign: "center", padding: 10 },
  safe: { flex: 1, backgroundColor: "#F2F2F7", justifyContent: "center", padding: 24 },
  card: { backgroundColor: "white", borderRadius: 18, padding: 24, gap: 14 },
  title: { fontSize: 27, fontWeight: "700", color: "#111" },
  body: { fontSize: 15, lineHeight: 22, color: "#5B5B60" },
  error: { color: "#C62828", fontSize: 13 },
  button: { backgroundColor: "#111", borderRadius: 12, minHeight: 52, alignItems: "center", justifyContent: "center", marginTop: 4 },
  disabled: { opacity: 0.55 },
  buttonText: { color: "white", fontSize: 16, fontWeight: "600" },
});

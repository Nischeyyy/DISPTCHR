import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";

export function AuthFrame({ children }: { children: ReactNode }) {
  const { width, height } = useWindowDimensions();
  const compact = width < 480 || height < 620;
  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="dark" />
      <KeyboardAvoidingView style={styles.body} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={[styles.card, compact && styles.compact]}>{children}</View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#F7F8FA" },
  body: { flex: 1 },
  scroll: { flexGrow: 1, justifyContent: "center", alignItems: "center", padding: 16 },
  card: {
    width: "100%", maxWidth: 420, backgroundColor: "#FFFFFF", padding: 36, borderRadius: 20,
    borderWidth: 1, borderColor: "#E0E3E8",
    boxShadow: "0 12px 38px rgba(26,37,64,0.05), 0 2px 5px rgba(26,37,64,0.025)",
  },
  compact: { paddingHorizontal: 20, paddingVertical: 26 },
});

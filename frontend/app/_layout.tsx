import { LoadingState } from "@/src/components/LoadingState";
import { Stack, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useRef } from "react";
import { AppState, Platform, View } from "react-native";
import * as Notifications from "expo-notifications";
import { AndroidImportance } from "expo-notifications";
import Constants from "expo-constants";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { GestureHandlerRootView } from "react-native-gesture-handler";

import { useIconFonts } from "@/src/hooks/use-icon-fonts";
import { AuthProvider, useAuth } from "@/src/auth/AuthContext";
import { authRedirect } from "@/src/auth/navigation";
import { NotificationsProvider } from "@/src/context/NotificationsContext";
import { theme } from "@/src/theme";
import { api } from "@/src/api/client";
import { ErrorBoundary } from "@/src/components/ErrorBoundary";
import "@/src/background/locationTracking";

// Push notification module-scope setup
if (Platform.OS !== "web") {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }) as any,
  });
}

if (Platform.OS === "android") {
  Notifications.setNotificationChannelAsync("default", {
    name: "Default",
    importance: AndroidImportance.MAX,
    sound: "default",
  });
}

SplashScreen.preventAutoHideAsync();

function AuthGate() {
  const { user, loading } = useAuth();
  const userId = user?.id;
  const router = useRouter();
  const segments = useSegments();

  useEffect(() => {
    if (loading) return;
    const target = authRedirect(segments[0], Boolean(user));
    if (target) router.replace(target);
  }, [user, loading, segments, router]);

  useEffect(() => {
    if (!userId || Platform.OS === "web") return;
    let cancelled = false;
    let running = false;
    let repeat = false;
    const register = async (prompt = false) => {
      if (running) { repeat = true; return; }
      running = true;
      try {
        let permission = await Notifications.getPermissionsAsync();
        if (cancelled) return;
        if (prompt && permission.status === "undetermined" && permission.canAskAgain) {
          permission = await Notifications.requestPermissionsAsync();
        }
        if (cancelled) return;
        if (!permission.granted) {
          await api("/register-push", { method: "DELETE" });
          return;
        }
        const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;
        if (!projectId) return;
        const token = await Notifications.getExpoPushTokenAsync({ projectId });
        if (!cancelled) await api("/register-push", {
          method: "POST",
          body: { user_id: userId, platform: Platform.OS, device_token: token.data },
        });
      } catch {
        console.warn("Push registration failed. Will retry on foreground.");
      } finally {
        running = false;
        if (repeat && !cancelled) { repeat = false; void register(); }
      }
    };
    void register(true);
    const tokens = Notifications.addPushTokenListener(() => { void register(); });
    const app = AppState.addEventListener("change", state => {
      if (state === "active") void register();
    });
    return () => { cancelled = true; app.remove(); tokens.remove(); };
  }, [userId]);

  const handled = useRef<string | null>(null);
  const canOpen = !!userId && !loading && segments[0] !== "(auth)" && segments[0] !== "reset-password";
  useEffect(() => {
    if (!canOpen || Platform.OS === "web") return;
    const open = (response: Notifications.NotificationResponse) => {
      const id = response.notification.request.identifier;
      Notifications.clearLastNotificationResponse();
      if (handled.current === id) return;
      handled.current = id;
      router.navigate("/(tabs)/notifications");
    };
    const sub = Notifications.addNotificationResponseReceivedListener(open);
    const last = Notifications.getLastNotificationResponse();
    if (last) open(last);
    return () => sub.remove();
  }, [canOpen, router]);

  if (loading) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.bg, alignItems: "center", justifyContent: "center" }}>
        <LoadingState title="Loading Guard" detail="Checking your session." dark />
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.colors.bg }, animation: "fade" }} />
    </View>
  );
}

export default function RootLayout() {
  const [loaded, error] = useIconFonts();


  useEffect(() => {
    if (loaded || error) SplashScreen.hideAsync();
  }, [loaded, error]);

  if (!loaded && !error) return null;

  return (
    <ErrorBoundary>
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.colors.bg }}>
        <SafeAreaProvider>
          <AuthProvider>
            <NotificationsProvider>
              <StatusBar style="light" />
              <AuthGate />
            </NotificationsProvider>
          </AuthProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </ErrorBoundary>
  );
}

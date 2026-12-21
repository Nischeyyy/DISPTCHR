import { readSchedule } from "@/src/api/schedule";
import React, { useCallback, useEffect, useState, useRef } from "react";
import { View, Text, StyleSheet, Pressable, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import * as Location from "expo-location";
import { CameraView, useCameraPermissions } from "expo-camera";
import { Ionicons } from "@expo/vector-icons";
import { theme } from "@/src/theme";
import { Button } from "@/src/ui";
import { api } from "@/src/api/client";
import { checkClockChange, clockPhoto, clockTarget, onBreak, type ActiveClock, type ClockChange } from "@/src/api/timeclock";
import { formatShiftRange, formatShiftTime } from "@/src/utils/format";
import { assignmentDetails, clockShift } from "@/src/utils/assignment";
import { success as hapticSuccess, impact as hapticImpact } from "@/src/utils/haptics";
import { locationSharingEnabled, trackingDisabled, sendDutyLocation, startDutyLocationTracking, stopDutyLocationTracking, trackingEnded } from "@/src/background/locationTracking";

type Step = "idle" | "locating" | "camera" | "confirming";

type AssignedShift = {
  id: string;
  start: string;
  end: string;
  status: string;
  role?: string;
  site?: { name?: string };
  project?: { name?: string };
};

export default function TimeClock() {
  const router = useRouter();
  const { shift_id } = useLocalSearchParams<{ shift_id?: string }>();
  const [permission, requestPermission] = useCameraPermissions();
  const [active, setActive] = useState<ActiveClock | null>(null);
  const [pending, setPending] = useState<ClockChange | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const saving = useRef(false);
  const [candidates, setCandidates] = useState<AssignedShift[]>([]);
  const [selectedShift, setSelectedShift] = useState<AssignedShift | null>(null);
  const [loadingShift, setLoadingShift] = useState(true);
  const [step, setStep] = useState<Step>("idle");
  const [loc, setLoc] = useState<Location.LocationObject | null>(null);
  const [selfie, setSelfie] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [locationWarning, setLocationWarning] = useState<string | null>(null);
  const [now, setNow] = useState(new Date());
  // Re-evaluate eligibility while idle, then keep the same assignment through confirmation.
  const assignedShift = step === "idle" ? clockShift(candidates, now.getTime()) : selectedShift;
  const [cameraReady, setCameraReady] = useState(false);
  const [quality, setQuality] = useState(0.4);
  const cameraRef = useRef<CameraView | null>(null);

  useEffect(() => { const t = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(t); }, []);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoadingShift(true);
      setCandidates([]);
      setSelectedShift(null);
      setStep("idle");
      setError(null);
      setNotice(null);
      setPending(null);
      setSelfie(null);
      setLoc(null);
      try {
        const status: any = await api("/timeclock/status");
        if (cancelled) return;
        setActive(status.active);
        if (status.active) return;
        await stopDutyLocationTracking().catch(() => undefined);
        if (cancelled) return;

        if (shift_id) {
          const shift: AssignedShift = await api(`/shifts/${encodeURIComponent(shift_id)}`);
          if (!cancelled) setCandidates([shift]);
          return;
        }

        const nowMs = Date.now();
        const from = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
        const to = new Date(nowMs + 8 * 24 * 60 * 60 * 1000).toISOString();
        const schedule: any = await readSchedule(`start=${encodeURIComponent(from)}&end=${encodeURIComponent(to)}`, { overlap: true });
        if (!cancelled) setCandidates(schedule.shifts || []);
      } catch (e: any) {
        if (!cancelled) setError(e.message || "Your assigned shift could not be loaded.");
      } finally {
        if (!cancelled) setLoadingShift(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [shift_id, reload]);

  // Native background tracking is preferred. Foreground polling remains a
  // transparent fallback when the user has not granted "always" permission.
  const dutyId = active?.id;
  useFocusEffect(useCallback(() => {
    if (!dutyId) return;
    let cancelled = false;
    let fallbackTimer: ReturnType<typeof setInterval> | null = null;
    const pause = async () => {
      cancelled = true;
      if (fallbackTimer) clearInterval(fallbackTimer);
      setLocationWarning("Live location sharing is off in Settings. Your shift is still active.");
      await stopDutyLocationTracking().catch(() => undefined);
    };
    const ping = async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (cancelled) return;
        if (status !== "granted") {
          setLocationWarning("Live location sharing is paused because location permission is unavailable.");
          return;
        }
        const l = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (cancelled) return;
        await sendDutyLocation(dutyId, l);
        if (!cancelled && fallbackTimer) setLocationWarning("Keep the Time Clock screen open for live updates.");
      } catch (error) {
        if (cancelled) return;
        if (trackingDisabled(error)) return pause();
        if (trackingEnded(error) && !saving.current) {
          cancelled = true;
          setActive(null);
          setCandidates([]);
          setError("This clock-in has ended. Reopen Time Clock to refresh your assignments.");
          await stopDutyLocationTracking().catch(() => undefined);
          return;
        }
        setLocationWarning("Live location could not be updated. Check connectivity and location services.");
      }
    };
    (async () => {
      setLocationWarning(null);
      try {
        const enabled = await locationSharingEnabled();
        if (cancelled) return;
        if (!enabled) return pause();
      } catch {
        if (!cancelled) setLocationWarning("Unable to check location settings. Reopen Time Clock to retry.");
        return;
      }
      await ping();
      if (cancelled) return;
      const started = await startDutyLocationTracking(dutyId).catch(() => false);
      if (cancelled || started) return;
      setLocationWarning(warning => warning || "Background location is not enabled. Keep the Time Clock screen open for live updates.");
      fallbackTimer = setInterval(ping, 3 * 60 * 1000);
    })();
    return () => {
      cancelled = true;
      if (fallbackTimer) clearInterval(fallbackTimer);
    };
  }, [dutyId]));

  const beginClockIn = async () => {
    setError(null);
    setNotice(null);
    if (!assignedShift) {
      setError("No assigned shift is currently inside the allowed clock-in window.");
      return;
    }
    setSelectedShift(assignedShift);
    setStep("locating");
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status === "granted") {
        const l = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        setLoc(l);
      } else {
        setError("Location permission is required to verify the work site.");
        setStep("idle");
        return;
      }
    } catch { setError("Your location could not be verified. Try again outdoors or check location services."); setStep("idle"); return; }
    try {
      if (!permission?.granted && !(await requestPermission()).granted) {
        setError("Allow camera access to verify your clock-in.");
        setStep("idle");
        return;
      }
    } catch {
      setError("Camera access is unavailable. Check your permissions and try again.");
      setStep("idle");
      return;
    }
    setQuality(0.4);
    setCameraReady(false);
    setStep("camera");
  };

  const captureSelfie = async () => {
    if (!cameraRef.current || !cameraReady || saving.current) return;
    await run(async () => {
      const photo = await cameraRef.current?.takePictureAsync({ quality, base64: true, imageType: "jpg" });
      if ((photo?.base64?.length ?? 0) > 500_000) setQuality(previous => Math.max(0.1, previous / 2));
      setSelfie(clockPhoto(photo?.base64));
      setStep("confirming");
    });
  };

  const applyClock = async (next: ActiveClock | null) => {
    setActive(next);
    setPending(null);
    setSelfie(null);
    setLoc(null);
    setStep("idle");
    if (active && active.id !== next?.id) {
      setCandidates(previous => previous.filter(shift => shift.id !== active.shift_id));
      await stopDutyLocationTracking().catch(() => undefined);
    }
  };

  const reconcile = async (change: ClockChange, reason?: string) => {
    let result;
    try {
      result = await checkClockChange(change);
    } catch {
      setPending(change);
      setSelfie(null);
      setLoc(null);
      setError("Couldn’t confirm this change. Reconnect and check status before trying again.");
      return;
    }
    await applyClock(result.active);
    if (result.confirmed) {
      setNotice({ in: "Clock-in confirmed.", out: "Clock-out confirmed.",
        start: "Break started.", end: "Break ended." }[change.action]);
    } else {
      setError(reason || "The change couldn’t be confirmed. Check the latest shift status below.");
    }
  };

  // Lock immediately, including while location permission is pending. On a
  // lost response, only the status read can be retried from this screen.
  const run = async (work: () => Promise<void>) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to update the time clock.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const save = async (change: ClockChange, send: () => Promise<ActiveClock | null>) => {
    let next;
    try {
      next = await send();
    } catch (e) {
      const status = (e as { status?: number })?.status;
      if (status && status < 500 && status !== 409 && status !== 400) throw e;
      return reconcile(change, status === 400 && e instanceof Error ? e.message : undefined);
    }
    await applyClock(next);
    if (change.action === "out") setNotice("Clock-out confirmed.");
    hapticSuccess();
  };

  const submitClockIn = () => run(async () => {
    if (!selfie || !loc || !assignedShift) throw new Error("An eligible assigned shift, location, and selfie are required.");
    await save({ action: "in", shift_id: assignedShift.id }, async () => {
      const result = await api<{ entry: ActiveClock }>("/timeclock/clock-in", {
        method: "POST", body: {
          shift_id: assignedShift.id, latitude: loc.coords.latitude, longitude: loc.coords.longitude,
          selfie_base64: selfie,
        },
      });
      if (!result.entry?.id || result.entry.shift_id !== assignedShift.id) throw new Error("Clock-in unconfirmed");
      return result.entry;
    });
  });

  const clockOut = () => run(async () => {
    if (!active) return;
    const target = clockTarget(active);
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== "granted") throw new Error("Location permission is required to clock out.");
    const { coords } = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    await save({ action: "out", ...target }, async () => {
      const result = await api("/timeclock/clock-out", { method: "POST", body: {
        ...target, latitude: coords.latitude, longitude: coords.longitude,
      } });
      if (!Number.isFinite(result?.hours_worked)) throw new Error("Clock-out unconfirmed");
      return null;
    });
  });

  const toggleBreak = () => run(async () => {
    if (!active) return;
    hapticImpact();
    const change: ClockChange = { action: onBreak(active) ? "end" : "start", ...clockTarget(active) };
    await save(change, async () => {
      const result = await api("/timeclock/break", { method: "POST", body: change });
      if (!Array.isArray(result?.breaks) || result.revision !== change.expected_revision + 1) {
        throw new Error("Break change unconfirmed");
      }
      return { ...active, breaks: result.breaks, revision: result.revision };
    });
  });

  const elapsed = active ? Math.floor((now.getTime() - new Date(active.clock_in).getTime()) / 1000) : 0;
  const hh = String(Math.floor(elapsed / 3600)).padStart(2, "0");
  const mm = String(Math.floor((elapsed % 3600) / 60)).padStart(2, "0");
  const ss = String(elapsed % 60).padStart(2, "0");


  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.header}>
        <Pressable testID="back-btn" onPress={() => router.back()} hitSlop={12} style={{ paddingRight: 12 }} accessibilityLabel="Go back" accessibilityRole="button">
          <Ionicons name="chevron-back" size={26} color={theme.colors.text} />
        </Pressable>
        <Text style={styles.title}>Time Clock</Text>
        {step === "idle" && !busy && !pending && (
          <Pressable accessibilityRole="button" accessibilityLabel="Time history" onPress={() => router.push("/time-history")}
            style={{ marginLeft: "auto", minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }}>
            <Text style={{ color: theme.colors.text, fontWeight: "600" }}>History</Text>
          </Pressable>
        )}
      </View>

      {notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
      {pending ? (
        <View style={styles.content}>
          <Text accessibilityRole="alert" style={styles.error}>{error || "Checking the saved time entry…"}</Text>
          <Button testID="clock-check-status" label={busy ? "Checking…" : "Check status"} disabled={busy}
            onPress={() => run(() => reconcile(pending))} />
        </View>
      ) : active ? (
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <View style={styles.activeBlock}>
            <Text style={styles.activeLabel}>ON DUTY</Text>
            <Text style={styles.timer}>{hh}:{mm}:{ss}</Text>
            <Text style={styles.since}>Since {formatShiftTime(active.clock_in)}</Text>
            {active.geofence_ok === false && (
              <Text style={styles.warnText}>Outside geofence · {Math.round(active.geofence_distance_m || 0)}m from site</Text>
            )}
            {locationWarning && <Text style={styles.warnText}>{locationWarning}</Text>}
          </View>

          <View style={{ marginTop: 32, gap: 10 }}>
            <Button testID="break-btn" disabled={busy} label={onBreak(active) ? "End Break" : "Start Break"} variant="secondary" onPress={toggleBreak} />
            <Button testID="clock-out-btn" disabled={busy} label="Clock Out" onPress={clockOut} />
          </View>
          {error && <Text style={styles.error}>{error}</Text>}
        </ScrollView>
      ) : step === "camera" ? (
        <View style={{ flex: 1 }}>
          <CameraView ref={cameraRef} facing="front" style={{ flex: 1 }}
            onCameraReady={() => setCameraReady(true)}
            onMountError={() => { setError("Couldn’t open the camera. Check camera access and try again."); setStep("idle"); }} />
          <View style={styles.captureBar}>
            {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
            <Text style={styles.captureLabel}>Align your face in frame</Text>
            <Pressable
              testID="capture-selfie-btn"
              disabled={!cameraReady || busy}
              onPress={captureSelfie}
              style={styles.captureBtn}
              accessibilityLabel="Capture selfie"
              accessibilityRole="button"
            >
              <View style={styles.captureInner} />
            </Pressable>
          </View>
        </View>
      ) : step === "confirming" ? (
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <Text style={styles.confirmTitle}>Confirm Clock-In</Text>
          <View style={styles.confirmList}>
            <View style={styles.confirmRow}><Ionicons name="location-outline" size={18} color={theme.colors.text} /><Text style={styles.confirmText}>{loc ? `${loc.coords.latitude.toFixed(4)}, ${loc.coords.longitude.toFixed(4)}` : "GPS unavailable"}</Text></View>
            <View style={styles.confirmRow}><Ionicons name="time-outline" size={18} color={theme.colors.text} /><Text style={styles.confirmText}>{now.toLocaleString()}</Text></View>
            <View style={styles.confirmRow}><Ionicons name="camera-outline" size={18} color={theme.colors.text} /><Text style={styles.confirmText}>Selfie captured</Text></View>
          </View>
          {error && <Text style={styles.error}>{error}</Text>}
          <View style={{ marginTop: 24, gap: 10 }}>
            <Button testID="confirm-clock-in-btn" disabled={busy} label="Clock In" onPress={submitClockIn} />
            <Button disabled={busy} label="Retake" variant="secondary" onPress={() => { setError(null); setSelfie(null); setCameraReady(false); setStep("camera"); }} />
          </View>
        </ScrollView>
      ) : (
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <View style={styles.idleBlock}>
            <Text style={styles.currentTime}>
              {String(now.getHours()).padStart(2, "0")}:{String(now.getMinutes()).padStart(2, "0")}
            </Text>
            <Text style={styles.currentDate}>{now.toDateString()}</Text>
          </View>
          {assignedShift ? (
            <View style={styles.shiftCard}>
              <Ionicons name="business-outline" size={20} color={theme.colors.text} />
              <View style={{ flex: 1 }}>
                <Text style={styles.shiftSite}>{assignmentDetails(assignedShift).name}</Text>
                <Text style={styles.shiftMeta}>
                  {assignedShift.role ? `${assignedShift.role} · ` : ""}{formatShiftRange(assignedShift.start, assignedShift.end, true)}
                </Text>
              </View>
            </View>
          ) : !loadingShift && !error && !notice ? (
            <Text style={styles.error}>No assigned shift is currently inside the allowed clock-in window.</Text>
          ) : null}
          {assignedShift && <Text style={styles.hint}>Location and selfie required to clock in.</Text>}
          {error && <Text style={styles.error}>{error}</Text>}
          <View style={{ marginTop: 32 }}>
            {!loadingShift && !assignedShift
              ? <Button label="Refresh assignments" variant="secondary" onPress={() => setReload(count => count + 1)} />
              : <Button testID="start-clock-in-btn" label={loadingShift ? "Loading Assignment…" : "Clock In"} disabled={loadingShift || busy || !assignedShift} onPress={beginClockIn} />}
          </View>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.colors.bg },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 },
  title: { color: theme.colors.text, fontSize: 20, fontWeight: "600" },
  content: { padding: 20 },
  idleBlock: { alignItems: "center", paddingVertical: 40 },
  currentTime: { color: theme.colors.text, fontSize: 72, fontWeight: "300", letterSpacing: -2, fontVariant: ["tabular-nums"] },
  currentDate: { color: theme.colors.textSecondary, fontSize: 14, marginTop: 6 },
  hint: { color: theme.colors.textSecondary, fontSize: 14, textAlign: "center" },
  shiftCard: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: theme.colors.card, borderRadius: theme.radius.md, padding: 16, marginBottom: 18 },
  shiftSite: { color: theme.colors.text, fontSize: 15, fontWeight: "600" },
  shiftMeta: { color: theme.colors.textSecondary, fontSize: 13, marginTop: 4 },
  activeBlock: { alignItems: "center", paddingVertical: 40 },
  activeLabel: { color: theme.colors.textSecondary, fontSize: 12, letterSpacing: 0.8 },
  timer: { color: theme.colors.text, fontSize: 64, fontWeight: "300", marginTop: 12, letterSpacing: -1.5, fontVariant: ["tabular-nums"] },
  since: { color: theme.colors.textSecondary, fontSize: 14, marginTop: 8 },
  warnText: { color: theme.colors.error, fontSize: 13, marginTop: 10 },
  webCam: { flex: 1, backgroundColor: theme.colors.card, alignItems: "center", justifyContent: "center" },
  webCamText: { color: theme.colors.textSecondary, marginTop: 10 },
  captureBar: { padding: 24, alignItems: "center", backgroundColor: theme.colors.bg },
  captureLabel: { color: theme.colors.textSecondary, fontSize: 13, marginBottom: 20 },
  captureBtn: { width: 70, height: 70, borderRadius: 35, borderWidth: 3, borderColor: theme.colors.text, alignItems: "center", justifyContent: "center" },
  captureInner: { width: 56, height: 56, borderRadius: 28, backgroundColor: theme.colors.text },
  confirmTitle: { color: theme.colors.text, fontSize: 22, fontWeight: "600", marginBottom: 20 },
  confirmList: { backgroundColor: theme.colors.card, borderRadius: theme.radius.md, paddingHorizontal: 16 },
  confirmRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.divider },
  confirmText: { color: theme.colors.text, fontSize: 14, flex: 1 },
  notice: { color: theme.colors.text, textAlign: "center", marginTop: 14, fontWeight: "600" },
  error: { color: theme.colors.error, textAlign: "center", marginTop: 14, fontSize: 13 },
});

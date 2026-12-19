import { Platform } from "react-native";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import * as SecureStore from "expo-secure-store";

import { api } from "@/src/api/client";

export const DUTY_LOCATION_TASK = "disptchr-duty-location";

type LocationTaskData = { locations?: Location.LocationObject[] };

const DUTY_KEY = "disptchr.activeClock";
let generation = 0;
let trackingChange = Promise.resolve();

function changeTracking<T>(change: () => Promise<T>) {
  const pending = trackingChange.then(change);
  trackingChange = pending.then(() => undefined, () => undefined);
  return pending;
}

// Don't start a new tracker while a Settings change is being persisted.
let preferenceWrite: Promise<void> | undefined;

export function setLocationSharing(enabled: boolean) {
  const pending = (async () => {
    const stop = enabled ? Promise.resolve(true) : stopDutyLocationTracking().then(() => true, () => false);
    const settings = await api("/settings", { method: "PUT", body: { location_sharing: enabled } });
    if (settings.location_sharing !== enabled) throw new Error("Location sharing was not updated.");
    return await stop;
  })();
  preferenceWrite = pending.then(() => undefined, () => undefined);
  return pending;
}

export async function locationSharingEnabled() {
  await preferenceWrite;
  const settings = await api("/settings");
  return settings.location_sharing === true;
}

export function trackingDisabled(reason: unknown) {
  return (reason as { status?: number } | undefined)?.status === 403;
}

export function trackingEnded(reason: unknown) {
  const error = reason as { status?: number; message?: string } | undefined;
  return error?.status === 409 || error?.message === "SESSION_EXPIRED";
}

export async function sendDutyLocation(id: string, location: Location.LocationObject) {
  await api("/timeclock/location-ping", {
    method: "POST",
    body: {
      timeclock_id: id, latitude: location.coords.latitude, longitude: location.coords.longitude,
      accuracy_m: location.coords.accuracy,
    },
  });
}

if (Platform.OS !== "web" && !TaskManager.isTaskDefined(DUTY_LOCATION_TASK)) {
  TaskManager.defineTask<LocationTaskData>(DUTY_LOCATION_TASK, async ({ data, error }) => {
    if (error) return;
    const location = data?.locations?.at(-1);
    if (!location) return;
    const duty = await SecureStore.getItemAsync(DUTY_KEY);
    if (!duty) return stopDutyLocationTracking(null);
    const { id, since } = JSON.parse(duty);
    if (!id || !Number.isFinite(since) || !Number.isFinite(location.timestamp) ||
        location.timestamp < since || Date.now() - location.timestamp > 15 * 60_000) return;
    try {
      await sendDutyLocation(id, location);
    } catch (reason) {
      if (trackingDisabled(reason) || trackingEnded(reason)) await stopDutyLocationTracking(duty);
    }
  });
}

export async function startDutyLocationTracking(id: string) {
  if (Platform.OS === "web" || !id) return false;
  const requested = generation;
  if (!await Location.isBackgroundLocationAvailableAsync()) return false;
  const foreground = await Location.getForegroundPermissionsAsync();
  if (requested !== generation || foreground.status !== "granted") return false;
  const background = await Location.requestBackgroundPermissionsAsync();
  if (background.status !== "granted") return false;
  return changeTracking(async () => {
    if (requested !== generation) return false;
    await SecureStore.setItemAsync(DUTY_KEY, JSON.stringify({ id, since: Date.now() }));
    if (await Location.hasStartedLocationUpdatesAsync(DUTY_LOCATION_TASK)) return true;
    try {
      await Location.startLocationUpdatesAsync(DUTY_LOCATION_TASK, {
        accuracy: Location.Accuracy.Balanced,
        timeInterval: 3 * 60 * 1000,
        distanceInterval: 50,
        deferredUpdatesInterval: 3 * 60 * 1000,
        deferredUpdatesDistance: 50,
        pausesUpdatesAutomatically: false,
        showsBackgroundLocationIndicator: true,
        foregroundService: {
          notificationTitle: "Disptchr duty location",
          notificationBody: "Location sharing is active while you are clocked in.",
          killServiceOnDestroy: false,
        },
      });
      return true;
    } catch (error) {
      await SecureStore.deleteItemAsync(DUTY_KEY);
      throw error;
    }
  });
}

export async function stopDutyLocationTracking(expected?: string | null) {
  if (Platform.OS === "web") return;
  if (expected === undefined) generation++;
  return changeTracking(async () => {
    // A late response from an old task must not stop a new shift.
    if (expected !== undefined && expected !== await SecureStore.getItemAsync(DUTY_KEY)) return;
    try {
      await SecureStore.deleteItemAsync(DUTY_KEY);
    } finally {
      if (await Location.hasStartedLocationUpdatesAsync(DUTY_LOCATION_TASK)) {
        await Location.stopLocationUpdatesAsync(DUTY_LOCATION_TASK);
      }
    }
  });
}

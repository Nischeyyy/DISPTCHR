import { Platform } from "react-native";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";

import { api } from "@/src/api/client";

export const DUTY_LOCATION_TASK = "disptchr-duty-location";

type LocationTaskData = { locations?: Location.LocationObject[] };

if (Platform.OS !== "web" && !TaskManager.isTaskDefined(DUTY_LOCATION_TASK)) {
  TaskManager.defineTask<LocationTaskData>(DUTY_LOCATION_TASK, async ({ data, error }) => {
    if (error) {
      console.warn("Duty location task failed", error.message);
      return;
    }
    const location = data?.locations?.at(-1);
    if (!location) return;
    try {
      await api("/timeclock/location-ping", {
        method: "POST",
        body: {
          latitude: location.coords.latitude,
          longitude: location.coords.longitude,
          accuracy_m: location.coords.accuracy,
        },
      });
    } catch (reason) {
      console.warn("Duty location ping could not be delivered", reason);
    }
  });
}

export async function startDutyLocationTracking() {
  if (Platform.OS === "web") return false;
  if (!await Location.isBackgroundLocationAvailableAsync()) return false;
  const foreground = await Location.getForegroundPermissionsAsync();
  if (foreground.status !== "granted") return false;
  const background = await Location.requestBackgroundPermissionsAsync();
  if (background.status !== "granted") return false;
  if (await Location.hasStartedLocationUpdatesAsync(DUTY_LOCATION_TASK)) return true;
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
}

export async function stopDutyLocationTracking() {
  if (Platform.OS === "web") return;
  if (await Location.hasStartedLocationUpdatesAsync(DUTY_LOCATION_TASK)) {
    await Location.stopLocationUpdatesAsync(DUTY_LOCATION_TASK);
  }
}

# Disptchr Guard

This Expo app uses the workforce API for scheduling, timekeeping, employee records and notifications. Directors manage access in Ds Panel. For local development run `npm run dev` from the combined workspace root. The browser preview uses the same-origin API at the workforce proxy. A physical phone needs a network-reachable workforce origin and a development build for native background work.

## Native release setup

1. Set `DISPTCHR_EXPO_OWNER`, `DISPTCHR_EXPO_SLUG`, `DISPTCHR_IOS_BUNDLE_ID`, `DISPTCHR_ANDROID_PACKAGE` and `EAS_PROJECT_ID` (the project UUID) from the company’s Expo and store accounts. Make these non-secret identifiers available during [Expo configuration resolution and on the cloud builder](https://docs.expo.dev/build-reference/variants/). Verify the registered app IDs before signing. The web build needs none of these settings.
2. Set `EXPO_PUBLIC_BACKEND_URL` to the approved bare workforce HTTPS origin. Omit the path, query and trailing slash. This value is visible to the app. Keep credentials out of public variables.
3. Use a file variable named `GOOGLE_SERVICES_JSON` for the Firebase **Android client** configuration matching the package. For a local readiness check, point it at the file outside this checkout. Register the separate FCM V1 service account credential with Expo and configure Apple push and signing credentials through the company accounts. Keep private keys out of the client.
4. In this directory run `yarn validate:production` with all of these settings, then `node --test scripts/*.test.cjs`, `npx tsc --noEmit` and `yarn lint`. Run `npx expo export --platform ios` and `node scripts/check-native-export.cjs ios dist`. Repeat for Android using `android` in both commands. Verify each export before the next one replaces the output. Run `EAS_BUILD_PROFILE=production npx expo config --type introspect --json | node scripts/check-native-permissions.cjs` to inspect generated permissions before signing.
5. Build with the company's production EAS profile after staging approval. Archive the source revision, project, API origin, store build IDs, versions and device test results with the matching server release. CI uses disposable values and never signs or submits an app.

See Expo’s [environment configuration](https://docs.expo.dev/eas/environment-variables/usage/) and [FCM setup](https://docs.expo.dev/push-notifications/fcm-credentials/).

## Physical device checks

Test offline sign-out with two guards sharing a phone. Sign in as the first guard, go offline and sign out. Reopen the app while offline and confirm that the first guard's account stays signed out. Restore network access and sign in as the second guard. Verify that the first session and its push registration are revoked, the second session remains active and the badge count belongs to the second guard.

The API issues a logout-only ticket with each new or refreshed session. After local sign-out, the app can retry with that ticket on startup, on foreground, during login and once a minute while active. The server can still send generic notifications until it receives the logout. A push already accepted by the provider cannot be recalled. Sessions created before this API update need to refresh or sign in again to receive a ticket.

On each platform use a dedicated staging guard and manager. Verify sign-in, recovery, camera and location prompts, an assigned clock-in, background tracking, the location opt-out, clock-out and protected downloads. Confirm notification delivery in the foreground and background. Tap a notification, revoke push access, and verify that sharing the device between two accounts never delivers the previous guard’s notifications. Confirm sign-out invalidates the session. Repeat access checks after manager revocation. Record failures without logging employee records or tokens.

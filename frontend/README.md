# Disptchr Guard

This Expo app uses the workforce API for scheduling, timekeeping, employee records and notifications. Directors manage access in Ds Panel. For local development run `npm run dev` from the combined workspace root. The browser preview uses the same-origin API at the workforce proxy. A physical phone needs a network-reachable workforce origin and a development build for native background work.

## Native release setup

1. Confirm the app owner, slug, iOS bundle ID and Android package in `app.json` with the company’s Expo and store accounts. Associate the app with its company-owned project. Set `EAS_PROJECT_ID` to that project UUID.
2. Set `EXPO_PUBLIC_BACKEND_URL` to the approved bare workforce HTTPS origin. Omit the path, query and trailing slash. This value is visible to the app. Keep credentials out of public variables.
3. Use a file variable named `GOOGLE_SERVICES_JSON` for the Firebase **Android client** configuration matching the package. For a local readiness check, point it at the file outside this checkout. Register the separate FCM V1 service account credential with Expo and configure Apple push and signing credentials through the company accounts. Keep private keys out of the client.
4. In this directory run `yarn validate:production` with those three settings, then `node --test scripts/*.test.cjs`, `npx tsc --noEmit` and `yarn lint`. Run `npx expo export --platform ios` and `node scripts/check-native-export.cjs ios dist`. Repeat for Android using `android` in both commands. Verify each export before the next one replaces the output. Run `EAS_BUILD_PROFILE=production npx expo config --type introspect --json | node scripts/check-native-permissions.cjs` to inspect generated permissions before signing.
5. Build with the company's production EAS profile after staging approval. Archive the source revision, project, API origin, store build IDs, versions and device test results with the matching server release. CI uses disposable values and never signs or submits an app.

See Expo’s [environment configuration](https://docs.expo.dev/eas/environment-variables/usage/) and [FCM setup](https://docs.expo.dev/push-notifications/fcm-credentials/).

## Physical device checks

On each platform use a dedicated staging guard and manager. Verify sign-in, recovery, camera and location prompts, an assigned clock-in, background tracking, the location opt-out, clock-out and protected downloads. Confirm notification delivery in the foreground and background. Tap a notification, revoke push access, and verify that sharing the device between two accounts never delivers the previous guard’s notifications. Confirm sign-out invalidates the session. Repeat access checks after manager revocation. Record failures without logging employee records or tokens.

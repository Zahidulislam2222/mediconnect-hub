# MediConnect native Android (Kotlin + Jetpack Compose)

Demo client with synthetic data only. It talks to the same backend, Cognito pools and regional services as the
React website. No store listing exists; release builds are signed with a demo key kept outside Git.

## What the app covers

- Public, signed out: the journey welcome, knowledge and journal readers, policy pages, fictional demo workspaces,
  and the About, Services, For clinicians, Help and Contact pages from `src/content/public-site.json`.
- Account: sign-in, registration, recovery, MFA selection and setup (email and authenticator), own-profile setup.
- Role workspaces: one destination per protected web route, from `native/shared/mobile-workspace-android.json`.
  Patients, doctors, clinic staff and administrators each see only their own destinations (the web `RoleGuard`
  roles). `/appointments` is offered to patients only, because the page lists the caller's own patient bookings.
- Declared views and actions run through one engine (`WorkspaceCatalog`, `WorkspaceNavigator`, `WorkspaceViews`):
  paged lists, search forms, row actions with confirmation, typed form validation and a server reload after
  every successful write. Writes are never retried automatically.
- Custom features: booking (clinician, schedule in the clinician's time zone, free 30-minute slots, confirmation),
  messaging (conversations from appointments, history, send, refresh while visible), the AI assistant with an AI
  disclosure and daily-limit handling, the symptom checker with emergency copy, patient settings, profile photo
  upload, data export to a file the user chooses, and account erasure with typed and dialog confirmation.

## Not included in this build (recorded in the Phase 9 acceptance matrix)

- Card payments (booking, bills, plans): the flow stops before payment unless a payment-method provider is
  added; nothing is charged or sent. Owner decision pending.
- Video consultations (paid per attendee-minute provider) and the live monitoring socket; vitals refresh manually.
- Push notifications (needs a Firebase app registration); notification preferences work.
- Camera code scanning for pharmacy pickup; the code can be typed.

## Configuration

`native/shared/mobile-config.example.json` lists the public settings. Copy it to the ignored
`native/local/mobile-config.json` and fill both regions. Optional keys: `identityPoolId` and `patientStorage`
(`endpoint`, `region`) for the profile photo, and `payments.publishableKey`. Blank optional keys disable only that
feature. Never put client secrets, passwords or signing material in this file.

## Build and test

Use Java 17 and Android SDK 36. From `native/android`:

```sh
./gradlew :app:testUsDebugUnitTest :app:testEuDebugUnitTest
./gradlew :app:lintUsDebug :app:lintEuDebug
./gradlew :app:connectedUsDebugAndroidTest :app:connectedEuDebugAndroidTest
./gradlew :app:assembleUsDebug :app:assembleEuDebug :app:assembleUsRelease :app:assembleEuRelease
```

Release signing: set `MEDICONNECT_ANDROID_SIGNING` to a properties file with `storeFile`, `storePassword`,
`keyAlias` and `keyPassword`. Without it the release APKs are unsigned. The demo key's recovery values are in the
private credentials file, never in Git. Verify a signed APK with `apksigner verify --print-certs`.

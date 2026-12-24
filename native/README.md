# Windows, Android and iPhone apps

Reviewed 2026-12-25. All three use the same services, accounts, roles and texts as the website.

| App | Folder | Built with |
|---|---|---|
| Windows | [`windows`](windows/README.md) | Tauri 2 around the website build |
| Android | [`android`](android/README.md) | Kotlin, Jetpack Compose |
| iPhone | `ios` | Swift, SwiftUI, XcodeGen |

Downloads are on the [release page](https://github.com/Zahidulislam2222/mediconnect-hub/releases/latest). Which role can do what is in the [app overview](https://github.com/Zahidulislam2222/mediconnect-infrastructure-production/blob/main/docs/APPS.md).

## Shared files

| File | Holds |
|---|---|
| `shared/mobile-contract.json` | Requests and answers |
| `shared/mobile-content.json` | Texts and theme colours |
| `shared/mobile-workspace-android.json`, `shared/mobile-workspace.json` | Destinations and actions per role |
| Policies and role names in `src/content/` | The same as on the website |

`python3 native/tools/check_native_contract.py` compares the apps with these files.

## Settings

Copy `shared/mobile-config.example.json` to the ignored `local/mobile-config.json` and fill in both regions, or let `tools/public_config.py` write it from the public settings of a website build. It holds public values only: no client secret, password, signing key or private API key. The unchanged example blocks connections on purpose.

Registration appears only with `"signUp": "open"`. Without it the sign-in screen says that accounts are by invitation. Each region has its own build; an app never changes the region of an account.

## Android

Java 17 and Android SDK 36.

```sh
cd native/android
./gradlew :app:testUsDebugUnitTest :app:testEuDebugUnitTest
./gradlew :app:lintUsDebug :app:lintEuDebug
./gradlew :app:connectedUsDebugAndroidTest :app:connectedEuDebugAndroidTest
./gradlew :app:assembleUsRelease :app:assembleEuRelease
```

Use `gradlew.bat` on Windows. The screen tests need an emulator or a phone with the on-screen keyboard switched on and the window in front.

## iPhone

macOS with Xcode, from the main folder:

```sh
python3 native/tools/check_native_contract.py
python3 native/tools/prepare_ios_resources.py
xcodegen generate --spec native/ios/project.yml
python3 native/tools/run_ios_gates.py
```

The workflow `native-ios.yml` does this on GitHub for branches under `verify/native-ios/` or when started by hand. Its job `package` builds the release variant for the simulator with the public settings of the repository variable `MOBILE_PUBLIC_CONFIG`, opens each region's app, waits for the answer of the live sign-in service and stores one file per region.

## Rules

Test with synthetic people only. No patient data, passwords or codes in tests, screenshots or logs. A test on a simulator or emulator says nothing about a real phone, a store or a paid certificate.

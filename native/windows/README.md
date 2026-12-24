# MediConnect for Windows

The reviewed website build in a window of its own (Tauri 2, shown by the WebView2 that is part of Windows). Demonstration with synthetic data; not published, not signed.

## How it works
- `tools/build.mjs` runs the connected website build (`deploy/connected`), puts its pages into the program and uses that build's own content rules (CSP). Nothing is loaded from the website.
- The pages have the address `https://tauri.localhost`. Do not change `use_https_scheme`: another address loses the stored sign-in. The live services must allow this address (CORS) before the app can use them.
- The pages get no command of the app (`capabilities` is empty). `src/links.rs` decides where an address opens: the app's pages and signed documents in a window of the app, other `https`, mail and phone links in the program Windows uses for them, everything else nowhere.
- Camera and microphone: Windows' web view asks the person. All other device permissions are refused.
- `dangerousDisableAssetCspModification: ["style-src"]` only stops Tauri from adding a style rule that the website does not have and that would block its dialogs.
- WebView2's SmartScreen is off (default of the window library). It would send the addresses of documents to Microsoft; the app opens known addresses only.

## Build
Needs Node 24, Rust (MSVC) and the Microsoft C++ Build Tools with "Desktop development with C++".

    npm ci
    npm ci --prefix native/windows
    node native/windows/tools/build.mjs PUBLIC_CONFIG_JSON NEW_RELEASE_NAME

The installer is in `native/windows/src-tauri/target/release/bundle/nsis`. It installs for the current user without administrator rights. The settings file holds public names only; the build refuses secrets.

## Tests
`.github/workflows/native-windows.yml` builds with reserved addresses on a free GitHub Windows machine, runs the address rules (`cargo test --test links`), installs the app, drives the installed window (`tests/installed-app.e2e.ts`), updates it and removes it (`tests/install.ps1`).

## Limits
- Unsigned: Windows shows "Windows protected your PC", and Smart App Control can block it. A certificate costs money.
- No automatic updates. Removing the app keeps the web view's data folder (`%LOCALAPPDATA%\com.mediconnect.desktop`), which can hold a sign-in; sign out before removing it on a shared computer.
- Anybody who can start programs as the same Windows user can read that data, as with a browser.

# MediConnect for Windows

The reviewed website build in a window of its own (Tauri 2, shown by the WebView2 that is part of Windows). Accounts are by invitation with synthetic test data; the installer is not signed. Published versions are on the [release page](https://github.com/Zahidulislam2222/mediconnect-hub/releases/latest).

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

The installer is in `native/windows/src-tauri/target/release/bundle/nsis`. It installs for the current user without administrator rights. The settings file holds public names only; the build refuses unknown names, Stripe secret keys and private keys. It cannot recognise another secret typed into a known name, so check the file.

The page folder goes to Tauri as a relative path. Tauri reads a full Windows path as a web address and would build a program without pages (`pageFolder` in `tools/settings.mjs`).

## Tests
`.github/workflows/native-windows.yml` builds with reserved addresses on a free GitHub Windows machine, runs the address rules (`cargo test --test links`), scans the Rust packages (`cargo audit`), installs an older version and updates it (`tests/install.ps1`), drives the installed window (`tests/installed-app.e2e.ts`) and removes the app. `src-tauri/rust-toolchain.toml` fixes the compiler.

The window is driven through the web view's debugging port, which Windows opens for any program of this kind when an environment variable of the same user asks for it.

## Limits
- Checked by hand only, if at all: printing, the real camera question, a card payment with 3-D Secure.
- Connecting Google Calendar opens the normal browser and ends there; go back to the app and reload the settings.
- Unsigned: Windows shows "Windows protected your PC", and Smart App Control can block it. A certificate costs money.
- No automatic updates. Removing the app keeps the web view's data folder (`%LOCALAPPDATA%\com.mediconnect.desktop`), which can hold a sign-in; sign out before removing it on a shared computer.
- Anybody who can start programs as the same Windows user can read that data, as with a browser.

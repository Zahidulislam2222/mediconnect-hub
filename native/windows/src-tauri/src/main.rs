// A release build is a window program: no console behind it.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod links;

use links::{destination, Destination};
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::webview::{NewWindowFeatures, NewWindowResponse, PermissionKind, PermissionResponse};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent, Wry};

const MAIN_WINDOW: &str = "main";
const BLANK_PAGE: &str = "about:blank";
static OPENED: AtomicUsize = AtomicUsize::new(0);

/// Values that change between builds; `tools/build.mjs` fills them from the reviewed public settings.
struct Settings {
    start_path: String,
    document_hosts: Vec<String>,
    size: (f64, f64),
    min_size: (f64, f64),
}

fn settings(app: &AppHandle) -> Result<Settings, String> {
    let plugins = &app.config().plugins.0;
    let value = plugins
        .get("mediconnect")
        .ok_or("The app settings are missing")?;
    let side = |name: &str| {
        value["window"][name]
            .as_f64()
            .ok_or(format!("Missing window setting: {name}"))
    };
    Ok(Settings {
        start_path: value["startPath"]
            .as_str()
            .ok_or("Missing app setting: startPath")?
            .to_owned(),
        document_hosts: value["documentHosts"]
            .as_array()
            .ok_or("Missing app setting: documentHosts")?
            .iter()
            .map(|host| host.as_str().map(str::to_owned))
            .collect::<Option<_>>()
            .ok_or("Invalid document host")?,
        size: (side("width")?, side("height")?),
        min_size: (side("minWidth")?, side("minHeight")?),
    })
}

/// Opens an address in the program Windows uses for it. The address is not logged: it may name a person.
fn open_outside(url: &Url) {
    if tauri_plugin_opener::open_url(url.as_str(), None::<&str>).is_err() {
        eprintln!("Windows could not open an outside address");
    }
}

fn permission(kind: PermissionKind) -> PermissionResponse {
    match kind {
        // The question of Windows' web view, answered by the person; a video visit needs both devices.
        PermissionKind::Camera | PermissionKind::Microphone | PermissionKind::Autoplay => {
            PermissionResponse::Default
        }
        _ => PermissionResponse::Deny,
    }
}

fn main_window(app: &AppHandle, settings: Settings) -> tauri::Result<()> {
    let handle = app.clone();
    let hosts = settings.document_hosts;
    WebviewWindowBuilder::new(
        app,
        MAIN_WINDOW,
        WebviewUrl::App(settings.start_path.into()),
    )
    .title(app.package_info().name.clone())
    .inner_size(settings.size.0, settings.size.1)
    .min_inner_size(settings.min_size.0, settings.min_size.1)
    .use_https_scheme(true)
    .zoom_hotkeys_enabled(true)
    .on_permission_request(|_, kind| permission(kind))
    // The main window never leaves the app; a followed outside link opens where Windows opens such links.
    .on_navigation(|url| match destination(url, &[]) {
        Destination::App => true,
        Destination::Outside => {
            open_outside(url);
            false
        }
        Destination::Document | Destination::Refused => false,
    })
    .on_new_window(move |url, features| match destination(&url, &hosts) {
        place @ (Destination::App | Destination::Document) => {
            second_window(&handle, place, &hosts, features)
        }
        Destination::Outside => {
            open_outside(&url);
            NewWindowResponse::Deny
        }
        Destination::Refused => NewWindowResponse::Deny,
    })
    .build()?;
    Ok(())
}

/// A page of the app (terms, privacy) or a document next to the main window. It gets no device and opens no further window.
fn second_window(
    app: &AppHandle,
    place: Destination,
    hosts: &[String],
    features: NewWindowFeatures,
) -> NewWindowResponse<Wry> {
    let label = format!("page-{}", OPENED.fetch_add(1, Ordering::Relaxed));
    let hosts = hosts.to_vec();
    let blank = Url::parse(BLANK_PAGE).expect("constant address");
    let built = WebviewWindowBuilder::new(app, label, WebviewUrl::External(blank))
        .window_features(features)
        .title(app.package_info().name.clone())
        .use_https_scheme(true)
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_navigation(move |url| url.as_str() == BLANK_PAGE || destination(url, &hosts) == place)
        .on_new_window(|url, _| {
            if destination(&url, &[]) == Destination::Outside {
                open_outside(&url);
            }
            NewWindowResponse::Deny
        })
        .build();
    match built {
        Ok(window) => NewWindowResponse::Create { window },
        Err(_) => NewWindowResponse::Deny,
    }
}

fn main() {
    tauri::Builder::default()
        // First, as its documentation asks: a second start shows the running app instead of a second session.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .setup(|app| {
            let settings = settings(app.handle())?;
            main_window(app.handle(), settings)?;
            Ok(())
        })
        // The app ends with its main window: a terms page left open would keep it running, and a new start would show nothing.
        .on_window_event(|window, event| {
            if window.label() == MAIN_WINDOW && matches!(event, WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .run(tauri::generate_context!())
        .expect("MediConnect could not start");
}

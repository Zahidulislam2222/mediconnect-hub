//! Where an address may open. The page itself has no command of the app; every decision is made here.
use url::Url;

/// Windows shows the bundled page under this address (`use_https_scheme`); it is a protocol constant of Tauri.
const APP_HOST: &str = "tauri.localhost";

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Destination {
    /// The app's own pages.
    App,
    /// A document of the person (a short-lived signed address): shown in a window of the app, not in the browser's history.
    Document,
    /// Anything else a person may follow: the normal browser, mail or phone program of Windows.
    Outside,
    Refused,
}

pub fn destination(url: &Url, document_hosts: &[String]) -> Destination {
    let plain = url.username().is_empty() && url.password().is_none() && url.port().is_none();
    match (url.scheme(), url.host_str()) {
        ("https", Some(APP_HOST)) if plain => Destination::App,
        ("https", Some(host)) if plain && document_hosts.iter().any(|known| known == host) => {
            Destination::Document
        }
        ("https", Some(host)) if !host.ends_with(".localhost") => Destination::Outside,
        ("mailto" | "tel", _) => Destination::Outside,
        _ => Destination::Refused,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(url: &str) -> Destination {
        destination(
            &Url::parse(url).unwrap(),
            &["records.example.test".to_string()],
        )
    }

    #[test]
    fn only_the_apps_own_pages_stay_in_the_window() {
        assert_eq!(of("https://tauri.localhost/auth"), Destination::App);
        assert_eq!(of("http://tauri.localhost/auth"), Destination::Refused);
        assert_eq!(
            of("https://tauri.localhost:8443/auth"),
            Destination::Refused
        );
        assert_eq!(
            of("https://user:word@tauri.localhost/"),
            Destination::Refused
        );
        assert_eq!(of("https://ipc.localhost/run"), Destination::Refused);
        assert_eq!(
            of("https://tauri.localhost.example.test/"),
            Destination::Outside
        );
    }

    #[test]
    fn documents_open_only_from_the_exact_stores() {
        assert_eq!(
            of("https://records.example.test/a.pdf?X-Amz-Signature=1"),
            Destination::Document
        );
        assert_eq!(
            of("https://records.example.test:444/a.pdf"),
            Destination::Outside
        );
        assert_eq!(
            of("https://x.records.example.test/a.pdf"),
            Destination::Outside
        );
        assert_eq!(
            of("http://records.example.test/a.pdf"),
            Destination::Refused
        );
    }

    #[test]
    fn phone_and_mail_leave_and_everything_else_is_refused() {
        assert_eq!(of("tel:911"), Destination::Outside);
        assert_eq!(of("mailto:help@example.test"), Destination::Outside);
        assert_eq!(of("https://example.test/"), Destination::Outside);
        for url in [
            "http://example.test/",
            "file:///C:/Windows/system32/calc.exe",
            "ms-settings:privacy",
            "javascript:alert(1)",
            "data:text/html,x",
            "search-ms:query=x",
            "about:blank",
        ] {
            assert_eq!(of(url), Destination::Refused, "{url}");
        }
    }
}

//! Where the window may go. The page lives at one loopback address; everything else is opened in
//! the default browser or refused, so the window never leaves the app.

use url::Url;

const LOOPBACK_HOST: &str = "127.0.0.1";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationAction {
    /// Same origin as the app: let the window go there.
    Allow,
    /// Another web site: hand it to the default browser, keep the window where it is.
    OpenExternal,
    /// Anything else (files, scripts, other schemes): refuse.
    Block,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RouteError {
    BadPort,
    EmptyToken,
    BadRoute(String),
}

impl std::fmt::Display for RouteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadPort => write!(f, "the port must be between 1 and 65535"),
            Self::EmptyToken => write!(f, "the session token must not be empty"),
            Self::BadRoute(route) => write!(f, "invalid internal route \"{route}\""),
        }
    }
}

impl std::error::Error for RouteError {}

/// The app's own address, `http://127.0.0.1:<port>`, for [`decide_navigation`].
pub fn app_origin(port: u16) -> Result<Url, RouteError> {
    if port == 0 {
        return Err(RouteError::BadPort);
    }
    Url::parse(&format!("http://{LOOPBACK_HOST}:{port}")).map_err(|_| RouteError::BadPort)
}

fn with_token(mut url: Url, token: &str) -> Result<Url, RouteError> {
    if token.trim().is_empty() {
        return Err(RouteError::EmptyToken);
    }
    let encoded: String = url::form_urlencoded::byte_serialize(token.as_bytes()).collect();
    url.set_fragment(Some(&format!("token={encoded}")));
    Ok(url)
}

/// `http://127.0.0.1:<port>/#token=<token>`: the page the window opens at launch.
pub fn build_launch_url(port: u16, token: &str) -> Result<Url, RouteError> {
    with_token(app_origin(port)?, token)
}

/// The same page at an internal route, for the tray's Settings and a notification click.
pub fn build_route_url(port: u16, route: &str, token: &str) -> Result<Url, RouteError> {
    let origin = app_origin(port)?;
    let trimmed = route.trim();
    let normalized = if trimmed.starts_with('/') {
        trimmed.to_owned()
    } else {
        format!("/{trimmed}")
    };
    if normalized.starts_with("//")
        || normalized.starts_with("/\\")
        || normalized.chars().any(char::is_control)
    {
        return Err(RouteError::BadRoute(route.to_owned()));
    }
    let joined = origin
        .join(&normalized)
        .map_err(|_| RouteError::BadRoute(route.to_owned()))?;
    if joined.origin() != origin.origin() || joined.scheme() != "http" {
        return Err(RouteError::BadRoute(route.to_owned()));
    }
    with_token(joined, token)
}

/// What to do when the page asks to go to `target`, given the address the app runs at.
pub fn decide_navigation(target: &Url, app_origin: &Url) -> NavigationAction {
    if !matches!(target.scheme(), "http" | "https") {
        return NavigationAction::Block;
    }
    let same_origin = target.origin() == app_origin.origin();
    let no_credentials = target.username().is_empty() && target.password().is_none();
    if same_origin && no_credentials {
        return NavigationAction::Allow;
    }
    if target.host_str().is_some_and(|host| !host.is_empty()) {
        return NavigationAction::OpenExternal;
    }
    NavigationAction::Block
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn the_launch_url_carries_the_token_in_the_fragment() {
        assert_eq!(
            build_launch_url(3001, "abc-DEF_123").unwrap().as_str(),
            "http://127.0.0.1:3001/#token=abc-DEF_123"
        );
    }

    #[test]
    fn the_launch_url_refuses_port_zero_and_a_blank_token() {
        assert_eq!(build_launch_url(0, "t").unwrap_err(), RouteError::BadPort);
        assert_eq!(
            build_launch_url(1, "  ").unwrap_err(),
            RouteError::EmptyToken
        );
    }

    #[test]
    fn a_route_url_keeps_path_and_query_and_adds_the_token() {
        assert_eq!(
            build_route_url(40000, "/threads/t1?tab=diff", "tok")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:40000/threads/t1?tab=diff#token=tok"
        );
        assert_eq!(
            build_route_url(40000, "settings", "tok").unwrap().as_str(),
            "http://127.0.0.1:40000/settings#token=tok"
        );
    }

    #[test]
    fn a_route_cannot_leave_the_app() {
        for bad in [
            "//evil.example/x",
            "/\\evil.example",
            "/a\nb",
            "/a\u{7f}",
            "http://evil.example/",
        ] {
            let result = build_route_url(40000, bad, "tok");
            match result {
                Ok(found) => assert_eq!(
                    found.origin(),
                    url("http://127.0.0.1:40000").origin(),
                    "route {bad:?} escaped to {found}"
                ),
                Err(error) => assert!(matches!(error, RouteError::BadRoute(_)), "{bad:?}"),
            }
        }
    }

    #[test]
    fn same_origin_pages_are_allowed() {
        let app = url("http://127.0.0.1:3001");
        assert_eq!(
            decide_navigation(&url("http://127.0.0.1:3001/settings#token=x"), &app),
            NavigationAction::Allow
        );
    }

    #[test]
    fn other_sites_go_to_the_browser() {
        let app = url("http://127.0.0.1:3001");
        for target in [
            "https://example.com/docs",
            "http://127.0.0.1:3002/",
            "http://localhost:3001/",
            "https://user:pw@127.0.0.1:3001/",
        ] {
            assert_eq!(
                decide_navigation(&url(target), &app),
                NavigationAction::OpenExternal,
                "{target}"
            );
        }
    }

    #[test]
    fn credentials_on_the_app_origin_are_not_allowed_in_the_window() {
        let app = url("http://127.0.0.1:3001");
        assert_ne!(
            decide_navigation(&url("http://u:p@127.0.0.1:3001/"), &app),
            NavigationAction::Allow
        );
    }

    #[test]
    fn files_scripts_and_other_schemes_are_blocked() {
        let app = url("http://127.0.0.1:3001");
        for target in [
            "file:///C:/Windows/win.ini",
            "javascript:alert(1)",
            "data:text/html,hi",
            "about:blank",
            "mailto:a@example.com",
            "ftp://example.com/x",
        ] {
            assert_eq!(
                decide_navigation(&url(target), &app),
                NavigationAction::Block,
                "{target}"
            );
        }
    }
}

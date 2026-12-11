//! The one window: a WebView2 page at the server's loopback address. It is shown only after the
//! page loaded, remembers its size, position and maximised state, hides to the tray when closed,
//! and never leaves the app: other sites open in the default browser.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::utils::config::Color;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{
    AppHandle, Manager, Runtime, Theme, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};
use url::Url;

use crate::navigation::{build_route_url, decide_navigation, NavigationAction};
use crate::state::AppState;
use crate::tray::PRODUCT_NAME;
use crate::webview_memory::{set_memory_level, MemoryLevel};

pub const MAIN_LABEL: &str = "main";

const DEFAULT_WIDTH: f64 = 1440.0;
const DEFAULT_HEIGHT: f64 = 900.0;
const MIN_WIDTH: f64 = 900.0;
const MIN_HEIGHT: f64 = 600.0;
/// The page background (`--bg`) in each appearance, shown until the first paint.
const BACKGROUND_DARK: Color = Color(0x14, 0x16, 0x22, 0xff);
const BACKGROUND_LIGHT: Color = Color(0xe6, 0xee, 0xfc, 0xff);

/// What the window remembers between launches. Not whether it was visible: that is decided at
/// launch, after the server is healthy.
pub fn remembered_state() -> StateFlags {
    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED
}

/// Pressing Ctrl+N in the page opens a new thread, the way the Electron shell did it. The page
/// binds it as Mod+N in a standalone window and Mod+Alt+N in a browser tab, so both are sent.
const NEW_THREAD_SCRIPT: &str = "(() => { \
const target = document.activeElement || document; \
for (const altKey of [false, true]) { \
target.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, altKey, bubbles: true, cancelable: true })); \
target.dispatchEvent(new KeyboardEvent('keyup', { key: 'n', code: 'KeyN', ctrlKey: true, altKey, bubbles: true, cancelable: true })); \
} })();";

/// Opens the window (hidden) on the launch URL. It shows itself once the page finished loading.
pub fn create_main<R: Runtime>(
    app: &AppHandle<R>,
    launch_url: Url,
    app_origin: Url,
) -> tauri::Result<WebviewWindow<R>> {
    let navigation_origin = app_origin.clone();
    let shown = Arc::new(AtomicBool::new(false));

    let window = WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::External(launch_url))
        .title(PRODUCT_NAME)
        .inner_size(DEFAULT_WIDTH, DEFAULT_HEIGHT)
        .min_inner_size(MIN_WIDTH, MIN_HEIGHT)
        .background_color(BACKGROUND_DARK)
        .visible(false)
        .on_navigation(move |url| route_navigation(url, &navigation_origin))
        .on_new_window(move |url, _features| {
            route_navigation(&url, &app_origin);
            NewWindowResponse::Deny
        })
        .on_page_load(move |window, payload| {
            if payload.event() == PageLoadEvent::Finished && !shown.swap(true, Ordering::SeqCst) {
                show(&window);
            }
        })
        .build()?;

    if window.theme().ok() == Some(Theme::Light) {
        let _ = window.set_background_color(Some(BACKGROUND_LIGHT));
    }

    let events_app = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Focused(focused) => tell_server_about_focus(&events_app, *focused),
        WindowEvent::CloseRequested { api, .. } => {
            let has_tray = events_app.state::<AppState>().has_tray();
            if has_tray {
                api.prevent_close();
                let _ = events_app.save_window_state(remembered_state());
                if let Some(window) = events_app.get_webview_window(MAIN_LABEL) {
                    let _ = window.hide();
                    set_memory_level(&window, MemoryLevel::Low);
                }
                tell_server_about_focus(&events_app, false);
            }
        }
        _ => {}
    });
    Ok(window)
}

/// Lets the window go to the app's own pages. Other web sites open in the default browser, and
/// everything else is refused. Returns whether the window may navigate.
fn route_navigation(url: &Url, app_origin: &Url) -> bool {
    match decide_navigation(url, app_origin) {
        NavigationAction::Allow => true,
        NavigationAction::OpenExternal => {
            if let Err(error) = tauri_plugin_opener::open_url(url.as_str(), None::<&str>) {
                log::warn!("could not open a link in the default browser: {error}");
            }
            false
        }
        NavigationAction::Block => false,
    }
}

fn show<R: Runtime>(window: &WebviewWindow<R>) {
    set_memory_level(window, MemoryLevel::Normal);
    let _ = window.show();
    let _ = window.set_focus();
}

fn tell_server_about_focus<R: Runtime>(app: &AppHandle<R>, focused: bool) {
    if let Some(server) = app.state::<AppState>().server() {
        server.send_window_focus(focused);
    }
}

/// Brings the window forward: shown, restored from the taskbar and focused. This is also what a
/// second launch does.
pub fn focus_main<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    show(&window);
}

/// Brings the window forward and moves the page to `route` (a notification click, the tray's
/// Settings). The session token travels in the URL fragment, as at launch.
pub fn open_route<R: Runtime>(app: &AppHandle<R>, route: &str) {
    let state = app.state::<AppState>();
    let Some(port) = state.port() else {
        return;
    };
    focus_main(app);
    match build_route_url(port, route, state.config.session_token()) {
        Ok(url) => {
            if let Some(window) = app.get_webview_window(MAIN_LABEL) {
                if let Err(error) = window.navigate(url) {
                    log::warn!("could not open a route in the window: {error}");
                }
            }
        }
        Err(error) => log::warn!("ignored an unusable route: {error}"),
    }
}

/// The tray's New thread: forward the window and press Ctrl+N in the page.
pub fn open_new_thread<R: Runtime>(app: &AppHandle<R>) {
    focus_main(app);
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        if let Err(error) = window.eval(NEW_THREAD_SCRIPT) {
            log::warn!("could not open a new thread: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin() -> Url {
        Url::parse("http://127.0.0.1:3001").unwrap()
    }

    #[test]
    fn the_window_may_go_to_its_own_pages_only() {
        assert!(route_navigation(
            &Url::parse("http://127.0.0.1:3001/settings#token=x").unwrap(),
            &origin()
        ));
        for refused in [
            "file:///C:/Windows/win.ini",
            "javascript:alert(1)",
            "about:blank",
            "data:text/html,x",
        ] {
            assert!(
                !route_navigation(&Url::parse(refused).unwrap(), &origin()),
                "{refused}"
            );
        }
    }

    #[test]
    fn remembers_size_position_and_maximised_but_not_visibility() {
        let flags = remembered_state();
        assert!(flags.contains(StateFlags::SIZE));
        assert!(flags.contains(StateFlags::POSITION));
        assert!(flags.contains(StateFlags::MAXIMIZED));
        assert!(!flags.contains(StateFlags::VISIBLE));
    }

    #[test]
    fn the_new_thread_script_presses_ctrl_n_with_and_without_alt() {
        assert!(NEW_THREAD_SCRIPT.contains("ctrlKey: true"));
        assert!(NEW_THREAD_SCRIPT.contains("[false, true]"));
        assert!(NEW_THREAD_SCRIPT.contains("key: 'n'"));
    }
}

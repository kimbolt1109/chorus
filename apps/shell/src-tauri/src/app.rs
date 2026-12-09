//! Wires the shell together: plugins, the tray, the server link, the window, quitting and what to
//! do when the server stops.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;

use tauri::{AppHandle, Manager, RunEvent, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::config::{self, pick_existing, QuitMode};
use crate::navigation::{app_origin, build_launch_url};
use crate::server::{self, ServerEvent, STARTUP_TIMEOUT, STOP_GRACE};
use crate::state::AppState;
use crate::tray::{self, TrayAction, PRODUCT_NAME};
use crate::{notify, window};

/// `apps/` when running from a checkout: this crate is `apps/shell/src-tauri`.
fn checkout_apps_dir() -> Option<PathBuf> {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .map(Path::to_path_buf)
}

/// Where the server entry may be: next to the installed app, or in this checkout's build output.
fn server_candidates(resource_dir: Option<PathBuf>) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if let Some(dir) = resource_dir {
        found.push(dir.join("server").join("dist").join("index.js"));
    }
    if let Some(apps) = checkout_apps_dir() {
        found.push(apps.join("server").join("dist").join("index.js"));
    }
    found
}

fn web_candidates(resource_dir: Option<PathBuf>) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if let Some(dir) = resource_dir {
        found.push(dir.join("web").join("dist"));
    }
    if let Some(apps) = checkout_apps_dir() {
        found.push(apps.join("web").join("dist"));
    }
    found
}

/// The quit prompt, as before for `APP_QUIT_MODE=confirm`, now also naming busy agents.
fn quit_prompt(working: u32) -> String {
    match working {
        0 => format!("Quit {PRODUCT_NAME} and stop the local server?"),
        1 => format!("1 agent is still working. Quit {PRODUCT_NAME} and stop the local server?"),
        many => {
            format!(
                "{many} agents are still working. Quit {PRODUCT_NAME} and stop the local server?"
            )
        }
    }
}

fn server_stopped_message(code: Option<i32>) -> String {
    let reason = code.map_or("it was stopped".to_owned(), |code| {
        format!("exit code {code}")
    });
    format!("The local server stopped ({reason}). Reopen {PRODUCT_NAME} to resume.")
}

fn with_detail(message: &str, detail: &str) -> String {
    if detail.is_empty() {
        message.to_owned()
    } else {
        format!("{message}\n\n{detail}")
    }
}

pub fn run() {
    let builder = tauri::Builder::default()
        // Must be first: a second launch hands over to the running window and exits.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            window::focus_main(app);
        }))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(window::remembered_state())
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            setup(app.handle());
            Ok(())
        });

    builder
        .build(tauri::generate_context!())
        .expect("error while building the Uriel shell")
        .run(|app, event| match event {
            RunEvent::ExitRequested { code, api, .. } => {
                // No code means the last window closed; with a tray icon the app keeps running.
                let keep_running = code.is_none()
                    && app
                        .try_state::<AppState>()
                        .is_some_and(|state| state.has_tray() && !state.is_quitting());
                if keep_running {
                    api.prevent_exit();
                }
            }
            RunEvent::Exit => {
                if let Some(server) = app.try_state::<AppState>().and_then(|state| state.server()) {
                    server.stop(STOP_GRACE);
                }
            }
            _ => {}
        });
}

fn setup<R: Runtime>(app: &AppHandle<R>) {
    let config = match config::load_from_process_env() {
        Ok(config) => config,
        Err(error) => {
            let handle = app.clone();
            app.dialog()
                .message(error.to_string())
                .title(format!("{PRODUCT_NAME} failed to start"))
                .kind(MessageDialogKind::Error)
                .show(move |_| handle.exit(2));
            return;
        }
    };
    app.manage(AppState::new(config));

    let click_app = app.clone();
    if let Err(error) = notify::on_click(app, move |route| window::open_route(&click_app, &route)) {
        log::warn!("notification clicks will not open the app: {error}");
    }

    match tray::build(app, on_tray_action) {
        Ok(_) => app.state::<AppState>().set_tray_present(true),
        Err(error) => log::warn!("no tray icon: {error}"),
    }

    let launch_app = app.clone();
    thread::spawn(move || launch(&launch_app));
}

fn on_tray_action<R: Runtime>(app: &AppHandle<R>, action: TrayAction) {
    match action {
        TrayAction::Open => window::focus_main(app),
        TrayAction::NewThread => window::open_new_thread(app),
        TrayAction::Settings => window::open_route(app, "/settings"),
        TrayAction::Quit => request_quit(app),
    }
}

/// Starts the server, waits until it is healthy, then opens the window.
fn launch<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<AppState>();
    let resource_dir = app
        .path()
        .resource_dir()
        .ok()
        .map(config::without_verbatim_prefix);
    let entry = pick_existing(
        state.config.server_entry.as_deref(),
        &server_candidates(resource_dir.clone()),
        Path::exists,
    );
    let web_dir = pick_existing(
        state.config.web_dir.as_deref(),
        &web_candidates(resource_dir),
        Path::exists,
    );
    if !entry.exists() {
        fail(
            app,
            &format!("{PRODUCT_NAME} failed to start"),
            &format!(
                "The server was not found at {}. Build it with `pnpm run build` and reopen {PRODUCT_NAME}.",
                entry.display()
            ),
        );
        return;
    }

    let launch = server::build_launch(&state.config, entry, web_dir);
    let events_app = app.clone();
    let running = match server::start(&launch, STARTUP_TIMEOUT, move |event| {
        on_server_event(&events_app, event);
    }) {
        Ok(running) => Arc::new(running),
        Err(error) => {
            fail(
                app,
                &format!("{PRODUCT_NAME} failed to start"),
                &error.to_string(),
            );
            return;
        }
    };
    state.set_server(Arc::clone(&running));

    let urls = build_launch_url(running.port(), state.config.session_token())
        .and_then(|launch_url| app_origin(running.port()).map(|origin| (launch_url, origin)));
    let opened = match urls {
        Ok((launch_url, origin)) => {
            window::create_main(app, launch_url, origin).map_err(|error| error.to_string())
        }
        Err(error) => Err(error.to_string()),
    };
    match opened {
        Ok(window) => running.send_window_focus(window.is_focused().unwrap_or(false)),
        Err(error) => fail(
            app,
            &format!("{PRODUCT_NAME} failed to start"),
            &format!("{PRODUCT_NAME} could not open its window: {error}"),
        ),
    }
}

fn on_server_event<R: Runtime>(app: &AppHandle<R>, event: ServerEvent) {
    match event {
        ServerEvent::Notify {
            title, body, route, ..
        } => {
            if let Err(error) = notify::show(app, &title, &body, &route) {
                log::warn!("could not show a notification: {error}");
            }
        }
        ServerEvent::Busy(working) => app.state::<AppState>().set_working(working),
        ServerEvent::Stopped { code, stderr } => fail(
            app,
            &format!("{PRODUCT_NAME} server stopped"),
            &with_detail(&server_stopped_message(code), &stderr),
        ),
    }
}

/// Shows an error box, then quits. Blocks its thread until the box is closed; never call it from
/// the event loop.
fn fail<R: Runtime>(app: &AppHandle<R>, title: &str, message: &str) {
    if !app.state::<AppState>().begin_quit() {
        return;
    }
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Error)
        .blocking_show();
    app.exit(1);
}

/// Quits, asking first when `APP_QUIT_MODE=confirm`. Runs off the event loop so the question can
/// wait for an answer.
fn request_quit<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    thread::spawn(move || {
        let state = app.state::<AppState>();
        if !state.begin_quit() {
            return;
        }
        if state.config.quit_mode == QuitMode::Confirm {
            let confirmed = app
                .dialog()
                .message(quit_prompt(state.working()))
                .title(PRODUCT_NAME)
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    format!("Quit {PRODUCT_NAME}"),
                    "Cancel".to_owned(),
                ))
                .blocking_show();
            if !confirmed {
                state.cancel_quit();
                return;
            }
        }
        app.exit(0);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_quit_prompt_names_busy_agents() {
        assert_eq!(quit_prompt(0), "Quit Uriel and stop the local server?");
        assert_eq!(
            quit_prompt(1),
            "1 agent is still working. Quit Uriel and stop the local server?"
        );
        assert_eq!(
            quit_prompt(4),
            "4 agents are still working. Quit Uriel and stop the local server?"
        );
    }

    #[test]
    fn a_stopped_server_is_explained_with_its_exit_code() {
        assert_eq!(
            server_stopped_message(Some(1)),
            "The local server stopped (exit code 1). Reopen Uriel to resume."
        );
        assert_eq!(
            server_stopped_message(None),
            "The local server stopped (it was stopped). Reopen Uriel to resume."
        );
    }

    #[test]
    fn error_detail_is_added_only_when_there_is_some() {
        assert_eq!(with_detail("a", ""), "a");
        assert_eq!(with_detail("a", "b"), "a\n\nb");
    }

    #[test]
    fn the_server_is_looked_for_in_the_install_then_the_checkout() {
        let found = server_candidates(Some(PathBuf::from("C:\\Uriel")));
        assert_eq!(
            found.first(),
            Some(
                &PathBuf::from("C:\\Uriel")
                    .join("server")
                    .join("dist")
                    .join("index.js")
            )
        );
        assert!(found
            .last()
            .is_some_and(|path| path.ends_with(Path::new("server").join("dist").join("index.js"))));
        let web = web_candidates(None);
        assert!(web
            .last()
            .is_some_and(|path| path.ends_with(Path::new("web").join("dist"))));
    }
}

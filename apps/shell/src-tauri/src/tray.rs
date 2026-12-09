//! The tray icon: Open, New thread, Settings and Quit. Closing the window leaves Uriel running
//! here.

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Runtime};

pub const PRODUCT_NAME: &str = "Uriel";

const ID_OPEN: &str = "tray-open";
const ID_NEW_THREAD: &str = "tray-new-thread";
const ID_SETTINGS: &str = "tray-settings";
const ID_QUIT: &str = "tray-quit";

const TRAY_ICON: &[u8] = include_bytes!("../icons/32x32.png");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayAction {
    Open,
    NewThread,
    Settings,
    Quit,
}

/// The menu entries in order: id, label, what it does. A `None` action is the separator.
const MENU: [(&str, &str, Option<TrayAction>); 5] = [
    (ID_OPEN, "Open Uriel", Some(TrayAction::Open)),
    (ID_NEW_THREAD, "New thread", Some(TrayAction::NewThread)),
    (ID_SETTINGS, "Settings", Some(TrayAction::Settings)),
    ("", "", None),
    (ID_QUIT, "Quit Uriel", Some(TrayAction::Quit)),
];

pub fn action_for_menu_id(id: &str) -> Option<TrayAction> {
    MENU.iter()
        .find(|(item_id, _, action)| !item_id.is_empty() && *item_id == id && action.is_some())
        .and_then(|(_, _, action)| *action)
}

/// Adds the tray icon and keeps it for the life of the app. `on_action` runs on the event loop.
pub fn build<R: Runtime>(
    app: &AppHandle<R>,
    on_action: impl Fn(&AppHandle<R>, TrayAction) + Send + Sync + 'static,
) -> tauri::Result<TrayIcon<R>> {
    let menu = Menu::new(app)?;
    for (id, label, action) in MENU {
        if action.is_none() {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        } else {
            menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)?;
        }
    }

    let on_action = std::sync::Arc::new(on_action);
    let on_menu = std::sync::Arc::clone(&on_action);
    TrayIconBuilder::with_id("uriel")
        .icon(Image::from_bytes(TRAY_ICON)?)
        .tooltip(PRODUCT_NAME)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| {
            if let Some(action) = action_for_menu_id(event.id().as_ref()) {
                on_menu(app, action);
            }
        })
        .on_tray_icon_event(move |tray, event| {
            let opens = matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                }
            );
            if opens {
                on_action(tray.app_handle(), TrayAction::Open);
            }
        })
        .build(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_ids_map_to_their_actions() {
        assert_eq!(action_for_menu_id("tray-open"), Some(TrayAction::Open));
        assert_eq!(
            action_for_menu_id("tray-new-thread"),
            Some(TrayAction::NewThread)
        );
        assert_eq!(
            action_for_menu_id("tray-settings"),
            Some(TrayAction::Settings)
        );
        assert_eq!(action_for_menu_id("tray-quit"), Some(TrayAction::Quit));
        assert_eq!(action_for_menu_id(""), None);
        assert_eq!(action_for_menu_id("something-else"), None);
    }

    #[test]
    fn the_menu_reads_open_new_thread_settings_quit_with_the_product_name() {
        let labels: Vec<&str> = MENU
            .iter()
            .filter(|(_, _, action)| action.is_some())
            .map(|(_, label, _)| *label)
            .collect();
        assert_eq!(
            labels,
            ["Open Uriel", "New thread", "Settings", "Quit Uriel"]
        );
        assert_eq!(PRODUCT_NAME, "Uriel");
    }
}

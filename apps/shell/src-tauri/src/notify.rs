//! Shows the notifications the server asks for and reports a click on one. Whether to notify at
//! all (window focus, the owner's preference) is decided in the server; this only displays.

use tauri::{AppHandle, Runtime};
use tauri_plugin_notification::{ActionPerformed, NotificationExt};

/// Where the page to open travels: inside the notification, so a click needs no lookup table.
const ROUTE_KEY: &str = "route";
/// The action id the plugin reports for a click on the notification itself.
const CLICK_ACTION: &str = "tap";

/// Shows one notification. A click is reported to the handler given to [`on_click`].
pub fn show<R: Runtime>(
    app: &AppHandle<R>,
    title: &str,
    body: &str,
    route: &str,
) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .extra(ROUTE_KEY, route)
        .show()
        .map_err(|error| error.to_string())
}

/// Registers who hears about clicks. Call it before the first [`show`]: the plugin only reports
/// clicks on notifications shown after a handler exists. The handler runs on a background thread
/// and gets the route the server named.
pub fn on_click<R: Runtime>(
    app: &AppHandle<R>,
    handler: impl Fn(String) + Send + Sync + 'static,
) -> Result<(), String> {
    app.notification()
        .on_action(move |performed| {
            if let Some(route) = route_of_click(performed) {
                handler(route);
            }
        })
        .map_err(|error| error.to_string())
}

/// The route inside a click, or `None` for any other action or a notification without one.
pub fn route_of_click(performed: &ActionPerformed) -> Option<String> {
    if performed.action_id() != CLICK_ACTION {
        return None;
    }
    performed
        .notification()?
        .extra()
        .get(ROUTE_KEY)?
        .as_str()
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The payload the plugin builds on Windows for a click (`performed("tap", &data)`), with the
    /// notification written the way `NotificationData` serializes.
    fn click(action: &str, extra: serde_json::Value) -> ActionPerformed {
        serde_json::from_value(json!({
            "actionId": action,
            "inputValue": null,
            "notification": {
                "id": 7,
                "title": "Uriel - Approval needed",
                "body": "Run npm test?",
                "extra": extra,
            },
        }))
        .unwrap()
    }

    #[test]
    fn a_click_carries_the_route_it_was_shown_with() {
        let performed = click("tap", json!({ "route": "/t/abc?x=1" }));
        assert_eq!(route_of_click(&performed), Some("/t/abc?x=1".to_owned()));
    }

    #[test]
    fn other_actions_and_routeless_notifications_open_nothing() {
        assert_eq!(
            route_of_click(&click("snooze", json!({ "route": "/t/abc" }))),
            None
        );
        assert_eq!(route_of_click(&click("tap", json!({}))), None);
        assert_eq!(route_of_click(&click("tap", json!({ "route": 5 }))), None);
    }

    #[test]
    fn a_click_without_a_readable_notification_opens_nothing() {
        let performed: ActionPerformed =
            serde_json::from_value(json!({ "actionId": "tap", "notification": "garbled" }))
                .unwrap();
        assert_eq!(route_of_click(&performed), None);
    }
}

//! The messages the shell and the server swap as lines of JSON on the server's standard streams
//! (`APP_SHELL_STDIO=1`). The server side lives in
//! `apps/server/src/infrastructure/process/shellStdio.ts`.

use serde_json::Value;

/// One line the server wrote to its stdout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerMessage {
    /// The server is listening on this port.
    Ready { port: u16 },
    /// Something needs the owner; `route` is the page to open when they click it.
    Notify {
        id: String,
        title: String,
        body: String,
        route: String,
    },
    /// How many agents are working right now.
    Busy { working: u32 },
}

/// Returns `None` for anything that is not a known, well-formed message (the server's logger and
/// anything else that reaches stdout is not ours to interpret). Never panics.
pub fn parse_server_line(line: &str) -> Option<ServerMessage> {
    let value: Value = serde_json::from_str(line.trim_end_matches('\r')).ok()?;
    let record = value.as_object()?;
    match record.get("type")?.as_str()? {
        "chorus.ready" => {
            let port = record.get("port")?.as_u64()?;
            match u16::try_from(port) {
                Ok(port) if port >= 1 => Some(ServerMessage::Ready { port }),
                _ => None,
            }
        }
        "chorus.notify" => Some(ServerMessage::Notify {
            id: record.get("id")?.as_str()?.to_owned(),
            title: record.get("title")?.as_str()?.to_owned(),
            body: record.get("body")?.as_str()?.to_owned(),
            route: record.get("route")?.as_str()?.to_owned(),
        }),
        "chorus.busy" => {
            let working = u32::try_from(record.get("working")?.as_u64()?).ok()?;
            Some(ServerMessage::Busy { working })
        }
        _ => None,
    }
}

/// The line that asks the server to shut down in an orderly way.
pub fn shutdown_line() -> String {
    "{\"type\":\"chorus.shutdown\"}\n".to_owned()
}

/// The line that tells the server whether the window has focus.
pub fn window_focus_line(focused: bool) -> String {
    format!("{{\"type\":\"chorus.window\",\"focused\":{focused}}}\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ready() {
        assert_eq!(
            parse_server_line(r#"{"type":"chorus.ready","port":43125}"#),
            Some(ServerMessage::Ready { port: 43125 })
        );
    }

    #[test]
    fn refuses_a_ready_with_a_bad_port() {
        for line in [
            r#"{"type":"chorus.ready","port":0}"#,
            r#"{"type":"chorus.ready","port":70000}"#,
            r#"{"type":"chorus.ready","port":-3}"#,
            r#"{"type":"chorus.ready","port":"80"}"#,
            r#"{"type":"chorus.ready"}"#,
        ] {
            assert_eq!(parse_server_line(line), None, "{line}");
        }
    }

    #[test]
    fn parses_notify_with_every_field() {
        assert_eq!(
            parse_server_line(
                r#"{"type":"chorus.notify","id":"n1","title":"Uriel - Approval needed","body":"Run rm?","route":"/threads/t1"}"#
            ),
            Some(ServerMessage::Notify {
                id: "n1".to_owned(),
                title: "Uriel - Approval needed".to_owned(),
                body: "Run rm?".to_owned(),
                route: "/threads/t1".to_owned(),
            })
        );
    }

    #[test]
    fn refuses_a_notify_missing_a_field() {
        assert_eq!(
            parse_server_line(r#"{"type":"chorus.notify","id":"n1","title":"t","body":"b"}"#),
            None
        );
    }

    #[test]
    fn parses_busy() {
        assert_eq!(
            parse_server_line(r#"{"type":"chorus.busy","working":3}"#),
            Some(ServerMessage::Busy { working: 3 })
        );
        assert_eq!(
            parse_server_line(r#"{"type":"chorus.busy","working":-1}"#),
            None
        );
    }

    #[test]
    fn ignores_unknown_and_malformed_lines() {
        for line in [
            "",
            "plain log line",
            "[1,2]",
            "null",
            r#"{"type":"chorus.other"}"#,
            r#"{"type":7}"#,
            r#"{"port":1}"#,
            r#"{"type":"chorus.ready","port":"#,
        ] {
            assert_eq!(parse_server_line(line), None, "{line}");
        }
    }

    #[test]
    fn tolerates_a_carriage_return() {
        assert_eq!(
            parse_server_line("{\"type\":\"chorus.ready\",\"port\":9}\r"),
            Some(ServerMessage::Ready { port: 9 })
        );
    }

    #[test]
    fn shell_lines_end_in_one_newline_and_match_what_the_server_parses() {
        assert_eq!(shutdown_line(), "{\"type\":\"chorus.shutdown\"}\n");
        assert_eq!(
            window_focus_line(true),
            "{\"type\":\"chorus.window\",\"focused\":true}\n"
        );
        assert_eq!(
            window_focus_line(false),
            "{\"type\":\"chorus.window\",\"focused\":false}\n"
        );
    }
}

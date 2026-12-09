//! The shell's server link against a stand-in server (tests/fixtures/fake-server.mjs) that speaks
//! the same stdio protocol as apps/server. Needs `node` on PATH.

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::Command;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use uriel_shell_lib::server::{
    check_health, start, RunningServer, ServerError, ServerEvent, ServerLaunch,
};

struct Harness {
    launch: ServerLaunch,
    log_file: PathBuf,
}

impl Harness {
    fn new(name: &str, mode: &str, extra_env: &[(&str, &str)]) -> Self {
        let log_file = std::env::temp_dir().join(format!(
            "uriel-shell-test-{}-{name}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&log_file);
        let mut env = vec![
            ("FAKE_MODE".to_owned(), mode.to_owned()),
            (
                "FAKE_LOG_FILE".to_owned(),
                log_file.to_string_lossy().into_owned(),
            ),
            ("APP_PORT".to_owned(), "0".to_owned()),
            ("APP_HOST".to_owned(), "127.0.0.1".to_owned()),
            ("APP_SESSION_TOKEN".to_owned(), "t".repeat(43)),
            ("APP_WEB_DIR".to_owned(), "web-dir".to_owned()),
            ("APP_DATA_DIR".to_owned(), "data-dir".to_owned()),
            ("APP_LOG_LEVEL".to_owned(), "warn".to_owned()),
            ("APP_SHELL_STDIO".to_owned(), "1".to_owned()),
        ];
        env.extend(
            extra_env
                .iter()
                .map(|(k, v)| ((*k).to_owned(), (*v).to_owned())),
        );
        Self {
            launch: ServerLaunch {
                node: OsString::from("node"),
                entry: PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("tests")
                    .join("fixtures")
                    .join("fake-server.mjs"),
                env,
                env_remove: vec!["ELECTRON_RUN_AS_NODE".to_owned()],
            },
            log_file,
        }
    }

    fn log(&self) -> String {
        std::fs::read_to_string(&self.log_file).unwrap_or_default()
    }

    fn wait_for_log(&self, needle: &str, within: Duration) -> bool {
        let deadline = Instant::now() + within;
        while Instant::now() < deadline {
            if self.log().contains(needle) {
                return true;
            }
            thread::sleep(Duration::from_millis(25));
        }
        false
    }

    fn start(
        &self,
        timeout: Duration,
    ) -> (
        Result<RunningServer, ServerError>,
        mpsc::Receiver<ServerEvent>,
    ) {
        let (tx, rx) = mpsc::channel();
        let result = start(&self.launch, timeout, move |event| {
            let _ = tx.send(event);
        });
        (result, rx)
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.log_file);
    }
}

fn next_event(events: &mpsc::Receiver<ServerEvent>) -> ServerEvent {
    events
        .recv_timeout(Duration::from_secs(5))
        .expect("an event from the server")
}

#[cfg(windows)]
fn process_is_alive(pid: u32) -> bool {
    let output = Command::new("tasklist")
        .args(["/FI", &format!("PID eq {pid}"), "/NH"])
        .output()
        .expect("tasklist runs");
    String::from_utf8_lossy(&output.stdout).contains(&pid.to_string())
}

#[cfg(windows)]
fn grandchild_pid(harness: &Harness) -> u32 {
    assert!(harness.wait_for_log("grandchild ", Duration::from_secs(5)));
    harness
        .log()
        .lines()
        .find_map(|line| line.strip_prefix("grandchild "))
        .and_then(|pid| pid.trim().parse().ok())
        .expect("a grandchild pid in the log")
}

#[test]
fn starts_once_ready_and_healthy_and_passes_the_environment() {
    let harness = Harness::new("env", "ok", &[]);
    let (result, _events) = harness.start(Duration::from_secs(10));
    let server = result.expect("the server starts");

    assert!(server.port() > 0);
    assert!(check_health(server.port(), Duration::from_secs(2)));
    assert!(harness.wait_for_log("env ", Duration::from_secs(5)));
    let log = harness.log();
    assert!(log.contains("shell_stdio=1"), "{log}");
    assert!(log.contains("host=127.0.0.1"), "{log}");
    assert!(log.contains("data=data-dir"), "{log}");
    assert!(log.contains("web=web-dir"), "{log}");
    assert!(log.contains("level=warn"), "{log}");
    assert!(log.contains("token_length=43"), "{log}");
    server.stop(Duration::from_secs(5));
}

#[test]
fn removes_electron_run_as_node_from_the_environment() {
    let harness = Harness::new("electron", "ok", &[("ELECTRON_RUN_AS_NODE", "1")]);
    let (result, _events) = harness.start(Duration::from_secs(10));
    let server = result.expect("the server starts");
    assert!(harness.wait_for_log("env ", Duration::from_secs(5)));
    assert!(
        harness.log().contains("electron=unset"),
        "{}",
        harness.log()
    );
    server.stop(Duration::from_secs(5));
}

#[test]
fn relays_notify_and_busy_and_ignores_other_stdout_lines() {
    let harness = Harness::new("events", "ok", &[]);
    let (result, events) = harness.start(Duration::from_secs(10));
    let server = result.expect("the server starts");

    assert_eq!(
        next_event(&events),
        ServerEvent::Notify {
            id: "n1".to_owned(),
            title: "Uriel - Approval needed".to_owned(),
            body: "Run npm test?".to_owned(),
            route: "/t/abc".to_owned(),
        }
    );
    assert_eq!(next_event(&events), ServerEvent::Busy(2));
    server.stop(Duration::from_secs(5));
}

#[test]
fn sends_window_focus_and_shutdown_on_stdin_and_stopping_is_not_a_failure() {
    let harness = Harness::new("stdin", "ok", &[]);
    let (result, events) = harness.start(Duration::from_secs(10));
    let server = result.expect("the server starts");

    server.send_window_focus(true);
    server.send_window_focus(false);
    assert!(harness.wait_for_log(
        "stdin {\"type\":\"chorus.window\",\"focused\":false}",
        Duration::from_secs(5)
    ));
    assert!(harness
        .log()
        .contains("stdin {\"type\":\"chorus.window\",\"focused\":true}"));

    server.stop(Duration::from_secs(5));
    assert!(server.has_exited());
    assert!(harness
        .log()
        .contains("stdin {\"type\":\"chorus.shutdown\"}"));
    assert!(harness.log().contains("shutdown"));
    assert!(!check_health(server.port(), Duration::from_millis(500)));

    // Notify and Busy came first; nothing may report the orderly stop as a failure.
    thread::sleep(Duration::from_millis(300));
    while let Ok(event) = events.try_recv() {
        assert!(
            !matches!(event, ServerEvent::Stopped { .. }),
            "an orderly stop was reported as a failure: {event:?}"
        );
    }
}

#[test]
fn a_server_that_exits_before_ready_is_an_error_with_its_stderr() {
    let harness = Harness::new("early", "exit-early", &[]);
    let (result, _events) = harness.start(Duration::from_secs(10));
    match result {
        Err(ServerError::ExitedEarly { code, stderr }) => {
            assert_eq!(code, Some(3));
            assert!(stderr.contains("fake server cannot start"), "{stderr}");
        }
        Err(other) => panic!("wrong error: {other}"),
        Ok(_) => panic!("the server should not have started"),
    }
}

#[cfg(windows)]
#[test]
fn a_server_that_never_says_ready_times_out_and_is_killed_with_its_children() {
    let harness = Harness::new("silent", "no-ready", &[("FAKE_GRANDCHILD", "1")]);
    let (result, _events) = harness.start(Duration::from_millis(1500));
    assert!(matches!(
        result,
        Err(ServerError::NotHealthy { port: None, .. })
    ));
    let child = grandchild_pid(&harness);
    thread::sleep(Duration::from_millis(500));
    assert!(
        !process_is_alive(child),
        "the timed-out server left a child behind"
    );
}

#[test]
fn a_missing_node_is_a_spawn_error() {
    let mut harness = Harness::new("missing", "ok", &[]);
    harness.launch.node = OsString::from("uriel-no-such-node-binary");
    let (result, _events) = harness.start(Duration::from_secs(2));
    assert!(matches!(result, Err(ServerError::Spawn(_))));
}

#[test]
fn reports_a_stop_that_the_shell_did_not_ask_for() {
    let harness = Harness::new("crash", "crash-after-ready", &[]);
    let (result, events) = harness.start(Duration::from_secs(10));
    let _server = result.expect("the server starts");

    loop {
        match next_event(&events) {
            ServerEvent::Stopped { code, stderr } => {
                assert_eq!(code, Some(7));
                assert!(stderr.contains("fake server crashed"), "{stderr}");
                break;
            }
            ServerEvent::Notify { .. } | ServerEvent::Busy(_) => {}
        }
    }
}

#[cfg(windows)]
#[test]
fn stopping_kills_the_agents_the_server_started() {
    let harness = Harness::new("kill-after-stop", "ok", &[("FAKE_GRANDCHILD", "1")]);
    let (result, _events) = harness.start(Duration::from_secs(10));
    let server = result.expect("the server starts");
    let child = grandchild_pid(&harness);
    assert!(process_is_alive(child), "the grandchild should be running");

    server.stop(Duration::from_secs(5));
    thread::sleep(Duration::from_millis(500));
    assert!(!process_is_alive(child), "the grandchild survived stop()");
}

#[cfg(windows)]
#[test]
fn a_server_that_ignores_shutdown_is_killed_after_the_grace_period() {
    let harness = Harness::new(
        "ignore-shutdown",
        "ignore-shutdown",
        &[("FAKE_GRANDCHILD", "1")],
    );
    let (result, _events) = harness.start(Duration::from_secs(10));
    let server = result.expect("the server starts");
    let child = grandchild_pid(&harness);

    let started = Instant::now();
    server.stop(Duration::from_millis(400));
    assert!(
        started.elapsed() >= Duration::from_millis(400),
        "stop() gave up before the grace period"
    );
    assert!(
        harness
            .log()
            .contains("stdin {\"type\":\"chorus.shutdown\"}"),
        "the server was asked first"
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    while !server.has_exited() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(25));
    }
    assert!(
        server.has_exited(),
        "the server that ignored shutdown is still running"
    );
    assert!(!process_is_alive(child), "the grandchild survived the kill");
}

#[cfg(windows)]
#[test]
fn dropping_the_shell_side_kills_the_whole_tree() {
    let harness = Harness::new("kill-on-drop", "ok", &[("FAKE_GRANDCHILD", "1")]);
    let (result, _events) = harness.start(Duration::from_secs(10));
    let server = result.expect("the server starts");
    let child = grandchild_pid(&harness);
    assert!(process_is_alive(child));

    // What happens when the shell exits or crashes: its handle to the job closes.
    drop(server);
    thread::sleep(Duration::from_millis(800));
    assert!(
        !process_is_alive(child),
        "the grandchild survived the job closing"
    );
}

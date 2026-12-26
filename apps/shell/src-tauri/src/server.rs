//! Starts and watches the Chorus server: `node server/index.js` with `APP_SHELL_STDIO=1`.
//!
//! The server tells the shell what is happening as lines of JSON on its stdout and listens for
//! `chorus.shutdown` and `chorus.window` on its stdin (see `protocol.rs`). It runs in a job object
//! (`job.rs`), so it and every agent it starts die with the shell.

use std::ffi::OsString;
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{ChildStderr, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use crate::config::ShellConfig;
use crate::layout::RuntimePaths;
use crate::protocol::{parse_server_line, shutdown_line, window_focus_line, ServerMessage};

#[cfg(windows)]
use crate::job::KillOnCloseJob;

pub const STARTUP_TIMEOUT: Duration = Duration::from_secs(15);
pub const STOP_GRACE: Duration = Duration::from_secs(8);

const LOOPBACK_HOST: &str = "127.0.0.1";
const HEALTH_REQUEST_TIMEOUT: Duration = Duration::from_secs(1);
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(100);
const STDERR_TAIL_CHARS: usize = 16_384;
const STDERR_SETTLE: Duration = Duration::from_millis(300);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// What to run, and the environment to run it in.
#[derive(Debug, Clone)]
pub struct ServerLaunch {
    pub node: OsString,
    pub entry: PathBuf,
    /// Set on top of the shell's own environment, which the server inherits.
    pub env: Vec<(String, String)>,
    /// Removed from the inherited environment.
    pub env_remove: Vec<String>,
}

/// The same environment the Electron shell passed, plus `APP_SHELL_STDIO=1` and Node's compile
/// cache.
pub fn build_launch(config: &ShellConfig, paths: RuntimePaths) -> ServerLaunch {
    let path_text = |path: &std::path::Path| path.to_string_lossy().into_owned();
    ServerLaunch {
        node: paths.node,
        entry: paths.entry,
        env: vec![
            ("APP_PORT".to_owned(), config.port.to_string()),
            ("APP_HOST".to_owned(), LOOPBACK_HOST.to_owned()),
            (
                "APP_SESSION_TOKEN".to_owned(),
                config.session_token().to_owned(),
            ),
            ("APP_WEB_DIR".to_owned(), path_text(&paths.web_dir)),
            ("APP_DATA_DIR".to_owned(), path_text(&config.data_dir)),
            ("APP_LOG_LEVEL".to_owned(), config.log_level.clone()),
            ("APP_SHELL_STDIO".to_owned(), "1".to_owned()),
            // Node keeps the server's compiled code here, so later starts need less CPU time.
            (
                "NODE_COMPILE_CACHE".to_owned(),
                path_text(&config.data_dir.join("node-compile-cache")),
            ),
        ],
        env_remove: vec!["ELECTRON_RUN_AS_NODE".to_owned()],
    }
}

/// What the server tells the shell after it has started.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerEvent {
    Notify {
        id: String,
        title: String,
        body: String,
        route: String,
    },
    Busy(u32),
    /// The server stopped by itself. `stderr` is the end of what it wrote to its error stream.
    Stopped {
        code: Option<i32>,
        stderr: String,
    },
}

#[derive(Debug)]
pub enum ServerError {
    Spawn(String),
    Job(String),
    ExitedEarly {
        code: Option<i32>,
        stderr: String,
    },
    NotHealthy {
        port: Option<u16>,
        timeout: Duration,
        stderr: String,
    },
}

impl fmt::Display for ServerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Spawn(why) => write!(f, "Failed to start the Uriel server: {why}"),
            Self::Job(why) => write!(
                f,
                "Could not put the Uriel server in a job object, so it could not be stopped with the app: {why}"
            ),
            Self::ExitedEarly { code, stderr } => {
                let reason = code.map_or("no exit code".to_owned(), |code| format!("code {code}"));
                write!(
                    f,
                    "The Uriel server exited before becoming healthy ({reason}){}",
                    detail(stderr)
                )
            }
            Self::NotHealthy {
                port,
                timeout,
                stderr,
            } => {
                let at = port.map_or("an unknown port".to_owned(), |port| format!("port {port}"));
                write!(
                    f,
                    "The Uriel server did not become healthy on {at} within {}ms{}",
                    timeout.as_millis(),
                    detail(stderr)
                )
            }
        }
    }
}

impl std::error::Error for ServerError {}

fn detail(stderr: &str) -> String {
    let trimmed = stderr.trim();
    if trimmed.is_empty() {
        String::new()
    } else {
        format!("\n{trimmed}")
    }
}

#[derive(Default)]
struct Shared {
    /// Set once the server was ready and healthy; a later exit is then a failure to report.
    started: AtomicBool,
    /// Set when the shell asked the server to stop; an exit is then expected.
    stopping: AtomicBool,
    exited: AtomicBool,
    stderr_tail: Mutex<String>,
}

impl Shared {
    fn tail(&self) -> String {
        self.stderr_tail
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn append_stderr(&self, text: &str) {
        let mut tail = self
            .stderr_tail
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        tail.push_str(text);
        if tail.len() > STDERR_TAIL_CHARS {
            let mut cut = tail.len() - STDERR_TAIL_CHARS;
            while !tail.is_char_boundary(cut) {
                cut += 1;
            }
            tail.drain(..cut);
        }
    }
}

/// A started, healthy server.
pub struct RunningServer {
    port: u16,
    shared: Arc<Shared>,
    to_server: Mutex<Option<mpsc::Sender<String>>>,
    #[cfg(windows)]
    job: KillOnCloseJob,
}

impl RunningServer {
    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn has_exited(&self) -> bool {
        self.shared.exited.load(Ordering::SeqCst)
    }

    /// Tells the server whether the window has focus. Ignored if the server is gone.
    pub fn send_window_focus(&self, focused: bool) {
        self.send_line(window_focus_line(focused));
    }

    /// Asks the server to shut down in an orderly way, waits up to `grace`, then kills whatever is
    /// left in the job (the server's agents included).
    pub fn stop(&self, grace: Duration) {
        self.shared.stopping.store(true, Ordering::SeqCst);
        self.send_line(shutdown_line());
        // Dropping the sender ends the writer thread, which closes the server's stdin.
        self.to_server
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();

        let deadline = Instant::now() + grace;
        while !self.has_exited() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(25));
        }
        #[cfg(windows)]
        self.job.terminate();
    }

    fn send_line(&self, line: String) {
        let sender = self
            .to_server
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(sender) = sender.as_ref() {
            let _ = sender.send(line);
        }
    }
}

/// Starts the server and returns once it printed `chorus.ready` and answered `/api/health`.
/// `on_event` is called from a reader thread for everything the server says afterwards.
pub fn start(
    launch: &ServerLaunch,
    timeout: Duration,
    on_event: impl Fn(ServerEvent) + Send + Sync + 'static,
) -> Result<RunningServer, ServerError> {
    let mut command = Command::new(&launch.node);
    command
        .arg(&launch.entry)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (key, value) in &launch.env {
        command.env(key, value);
    }
    for key in &launch.env_remove {
        command.env_remove(key);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|error| ServerError::Spawn(error.to_string()))?;

    #[cfg(windows)]
    let job = {
        use std::os::windows::io::AsRawHandle;
        let attach = KillOnCloseJob::new().and_then(|job| {
            job.assign(child.as_raw_handle())?;
            Ok(job)
        });
        match attach {
            Ok(job) => job,
            Err(error) => {
                let _ = child.kill();
                return Err(ServerError::Job(error.to_string()));
            }
        }
    };

    let shared = Arc::new(Shared::default());
    let on_event: Arc<dyn Fn(ServerEvent) + Send + Sync> = Arc::new(on_event);
    // Ok(port) once the server said it listens; Err(code) if it exited first.
    let (ready_tx, ready_rx) = mpsc::channel::<Result<u16, Option<i32>>>();

    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let (to_server, from_shell) = mpsc::channel::<String>();
    if let Some(mut stdin) = stdin {
        thread::spawn(move || {
            for line in from_shell {
                if stdin.write_all(line.as_bytes()).is_err() || stdin.flush().is_err() {
                    break;
                }
            }
        });
    }

    if let Some(stdout) = stdout {
        let ready_tx = ready_tx.clone();
        let on_event = Arc::clone(&on_event);
        thread::spawn(move || read_stdout(stdout, &ready_tx, on_event.as_ref()));
    }
    let stderr_reader = stderr.map(|stderr| {
        let shared = Arc::clone(&shared);
        thread::spawn(move || read_stderr(stderr, &shared))
    });

    {
        let shared = Arc::clone(&shared);
        let on_event = Arc::clone(&on_event);
        thread::spawn(move || {
            let code = child.wait().ok().and_then(|status| status.code());
            // Let the stderr reader finish so the error shows what the server last said, without
            // waiting forever on an agent that kept the pipe open.
            if let Some(reader) = stderr_reader {
                let settle_until = Instant::now() + STDERR_SETTLE;
                while !reader.is_finished() && Instant::now() < settle_until {
                    thread::sleep(Duration::from_millis(10));
                }
            }
            shared.exited.store(true, Ordering::SeqCst);
            let _ = ready_tx.send(Err(code));
            if shared.started.load(Ordering::SeqCst) && !shared.stopping.load(Ordering::SeqCst) {
                on_event(ServerEvent::Stopped {
                    code,
                    stderr: shared.tail().trim().to_owned(),
                });
            }
        });
    }

    let mut running = RunningServer {
        port: 0,
        shared: Arc::clone(&shared),
        to_server: Mutex::new(Some(to_server)),
        #[cfg(windows)]
        job,
    };

    let deadline = Instant::now() + timeout;
    let port = match ready_rx.recv_timeout(timeout) {
        Ok(Ok(port)) => port,
        Ok(Err(code)) => return Err(early_exit(&shared, code)),
        Err(_) => {
            running.stop(Duration::ZERO);
            return Err(ServerError::NotHealthy {
                port: None,
                timeout,
                stderr: shared.tail(),
            });
        }
    };
    running.port = port;

    while !check_health(port, HEALTH_REQUEST_TIMEOUT) {
        if shared.exited.load(Ordering::SeqCst) {
            return Err(early_exit(&shared, None));
        }
        if Instant::now() >= deadline {
            running.stop(Duration::ZERO);
            return Err(ServerError::NotHealthy {
                port: Some(port),
                timeout,
                stderr: shared.tail(),
            });
        }
        thread::sleep(HEALTH_POLL_INTERVAL);
    }

    shared.started.store(true, Ordering::SeqCst);
    // It may have died between the health answer and now; the exit watcher saw `started` unset.
    if shared.exited.load(Ordering::SeqCst) {
        return Err(early_exit(&shared, None));
    }
    Ok(running)
}

fn early_exit(shared: &Shared, code: Option<i32>) -> ServerError {
    ServerError::ExitedEarly {
        code,
        stderr: shared.tail(),
    }
}

fn read_stdout(
    stdout: ChildStdout,
    ready_tx: &mpsc::Sender<Result<u16, Option<i32>>>,
    on_event: &(dyn Fn(ServerEvent) + Send + Sync),
) {
    let mut reader = BufReader::new(stdout);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let line = String::from_utf8_lossy(&buffer);
        match parse_server_line(&line) {
            Some(ServerMessage::Ready { port }) => {
                let _ = ready_tx.send(Ok(port));
            }
            Some(ServerMessage::Notify {
                id,
                title,
                body,
                route,
            }) => on_event(ServerEvent::Notify {
                id,
                title,
                body,
                route,
            }),
            Some(ServerMessage::Busy { working }) => on_event(ServerEvent::Busy(working)),
            None => {}
        }
    }
}

fn read_stderr(stderr: ChildStderr, shared: &Shared) {
    let mut reader = BufReader::new(stderr);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(_) => shared.append_stderr(&String::from_utf8_lossy(&buffer)),
        }
    }
}

/// True when `GET /api/health` answers 200 with `"ok":true`. No auth is needed for it.
pub fn check_health(port: u16, timeout: Duration) -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, timeout) else {
        return false;
    };
    if stream.set_read_timeout(Some(timeout)).is_err()
        || stream.set_write_timeout(Some(timeout)).is_err()
    {
        return false;
    }
    let request = format!(
        "GET /api/health HTTP/1.1\r\nHost: {LOOPBACK_HOST}:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut response = Vec::new();
    if stream.take(65_536).read_to_end(&mut response).is_err() && response.is_empty() {
        return false;
    }
    health_response_is_ok(&String::from_utf8_lossy(&response))
}

fn health_response_is_ok(response: &str) -> bool {
    let Some((head, body)) = response.split_once("\r\n\r\n") else {
        return false;
    };
    let status_ok = head
        .lines()
        .next()
        .is_some_and(|line| line.split_whitespace().nth(1) == Some("200"));
    let compact: String = body.chars().filter(|c| !c.is_whitespace()).collect();
    status_ok && compact.contains("\"ok\":true")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config;
    use std::net::TcpListener;

    fn config() -> ShellConfig {
        config::load(|key| match key {
            "APP_DATA_DIR" => Some("D:\\chorus-data".to_owned()),
            "APP_PORT" => Some("3001".to_owned()),
            "APP_LOG_LEVEL" => Some("debug".to_owned()),
            _ => None,
        })
        .unwrap()
    }

    fn value<'a>(launch: &'a ServerLaunch, key: &str) -> Option<&'a str> {
        launch
            .env
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    }

    #[test]
    fn the_launch_passes_what_the_electron_shell_passed_plus_stdio() {
        let config = config();
        let launch = build_launch(
            &config,
            RuntimePaths {
                node: OsString::from("node"),
                entry: PathBuf::from("server/dist/index.js"),
                web_dir: PathBuf::from("web/dist"),
            },
        );
        assert_eq!(launch.node, OsString::from("node"));
        assert_eq!(launch.entry, PathBuf::from("server/dist/index.js"));
        assert_eq!(value(&launch, "APP_PORT"), Some("3001"));
        assert_eq!(value(&launch, "APP_HOST"), Some("127.0.0.1"));
        assert_eq!(
            value(&launch, "APP_SESSION_TOKEN"),
            Some(config.session_token())
        );
        assert_eq!(value(&launch, "APP_WEB_DIR"), Some("web/dist"));
        assert_eq!(value(&launch, "APP_DATA_DIR"), Some("D:\\chorus-data"));
        assert_eq!(value(&launch, "APP_LOG_LEVEL"), Some("debug"));
        assert_eq!(value(&launch, "APP_SHELL_STDIO"), Some("1"));
        assert_eq!(
            value(&launch, "NODE_COMPILE_CACHE").map(PathBuf::from),
            Some(PathBuf::from("D:\\chorus-data").join("node-compile-cache"))
        );
        assert_eq!(launch.env_remove, vec!["ELECTRON_RUN_AS_NODE".to_owned()]);
    }

    #[test]
    fn the_launch_runs_the_node_it_is_given() {
        let bundled = PathBuf::from(r"C:\Uriel\node\node.exe");
        let launch = build_launch(
            &config(),
            RuntimePaths {
                node: bundled.clone().into_os_string(),
                entry: PathBuf::from(r"C:\Uriel\server\index.js"),
                web_dir: PathBuf::from(r"C:\Uriel\web"),
            },
        );
        assert_eq!(launch.node, bundled.into_os_string());
        assert_eq!(launch.entry, PathBuf::from(r"C:\Uriel\server\index.js"));
        assert_eq!(value(&launch, "APP_WEB_DIR"), Some(r"C:\Uriel\web"));
    }

    #[test]
    fn health_needs_a_200_with_ok_true() {
        let ok =
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n{\"ok\":true,\"protocol\":1}";
        assert!(health_response_is_ok(ok));
        let spaced = "HTTP/1.1 200 OK\r\n\r\n{ \"ok\": true }";
        assert!(health_response_is_ok(spaced));
        let chunked = "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n18\r\n{\"ok\":true,\"protocol\":1}\r\n0\r\n\r\n";
        assert!(health_response_is_ok(chunked));
        assert!(!health_response_is_ok(
            "HTTP/1.1 500 Internal Server Error\r\n\r\n{\"ok\":true}"
        ));
        assert!(!health_response_is_ok(
            "HTTP/1.1 200 OK\r\n\r\n{\"ok\":false}"
        ));
        assert!(!health_response_is_ok("HTTP/1.1 200 OK\r\n\r\n"));
        assert!(!health_response_is_ok("garbage"));
    }

    fn serve_once(response: &'static str) -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0u8; 1024];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(response.as_bytes());
            }
        });
        port
    }

    #[test]
    fn check_health_reads_a_real_http_answer() {
        let port = serve_once(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{\"ok\":true,\"protocol\":1}",
        );
        assert!(check_health(port, Duration::from_secs(2)));
    }

    #[test]
    fn check_health_is_false_when_nothing_listens() {
        let port = {
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            listener.local_addr().unwrap().port()
        };
        assert!(!check_health(port, Duration::from_millis(500)));
    }

    #[test]
    fn the_stderr_tail_keeps_only_the_end() {
        let shared = Shared::default();
        let line = "x".repeat(1000);
        for _ in 0..40 {
            shared.append_stderr(&format!("{line}\n"));
        }
        shared.append_stderr("the end\n");
        let tail = shared.tail();
        assert!(tail.len() <= STDERR_TAIL_CHARS);
        assert!(tail.ends_with("the end\n"));
    }

    #[test]
    fn errors_read_like_the_electron_shell_messages() {
        let early = ServerError::ExitedEarly {
            code: Some(1),
            stderr: "boom\n".to_owned(),
        };
        assert_eq!(
            early.to_string(),
            "The Uriel server exited before becoming healthy (code 1)\nboom"
        );
        let slow = ServerError::NotHealthy {
            port: Some(40000),
            timeout: Duration::from_secs(15),
            stderr: String::new(),
        };
        assert_eq!(
            slow.to_string(),
            "The Uriel server did not become healthy on port 40000 within 15000ms"
        );
    }
}

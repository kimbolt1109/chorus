//! The shell's settings. This is the only module that reads the environment: it is read once at
//! start (through an injected lookup, so tests need no real environment) and handed down.

use std::fmt;
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;

const SESSION_TOKEN_BYTES: usize = 32;
const LOG_LEVELS: [&str; 4] = ["debug", "info", "warn", "error"];

/// What quitting does: leave directly (the default) or ask first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuitMode {
    Direct,
    Confirm,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigError {
    BadPort(String),
    BadLogLevel(String),
    BadQuitMode(String),
    NoSecureRandom(String),
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BadPort(raw) => {
                write!(
                    f,
                    "APP_PORT must be an integer between 0 and 65535, got \"{raw}\""
                )
            }
            Self::BadLogLevel(raw) => write!(
                f,
                "APP_LOG_LEVEL must be one of {}, got \"{raw}\"",
                LOG_LEVELS.join(", ")
            ),
            Self::BadQuitMode(raw) => {
                write!(
                    f,
                    "APP_QUIT_MODE must be one of direct, confirm, got \"{raw}\""
                )
            }
            Self::NoSecureRandom(why) => {
                write!(f, "could not make a session token: {why}")
            }
        }
    }
}

impl std::error::Error for ConfigError {}

/// Everything the shell needs from the environment. The session token never shows in `Debug`.
#[derive(Clone)]
pub struct ShellConfig {
    /// The folder v0.1.x used; passed to the server explicitly as `APP_DATA_DIR`.
    pub data_dir: PathBuf,
    /// `APP_SERVER_ENTRY`, when set.
    pub server_entry: Option<PathBuf>,
    /// `APP_WEB_DIR`, when set.
    pub web_dir: Option<PathBuf>,
    pub log_level: String,
    /// 0 lets the server pick a free port on each launch.
    pub port: u16,
    pub quit_mode: QuitMode,
    session_token: String,
}

impl fmt::Debug for ShellConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ShellConfig")
            .field("data_dir", &self.data_dir)
            .field("server_entry", &self.server_entry)
            .field("web_dir", &self.web_dir)
            .field("log_level", &self.log_level)
            .field("port", &self.port)
            .field("quit_mode", &self.quit_mode)
            .field("session_token", &"<redacted>")
            .finish()
    }
}

impl ShellConfig {
    /// The fresh 256-bit token minted for this launch. Hand it to the server and the page only.
    pub fn session_token(&self) -> &str {
        &self.session_token
    }
}

/// Reads the real process environment.
pub fn load_from_process_env() -> Result<ShellConfig, ConfigError> {
    load(|key| std::env::var(key).ok())
}

pub fn load(get: impl Fn(&str) -> Option<String>) -> Result<ShellConfig, ConfigError> {
    let non_empty = |key: &str| {
        get(key)
            .map(|raw| raw.trim().to_owned())
            .filter(|trimmed| !trimmed.is_empty())
    };

    let data_dir = match non_empty("APP_DATA_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => default_data_dir(&non_empty),
    };

    Ok(ShellConfig {
        data_dir,
        server_entry: non_empty("APP_SERVER_ENTRY").map(PathBuf::from),
        web_dir: non_empty("APP_WEB_DIR").map(PathBuf::from),
        log_level: parse_log_level(non_empty("APP_LOG_LEVEL"))?,
        port: parse_port(non_empty("APP_PORT"))?,
        quit_mode: parse_quit_mode(non_empty("APP_QUIT_MODE"))?,
        session_token: new_session_token()?,
    })
}

/// `%APPDATA%\chorus`, or `<home>\chorus` when there is no AppData: the same folder v0.1.x used.
fn default_data_dir(non_empty: &impl Fn(&str) -> Option<String>) -> PathBuf {
    let base = non_empty("APPDATA")
        .or_else(|| non_empty("USERPROFILE"))
        .or_else(|| non_empty("HOME"))
        .map(PathBuf::from)
        .unwrap_or_default();
    base.join("chorus")
}

fn parse_port(raw: Option<String>) -> Result<u16, ConfigError> {
    match raw {
        None => Ok(0),
        Some(text) => {
            let digits_only = !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
            if !digits_only {
                return Err(ConfigError::BadPort(text));
            }
            text.parse::<u16>().map_err(|_| ConfigError::BadPort(text))
        }
    }
}

fn parse_log_level(raw: Option<String>) -> Result<String, ConfigError> {
    match raw {
        None => Ok("info".to_owned()),
        Some(text) => {
            let level = text.to_lowercase();
            if LOG_LEVELS.contains(&level.as_str()) {
                Ok(level)
            } else {
                Err(ConfigError::BadLogLevel(text))
            }
        }
    }
}

fn parse_quit_mode(raw: Option<String>) -> Result<QuitMode, ConfigError> {
    match raw {
        None => Ok(QuitMode::Direct),
        Some(text) => match text.to_lowercase().as_str() {
            "direct" => Ok(QuitMode::Direct),
            "confirm" => Ok(QuitMode::Confirm),
            _ => Err(ConfigError::BadQuitMode(text)),
        },
    }
}

fn new_session_token() -> Result<String, ConfigError> {
    let mut bytes = [0u8; SESSION_TOKEN_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| ConfigError::NoSecureRandom(error.to_string()))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// Windows can hand out a path as `\\?\C:\app\x` (verbatim form), and Node cannot start a script
/// from one (`EISDIR: lstat 'C:'`). Drops the prefix when a plain drive path follows it.
pub fn without_verbatim_prefix(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        let bytes = rest.as_bytes();
        let is_drive_path = bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && bytes[2] == b'\\';
        if is_drive_path {
            return PathBuf::from(rest);
        }
    }
    path
}

/// The first candidate that exists. When none does, the first one, so the error names a real path.
pub fn pick_existing(
    explicit: Option<&Path>,
    candidates: &[PathBuf],
    exists: impl Fn(&Path) -> bool,
) -> PathBuf {
    if let Some(path) = explicit {
        return path.to_path_buf();
    }
    candidates
        .iter()
        .find(|candidate| exists(candidate))
        .or_else(|| candidates.first())
        .cloned()
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect();
        move |key| map.get(key).cloned()
    }

    #[test]
    fn defaults_match_what_the_electron_shell_used() {
        let config = load(env(&[("APPDATA", "C:\\Users\\me\\AppData\\Roaming")])).unwrap();
        assert_eq!(
            config.data_dir,
            PathBuf::from("C:\\Users\\me\\AppData\\Roaming").join("chorus")
        );
        assert_eq!(config.port, 0);
        assert_eq!(config.log_level, "info");
        assert_eq!(config.quit_mode, QuitMode::Direct);
        assert_eq!(config.server_entry, None);
        assert_eq!(config.web_dir, None);
    }

    #[test]
    fn data_dir_falls_back_to_the_home_folder_without_appdata() {
        let config = load(env(&[("USERPROFILE", "C:\\Users\\me")])).unwrap();
        assert_eq!(
            config.data_dir,
            PathBuf::from("C:\\Users\\me").join("chorus")
        );
    }

    #[test]
    fn an_explicit_data_dir_wins() {
        let config = load(env(&[("APP_DATA_DIR", " D:\\data "), ("APPDATA", "C:\\x")])).unwrap();
        assert_eq!(config.data_dir, PathBuf::from("D:\\data"));
    }

    #[test]
    fn reads_port_log_level_and_quit_mode() {
        let config = load(env(&[
            ("APP_PORT", "3001"),
            ("APP_LOG_LEVEL", "WARN"),
            ("APP_QUIT_MODE", "Confirm"),
        ]))
        .unwrap();
        assert_eq!(config.port, 3001);
        assert_eq!(config.log_level, "warn");
        assert_eq!(config.quit_mode, QuitMode::Confirm);
    }

    #[test]
    fn a_bad_port_is_refused() {
        for bad in ["abc", "70000", "-1", "30 01", "1.5"] {
            let error = load(env(&[("APP_PORT", bad)])).unwrap_err();
            assert_eq!(error, ConfigError::BadPort(bad.to_owned()), "port {bad}");
        }
    }

    #[test]
    fn a_bad_log_level_or_quit_mode_is_refused() {
        assert_eq!(
            load(env(&[("APP_LOG_LEVEL", "loud")])).unwrap_err(),
            ConfigError::BadLogLevel("loud".to_owned())
        );
        assert_eq!(
            load(env(&[("APP_QUIT_MODE", "ask")])).unwrap_err(),
            ConfigError::BadQuitMode("ask".to_owned())
        );
    }

    #[test]
    fn blank_values_count_as_unset() {
        let config = load(env(&[
            ("APP_PORT", "  "),
            ("APP_QUIT_MODE", ""),
            ("APPDATA", "C:\\a"),
        ]))
        .unwrap();
        assert_eq!(config.port, 0);
        assert_eq!(config.quit_mode, QuitMode::Direct);
    }

    #[test]
    fn each_launch_gets_a_fresh_256_bit_url_safe_token() {
        let first = load(env(&[])).unwrap();
        let second = load(env(&[])).unwrap();
        assert_ne!(first.session_token(), second.session_token());
        assert_eq!(first.session_token().len(), 43);
        assert!(first
            .session_token()
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'));
    }

    #[test]
    fn the_token_never_shows_in_debug_output() {
        let config = load(env(&[])).unwrap();
        let shown = format!("{config:?}");
        assert!(!shown.contains(config.session_token()));
        assert!(shown.contains("<redacted>"));
    }

    #[test]
    fn a_verbatim_drive_path_loses_its_prefix_and_nothing_else_changes() {
        assert_eq!(
            without_verbatim_prefix(PathBuf::from(r"\\?\C:\Users\me\AppData\Local\Uriel")),
            PathBuf::from(r"C:\Users\me\AppData\Local\Uriel")
        );
        for untouched in [
            r"C:\Users\me\Uriel",
            r"\\?\UNC\server\share\Uriel",
            r"\\server\share\Uriel",
            r"\\?\Volume{1234}\Uriel",
            r"relative\path",
            "",
        ] {
            assert_eq!(
                without_verbatim_prefix(PathBuf::from(untouched)),
                PathBuf::from(untouched),
                "{untouched}"
            );
        }
    }

    #[test]
    fn pick_existing_prefers_an_explicit_path_then_the_first_that_exists() {
        let candidates = vec![PathBuf::from("a"), PathBuf::from("b"), PathBuf::from("c")];
        let only_b = |path: &Path| path == Path::new("b");
        assert_eq!(
            pick_existing(Some(Path::new("x")), &candidates, only_b),
            PathBuf::from("x")
        );
        assert_eq!(pick_existing(None, &candidates, only_b), PathBuf::from("b"));
        assert_eq!(
            pick_existing(None, &candidates, |_| false),
            PathBuf::from("a")
        );
        assert_eq!(pick_existing(None, &[], |_| true), PathBuf::new());
    }
}

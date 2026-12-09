//! Where the pieces the shell starts live: the Node runtime, the server bundle and the web UI.
//!
//! Installed, all three sit in the app's resource folder, staged by `scripts/package-shell.mjs`:
//! `node/node.exe`, `server/index.js` and `web/`. From a checkout the server and the web UI come
//! from the build output of `apps/server` and `apps/web`, and Node comes from PATH.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::config::pick_existing;

/// What the shell hands to `server::build_launch`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimePaths {
    /// The bundled `node.exe` when the install has one, else `node`, found through PATH.
    pub node: OsString,
    pub entry: PathBuf,
    pub web_dir: PathBuf,
}

/// `apps/` when running from a checkout: this crate is `apps/shell/src-tauri`.
pub fn checkout_apps_dir() -> Option<PathBuf> {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .map(Path::to_path_buf)
}

fn bundled_node(resource_dir: &Path) -> PathBuf {
    resource_dir.join("node").join("node.exe")
}

/// Where the server entry may be: next to the installed app, or in this checkout's build output.
fn server_candidates(resource_dir: Option<&Path>, checkout_apps: Option<&Path>) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if let Some(dir) = resource_dir {
        found.push(dir.join("server").join("index.js"));
    }
    if let Some(apps) = checkout_apps {
        found.push(apps.join("server").join("dist").join("index.js"));
    }
    found
}

fn web_candidates(resource_dir: Option<&Path>, checkout_apps: Option<&Path>) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if let Some(dir) = resource_dir {
        found.push(dir.join("web"));
    }
    if let Some(apps) = checkout_apps {
        found.push(apps.join("web").join("dist"));
    }
    found
}

/// Picks Node, the server entry and the web folder.
///
/// An explicit `APP_SERVER_ENTRY` or `APP_WEB_DIR` always wins for its own piece. The bundled Node
/// is used whenever the install has one, even for an explicit entry, so a PC without Node on PATH
/// still starts. `exists` is injected so tests need no files.
pub fn resolve(
    server_entry: Option<&Path>,
    web_dir: Option<&Path>,
    resource_dir: Option<&Path>,
    checkout_apps: Option<&Path>,
    exists: impl Fn(&Path) -> bool,
) -> RuntimePaths {
    let node = resource_dir
        .map(bundled_node)
        .filter(|path| exists(path))
        .map_or_else(|| OsString::from("node"), PathBuf::into_os_string);
    RuntimePaths {
        node,
        entry: pick_existing(
            server_entry,
            &server_candidates(resource_dir, checkout_apps),
            &exists,
        ),
        web_dir: pick_existing(
            web_dir,
            &web_candidates(resource_dir, checkout_apps),
            &exists,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    const INSTALL: &str = r"C:\Users\me\AppData\Local\Uriel";
    const APPS: &str = r"C:\code\chorus\apps";

    fn present(paths: &[PathBuf]) -> impl Fn(&Path) -> bool {
        let set: HashSet<PathBuf> = paths.iter().cloned().collect();
        move |path| set.contains(path)
    }

    fn installed_files() -> Vec<PathBuf> {
        let install = Path::new(INSTALL);
        vec![
            install.join("node").join("node.exe"),
            install.join("server").join("index.js"),
            install.join("web"),
        ]
    }

    #[test]
    fn an_install_runs_its_own_node_and_server_with_its_own_web_folder() {
        let paths = resolve(
            None,
            None,
            Some(Path::new(INSTALL)),
            Some(Path::new(APPS)),
            present(&installed_files()),
        );
        assert_eq!(
            paths.node,
            Path::new(INSTALL)
                .join("node")
                .join("node.exe")
                .into_os_string()
        );
        assert_eq!(
            paths.entry,
            Path::new(INSTALL).join("server").join("index.js")
        );
        assert_eq!(paths.web_dir, Path::new(INSTALL).join("web"));
    }

    #[test]
    fn a_checkout_uses_node_from_path_and_its_own_build_output() {
        let checkout = vec![
            Path::new(APPS).join("server").join("dist").join("index.js"),
            Path::new(APPS).join("web").join("dist"),
        ];
        let paths = resolve(
            None,
            None,
            Some(Path::new(
                r"C:\code\chorus\apps\shell\src-tauri\target\debug",
            )),
            Some(Path::new(APPS)),
            present(&checkout),
        );
        assert_eq!(paths.node, OsString::from("node"));
        assert_eq!(paths.entry, checkout[0]);
        assert_eq!(paths.web_dir, checkout[1]);
    }

    #[test]
    fn an_install_is_preferred_over_a_checkout_that_also_exists() {
        let mut files = installed_files();
        files.push(Path::new(APPS).join("server").join("dist").join("index.js"));
        files.push(Path::new(APPS).join("web").join("dist"));
        let paths = resolve(
            None,
            None,
            Some(Path::new(INSTALL)),
            Some(Path::new(APPS)),
            present(&files),
        );
        assert_eq!(
            paths.entry,
            Path::new(INSTALL).join("server").join("index.js")
        );
        assert_eq!(paths.web_dir, Path::new(INSTALL).join("web"));
    }

    #[test]
    fn explicit_settings_win_but_the_bundled_node_still_runs_them() {
        let paths = resolve(
            Some(Path::new(r"D:\fake\server.mjs")),
            Some(Path::new(r"D:\fake\web")),
            Some(Path::new(INSTALL)),
            Some(Path::new(APPS)),
            present(&installed_files()),
        );
        assert_eq!(paths.entry, PathBuf::from(r"D:\fake\server.mjs"));
        assert_eq!(paths.web_dir, PathBuf::from(r"D:\fake\web"));
        assert_eq!(
            paths.node,
            Path::new(INSTALL)
                .join("node")
                .join("node.exe")
                .into_os_string()
        );
    }

    #[test]
    fn explicit_settings_without_a_bundled_node_use_node_from_path() {
        let paths = resolve(
            Some(Path::new(r"D:\fake\server.mjs")),
            None,
            Some(Path::new(INSTALL)),
            Some(Path::new(APPS)),
            |_| false,
        );
        assert_eq!(paths.node, OsString::from("node"));
        assert_eq!(paths.entry, PathBuf::from(r"D:\fake\server.mjs"));
    }

    #[test]
    fn a_server_that_exists_nowhere_is_named_by_its_install_path() {
        let paths = resolve(
            None,
            None,
            Some(Path::new(INSTALL)),
            Some(Path::new(APPS)),
            |_| false,
        );
        assert_eq!(paths.node, OsString::from("node"));
        assert_eq!(
            paths.entry,
            Path::new(INSTALL).join("server").join("index.js")
        );
        assert_eq!(paths.web_dir, Path::new(INSTALL).join("web"));
    }

    #[test]
    fn with_no_folders_at_all_nothing_is_invented() {
        let paths = resolve(None, None, None, None, |_| true);
        assert_eq!(paths.node, OsString::from("node"));
        assert_eq!(paths.entry, PathBuf::new());
        assert_eq!(paths.web_dir, PathBuf::new());
    }

    #[test]
    fn the_checkout_folder_is_the_apps_folder_of_this_repository() {
        let apps = checkout_apps_dir().expect("the manifest folder has ancestors");
        assert!(apps.ends_with("apps"));
        assert!(apps
            .join("shell")
            .join("src-tauri")
            .join("Cargo.toml")
            .exists());
    }
}

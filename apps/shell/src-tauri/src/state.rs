//! What the running shell shares between its threads: the settings, the server, how many agents
//! are working, and whether the shell is already quitting.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use crate::config::ShellConfig;
use crate::server::RunningServer;

pub struct AppState {
    pub config: ShellConfig,
    server: Mutex<Option<Arc<RunningServer>>>,
    working: AtomicU32,
    quitting: AtomicBool,
    tray_present: AtomicBool,
}

impl AppState {
    pub fn new(config: ShellConfig) -> Self {
        Self {
            config,
            server: Mutex::new(None),
            working: AtomicU32::new(0),
            quitting: AtomicBool::new(false),
            tray_present: AtomicBool::new(false),
        }
    }

    pub fn set_server(&self, server: Arc<RunningServer>) {
        *self.server.lock().unwrap_or_else(PoisonError::into_inner) = Some(server);
    }

    pub fn server(&self) -> Option<Arc<RunningServer>> {
        self.server
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn port(&self) -> Option<u16> {
        self.server().map(|server| server.port())
    }

    pub fn set_working(&self, working: u32) {
        self.working.store(working, Ordering::SeqCst);
    }

    pub fn working(&self) -> u32 {
        self.working.load(Ordering::SeqCst)
    }

    /// Marks the shell as quitting. False if it already was, so only one quit runs at a time.
    pub fn begin_quit(&self) -> bool {
        !self.quitting.swap(true, Ordering::SeqCst)
    }

    /// The owner said "Cancel" in the quit prompt.
    pub fn cancel_quit(&self) {
        self.quitting.store(false, Ordering::SeqCst);
    }

    pub fn is_quitting(&self) -> bool {
        self.quitting.load(Ordering::SeqCst)
    }

    pub fn set_tray_present(&self, present: bool) {
        self.tray_present.store(present, Ordering::SeqCst);
    }

    /// With a tray icon, closing the window hides it instead of quitting.
    pub fn has_tray(&self) -> bool {
        self.tray_present.load(Ordering::SeqCst)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config;

    fn state() -> AppState {
        AppState::new(config::load(|_| None).unwrap())
    }

    #[test]
    fn only_one_quit_runs_at_a_time_and_cancel_allows_another() {
        let state = state();
        assert!(!state.is_quitting());
        assert!(state.begin_quit());
        assert!(state.is_quitting());
        assert!(!state.begin_quit());
        state.cancel_quit();
        assert!(state.begin_quit());
    }

    #[test]
    fn remembers_how_many_agents_are_working() {
        let state = state();
        assert_eq!(state.working(), 0);
        state.set_working(3);
        assert_eq!(state.working(), 3);
    }

    #[test]
    fn there_is_no_port_before_the_server_runs() {
        assert_eq!(state().port(), None);
        assert!(state().server().is_none());
    }

    #[test]
    fn the_tray_flag_starts_off() {
        let state = state();
        assert!(!state.has_tray());
        state.set_tray_present(true);
        assert!(state.has_tray());
    }
}

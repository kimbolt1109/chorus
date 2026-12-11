//! Uriel's desktop shell: one WebView2 window around the local Chorus server.

pub mod app;
pub mod config;
#[cfg(windows)]
pub mod job;
pub mod layout;
pub mod navigation;
pub mod notify;
pub mod protocol;
pub mod server;
pub mod state;
pub mod tray;
pub mod webview_memory;
pub mod window;

pub use app::run;

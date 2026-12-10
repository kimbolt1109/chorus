//! The WebView2 memory usage target: Low while the window is hidden in the tray, so WebView2
//! may page memory out; Normal again when the window shows.

use tauri::{Runtime, WebviewWindow};

#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL,
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
};
#[cfg(windows)]
use windows_core::Interface;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MemoryLevel {
    Low,
    Normal,
}

/// Asks the window's WebView2 for the given memory usage target. Every failure is logged and
/// dropped: the release profile aborts on panic, so nothing here may unwrap. On other systems
/// there is no WebView2 memory target to set.
pub fn set_memory_level<R: Runtime>(window: &WebviewWindow<R>, level: MemoryLevel) {
    #[cfg(windows)]
    {
        let target = target_level(level);
        let result = window.with_webview(move |webview| {
            let outcome = (|| -> windows_core::Result<()> {
                unsafe {
                    let core = webview.controller().CoreWebView2()?;
                    let webview_19 = core.cast::<ICoreWebView2_19>()?;
                    webview_19.SetMemoryUsageTargetLevel(target)
                }
            })();
            if let Err(error) = outcome {
                log::warn!("could not set the WebView2 memory usage target: {error}");
            }
        });
        if let Err(error) = result {
            log::warn!("could not set the WebView2 memory usage target: {error}");
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        let _ = level;
    }
}

#[cfg(windows)]
fn target_level(level: MemoryLevel) -> COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL {
    match level {
        MemoryLevel::Low => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        MemoryLevel::Normal => COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn target_levels_match_the_webview2_constants() {
        assert_eq!(
            target_level(MemoryLevel::Low),
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        );
        assert_eq!(
            target_level(MemoryLevel::Normal),
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        );
    }
}

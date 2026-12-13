//! The quick window: an always-on-top window toggled by a global shortcut (DESIGN.md section 6).

use anyhow::{Context, bail};
use notetice_core::Store;
use tauri::{AppHandle, Manager, Runtime, Window, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::state::AppState;

/// Window label of the quick window (see `tauri.conf.json`).
pub const LABEL: &str = "quick";
/// Setting holding the shortcut that toggles the quick window.
pub const SHORTCUT_KEY: &str = "quick.shortcut";
/// Setting that hides the quick window when it loses focus (`"true"` / `"false"`).
pub const HIDE_ON_BLUR_KEY: &str = "quick.hide_on_blur";
/// Shortcut used until the user picks another.
pub const DEFAULT_SHORTCUT: &str = "Alt+Shift+N";

/// Parses an accelerator such as `Alt+Shift+N`. A shortcut without a modifier is rejected: it
/// would swallow ordinary typing system-wide.
///
/// # Errors
/// Fails if the text is not a valid accelerator or has no modifier key.
pub fn parse_shortcut(text: &str) -> anyhow::Result<Shortcut> {
    let shortcut: Shortcut = text
        .parse()
        .with_context(|| format!("\"{text}\" is not a valid shortcut"))?;
    if shortcut.mods.is_empty() {
        bail!("a shortcut needs at least one modifier key (Ctrl, Alt, Shift or Cmd)");
    }
    Ok(shortcut)
}

/// The shortcut saved in settings, or the default when none is saved.
fn saved_shortcut(store: &Store) -> anyhow::Result<String> {
    Ok(store
        .get_setting(SHORTCUT_KEY)?
        .unwrap_or_else(|| DEFAULT_SHORTCUT.to_owned()))
}

/// Shows the quick window and focuses it, or hides it when it is already visible.
pub fn toggle<R: Runtime>(app: &AppHandle<R>) {
    // AppKit objects must be touched on the main thread; the shortcut callback may not be on it.
    let handle = app.clone();
    if let Err(err) = app.run_on_main_thread(move || toggle_now(&handle)) {
        tracing::warn!(error = %err, "failed to toggle the quick window");
    }
}

#[cfg(target_os = "macos")]
fn toggle_now<R: Runtime>(app: &AppHandle<R>) {
    use tauri_nspanel::ManagerExt;
    match app.get_webview_panel(LABEL) {
        Ok(panel) if panel.is_visible() => panel.hide(),
        Ok(panel) => panel.show_and_make_key(),
        Err(err) => tracing::warn!(error = ?err, "quick panel is missing"),
    }
}

#[cfg(not(target_os = "macos"))]
fn toggle_now<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(LABEL) else {
        tracing::warn!("quick window is missing");
        return;
    };
    let result = if window.is_visible().unwrap_or(false) {
        window.hide()
    } else {
        window.show().and_then(|()| window.set_focus())
    };
    if let Err(err) = result {
        tracing::warn!(error = %err, "failed to toggle the quick window");
    }
}

/// macOS only shows a window over another app's fullscreen Space when it is a non-activating
/// `NSPanel` that joins every Space as a fullscreen auxiliary window. Converts the quick window
/// into one; it stays a regular window on other platforms.
///
/// # Errors
/// Fails if the window is missing or cannot be converted.
#[cfg(target_os = "macos")]
pub fn make_panel<R: Runtime>(app: &AppHandle<R>) -> anyhow::Result<()> {
    use tauri_nspanel::{CollectionBehavior, PanelLevel, StyleMask, WebviewWindowExt};

    tauri_nspanel::tauri_panel! {
        panel!(QuickPanel {
            config: {
                can_become_key_window: true,
                is_floating_panel: true
            }
        })
    }

    let window = app
        .get_webview_window(LABEL)
        .context("quick window is missing")?;
    let panel = window.to_panel::<QuickPanel<R>>()?;
    panel.set_level(PanelLevel::MainMenu.value());
    panel.set_collection_behavior(
        CollectionBehavior::new()
            .can_join_all_spaces()
            .full_screen_auxiliary()
            .value(),
    );
    panel
        .add_style_mask(StyleMask::empty().nonactivating_panel().value())
        .map_err(|err| anyhow::anyhow!("cannot make the quick panel non-activating: {err:?}"))?;
    Ok(())
}

/// The global-shortcut plugin; every press toggles the quick window.
pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                toggle(app);
            }
        })
        .build()
}

/// Registers the saved (or default) shortcut at startup. A shortcut that cannot be registered
/// (taken by another app, or hand-edited into nonsense) is logged, not fatal: the app still works.
pub fn register_saved<R: Runtime>(app: &AppHandle<R>) {
    let result = (|| {
        let text = saved_shortcut(&app.state::<AppState>().store())?;
        let shortcut = parse_shortcut(&text)?;
        app.global_shortcut().register(shortcut)?;
        anyhow::Ok(text)
    })();
    match result {
        Ok(text) => tracing::info!(shortcut = %text, "quick window shortcut registered"),
        Err(err) => tracing::warn!(error = %err, "cannot register the quick window shortcut"),
    }
}

/// Switches the global shortcut to `new`. The old one stays active if `new` is invalid or taken.
///
/// # Errors
/// Fails if `new` is invalid, has no modifier, or cannot be registered.
pub fn change_shortcut<R: Runtime>(app: &AppHandle<R>, new: &str) -> anyhow::Result<()> {
    let new = parse_shortcut(new)?;
    let old = parse_shortcut(&saved_shortcut(&app.state::<AppState>().store())?).ok();
    if old == Some(new) {
        return Ok(());
    }
    app.global_shortcut()
        .register(new)
        .context("the shortcut is already in use by another app")?;
    if let Some(old) = old
        && let Err(err) = app.global_shortcut().unregister(old)
    {
        tracing::warn!(error = %err, "failed to release the previous shortcut");
    }
    Ok(())
}

/// Hides the quick window when it loses focus, if the user turned that on.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if window.label() != LABEL || !matches!(event, WindowEvent::Focused(false)) {
        return;
    }
    let hide = window
        .state::<AppState>()
        .store()
        .get_setting(HIDE_ON_BLUR_KEY)
        .ok()
        .flatten()
        .is_some_and(|v| v == "true");
    if hide && let Err(err) = window.hide() {
        tracing::warn!(error = %err, "failed to hide the quick window");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_shortcut_is_valid() {
        assert!(parse_shortcut(DEFAULT_SHORTCUT).is_ok());
    }

    #[test]
    fn rejects_bare_keys_and_garbage() {
        assert!(parse_shortcut("N").is_err());
        assert!(parse_shortcut("Alt+Shift").is_err());
        assert!(parse_shortcut("").is_err());
        assert!(parse_shortcut("Alt+NotAKey").is_err());
    }

    /// The Settings panel sends the browser's `KeyboardEvent.code`; it must parse here.
    #[test]
    fn accepts_what_the_settings_panel_sends() {
        for text in [
            "Alt+Shift+KeyN",
            "Ctrl+Cmd+Space",
            "Ctrl+Digit1",
            "Alt+ArrowUp",
            "Shift+F5",
            "Ctrl+Backquote",
        ] {
            assert!(parse_shortcut(text).is_ok(), "{text}");
        }
        assert_eq!(
            parse_shortcut("Alt+Shift+KeyN").unwrap(),
            parse_shortcut(DEFAULT_SHORTCUT).unwrap()
        );
    }

    #[test]
    fn accepts_other_modifier_spellings() {
        assert_eq!(
            parse_shortcut("alt+shift+n").unwrap(),
            parse_shortcut("Alt+Shift+N").unwrap()
        );
        assert!(parse_shortcut("CmdOrCtrl+Shift+Space").is_ok());
    }
}

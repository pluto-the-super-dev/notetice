//! Tray / menu bar icon, and keeping the app alive in it when the main window is closed.

use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Runtime, Window, WindowEvent};

use crate::quick;

const MAIN: &str = "main";
const OPEN: &str = "tray-open";
const QUICK: &str = "tray-quick";
const QUIT: &str = "tray-quit";

/// Shows and focuses the main window.
pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN) else {
        return;
    };
    if let Err(err) = window
        .unminimize()
        .and_then(|()| window.show())
        .and_then(|()| window.set_focus())
    {
        tracing::warn!(error = %err, "failed to show the main window");
    }
}

/// Adds the tray icon.
///
/// # Errors
/// Fails if the menu or icon cannot be created.
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, OPEN, "Open note-tice!", true, None::<&str>)?,
            &MenuItem::with_id(app, QUICK, "Show quick window", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, QUIT, "Quit note-tice!", true, None::<&str>)?,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id("main")
        .menu(&menu)
        .tooltip("note-tice!")
        .on_menu_event(on_menu_event);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn on_menu_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    match event.id().as_ref() {
        OPEN => show_main(app),
        QUICK => quick::toggle(app),
        QUIT => app.exit(0),
        _ => {}
    }
}

/// Closing the main window hides it so the shortcut and tray keep working; quit from the tray
/// or the app menu.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if window.label() == MAIN
        && let WindowEvent::CloseRequested { api, .. } = event
    {
        api.prevent_close();
        if let Err(err) = window.hide() {
            tracing::warn!(error = %err, "failed to hide the main window");
        }
    }
}

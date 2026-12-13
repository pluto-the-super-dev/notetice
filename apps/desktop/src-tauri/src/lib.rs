//! Application layer of note-tice!: Tauri setup, commands, windows.

mod attachments;
mod commands;
mod data_dir;
mod menu;
mod quick;
mod state;
mod tray;

use anyhow::Context;
use tauri::Manager;
use tauri_plugin_window_state::StateFlags;
use tracing_subscriber::EnvFilter;

fn init_tracing() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    // Ignore the error if a global subscriber is already set (e.g. in tests).
    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
}

/// Builds and runs the Tauri application.
pub fn run() -> anyhow::Result<()> {
    init_tracing();
    tracing::info!(version = notetice_core::VERSION, "starting note-tice!");
    let data_dir = data_dir::resolve()?;

    let mut builder = tauri::Builder::default();
    if !cfg!(debug_assertions) {
        // Dev builds skip this so two instances can run side by side with different data dirs.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_main(app);
        }));
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(tauri_nspanel::init());
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(quick::plugin())
        .plugin(
            // Only the quick window keeps its place; visibility is never restored, so it starts hidden.
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&["main"])
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION)
                .build(),
        )
        .on_window_event(|window, event| {
            quick::on_window_event(window, event);
            tray::on_window_event(window, event);
        })
        .register_uri_scheme_protocol(attachments::SCHEME, attachments::handle)
        .menu(menu::build)
        .on_menu_event(|app, event| menu::on_event(app, &event))
        .setup(move |app| {
            app.manage(state::AppState::open(&data_dir)?);
            quick::register_saved(app.handle());
            #[cfg(target_os = "macos")]
            quick::make_panel(app.handle())?;
            tray::build(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::list_workspaces,
            commands::create_workspace,
            commands::list_notes,
            commands::get_note,
            commands::create_note,
            commands::load_doc,
            commands::apply_local_update,
            commands::update_note_meta,
            commands::delete_note,
            commands::restore_note,
            commands::purge_notes,
            commands::empty_trash,
            commands::list_folders,
            commands::create_folder,
            commands::rename_folder,
            commands::delete_folder,
            commands::move_folder,
            commands::move_note,
            commands::duplicate_note,
            commands::get_profile,
            commands::set_profile,
            commands::list_members,
            commands::list_inbox,
            commands::mark_inbox_read,
            commands::search,
            commands::get_settings,
            commands::set_setting,
            commands::save_attachment,
            commands::get_attachments,
            commands::write_export_files,
        ])
        .build(tauri::generate_context!())
        .context("failed to build the Tauri application")?
        .run(|app, event| {
            // Clicking the Dock icon while the main window is hidden brings it back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = event
            {
                tray::show_main(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
    Ok(())
}

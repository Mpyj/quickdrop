use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime,
};

pub use models::*;

#[cfg(desktop)]
use desktop::QuickDropSave;
#[cfg(mobile)]
use mobile::QuickDropSave;

mod commands;
mod desktop;
mod error;
mod mobile;
mod models;

pub use error::{Error, Result};

pub trait QuickDropSaveExt<R: Runtime> {
    fn quickdrop_save(&self) -> &QuickDropSave<R>;
}

impl<R: Runtime, T: Manager<R>> QuickDropSaveExt<R> for T {
    fn quickdrop_save(&self) -> &QuickDropSave<R> {
        self.state::<QuickDropSave<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("quickdrop-save")
        .invoke_handler(tauri::generate_handler![
            commands::save_to_downloads,
        ])
        .setup(|app, api| {
            let quickdrop_save = mobile::init(app, api)?;
            app.manage(quickdrop_save);
            Ok(())
        })
        .build()
}
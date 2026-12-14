use serde::de::DeserializeOwned;
use tauri::{plugin::PluginApi, AppHandle, Runtime};

use crate::models::*;

pub fn init<R: Runtime, C: DeserializeOwned>(
    app: &AppHandle<R>,
    _api: PluginApi<R, C>,
) -> crate::Result<QuickDropSave<R>> {
    Ok(QuickDropSave(app.clone()))
}

pub struct QuickDropSave<R: Runtime>(AppHandle<R>);

impl<R: Runtime> QuickDropSave<R> {
    pub fn save_to_downloads(&self, _payload: SaveRequest) -> crate::Result<()> {
        Err(crate::Error::UnsupportedPlatform)
    }
}
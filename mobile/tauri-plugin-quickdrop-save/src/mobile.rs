use serde::de::DeserializeOwned;
use tauri::{plugin::{PluginApi, PluginHandle}, AppHandle, Runtime};
use crate::models::*;

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.plugin.quickdrop_save";

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> crate::Result<QuickDropSave<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin(PLUGIN_IDENTIFIER, "QuickDropPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_quickdrop_save)?;
    Ok(QuickDropSave(handle))
}

pub struct QuickDropSave<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> QuickDropSave<R> {
    pub fn save_to_downloads(&self, payload: SaveRequest) -> crate::Result<()> {
        self.0.run_mobile_plugin("saveToDownloads", payload).map_err(Into::into)
    }
    pub fn open_location_settings(&self) -> crate::Result<()> {
        self.0.run_mobile_plugin("openLocationSettings", ()).map_err(Into::into)
    }
    pub fn open_wifi_settings(&self) -> crate::Result<()> {
        self.0.run_mobile_plugin("openWifiSettings", ()).map_err(Into::into)
    }
    pub fn request_enable_bluetooth(&self) -> crate::Result<()> {
        self.0.run_mobile_plugin("requestEnableBluetooth", ()).map_err(Into::into)
    }
}
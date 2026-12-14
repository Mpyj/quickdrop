use tauri::{command, AppHandle, Runtime};

use crate::models::*;
use crate::QuickDropSaveExt;
use crate::Result;

#[command]
pub(crate) async fn save_to_downloads<R: Runtime>(
    app: AppHandle<R>,
    payload: SaveRequest,
) -> Result<()> {
    app.quickdrop_save().save_to_downloads(payload)
}
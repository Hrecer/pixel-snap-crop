mod commands;
mod image_state;

use image_state::{ImageState, SharedImageState};
use std::sync::Mutex;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .manage(Mutex::new(ImageState { image: None, path: None }) as SharedImageState)
    .invoke_handler(tauri::generate_handler![
      commands::open_image,
      commands::crop_pixels,
      commands::save_cropped_png,
      commands::pick_save_path,
      commands::pick_open_path,
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}

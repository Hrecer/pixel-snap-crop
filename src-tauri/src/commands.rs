use crate::image_state::SharedImageState;
use image::ImageFormat;
use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use tauri::State;

#[derive(Serialize)]
pub struct OpenedImage {
    pub width: u32,
    pub height: u32,
    pub has_alpha: bool,
    pub base64_png: String,
}

#[tauri::command]
pub fn open_image(path: String, state: State<'_, SharedImageState>) -> Result<OpenedImage, String> {
    let img = image::open(&path).map_err(|e| format!("打开图片失败: {e}"))?;
    let rgba = img.to_rgba8();
    let (width, height) = rgba.dimensions();

    let mut data_url = String::with_capacity(width as usize * height as usize);
    data_url.push_str("data:image/png;base64,");
    let mut buf = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(rgba.clone())
        .write_to(&mut buf, ImageFormat::Png)
        .map_err(|e| format!("编码预览失败: {e}"))?;
    use base64::Engine;
    data_url.push_str(&base64::engine::general_purpose::STANDARD.encode(buf.get_ref()));

    let mut st = state.lock().map_err(|e| e.to_string())?;
    st.image = Some(rgba);
    st.path = Some(path);

    Ok(OpenedImage {
        width,
        height,
        has_alpha: true,
        base64_png: data_url,
    })
}

#[tauri::command]
pub fn crop_pixels(
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    state: State<'_, SharedImageState>,
) -> Result<String, String> {
    let st = state.lock().map_err(|e| e.to_string())?;
    let img = st
        .image
        .as_ref()
        .ok_or_else(|| "尚未打开图片".to_string())?;
    let (w, h) = img.dimensions();
    let l = left.clamp(0, w as i32) as u32;
    let t = top.clamp(0, h as i32) as u32;
    let r = right.clamp(0, w as i32) as u32;
    let b = bottom.clamp(0, h as i32) as u32;
    if r <= l || b <= t {
        return Err("裁剪区域无效".into());
    }
    let cropped = image::imageops::crop_imm(img, l, t, r - l, b - t).to_image();
    let mut buf = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(cropped)
        .write_to(&mut buf, ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    use base64::Engine;
    Ok(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(buf.get_ref())
    ))
}

#[tauri::command]
pub fn save_cropped_png(data_url: String, path: String) -> Result<(), String> {
    let b64 = data_url
        .strip_prefix("data:image/png;base64,")
        .ok_or("无效数据 URL")?;
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| e.to_string())?;
    fs::write(&path, bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pick_save_path(initial_name: String) -> Result<Option<String>, String> {
    use rfd::FileDialog;
    Ok(FileDialog::new()
        .set_file_name(&initial_name)
        .add_filter("PNG 图像", &["png"])
        .save_file()
        .map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn pick_open_path() -> Result<Option<String>, String> {
    use rfd::FileDialog;
    Ok(FileDialog::new()
        .add_filter(
            "图像文件",
            &["png", "jpg", "jpeg", "bmp", "gif", "tiff", "webp"],
        )
        .pick_file()
        .map(|p: PathBuf| p.to_string_lossy().to_string()))
}

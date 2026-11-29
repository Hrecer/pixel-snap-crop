use image::RgbaImage;
use std::sync::Mutex;

pub struct ImageState {
    pub image: Option<RgbaImage>,
    pub path: Option<String>,
}

pub type SharedImageState = Mutex<ImageState>;

//! Inspect encoded image headers without allocating a decoded pixel buffer.
use super::*;
use napi::bindgen_prelude::Buffer;
fn size(bytes: &[u8]) -> Option<(u32, u32)> {
    let be16 = |i| Some(u16::from_be_bytes(bytes.get(i..i + 2)?.try_into().ok()?) as u32);
    let be32 = |i| Some(u32::from_be_bytes(bytes.get(i..i + 4)?.try_into().ok()?));
    let le16 = |i| Some(u16::from_le_bytes(bytes.get(i..i + 2)?.try_into().ok()?) as u32);
    let le24 = |i| {
        Some(u32::from_le_bytes([
            *bytes.get(i)?,
            *bytes.get(i + 1)?,
            *bytes.get(i + 2)?,
            0,
        ]))
    };
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.get(12..16) == Some(b"IHDR") {
        return Some((be32(16)?, be32(20)?));
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some((le16(6)?, le16(8)?));
    }
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        return match bytes.get(12..16)? {
            b"VP8X" => Some((le24(24)? + 1, le24(27)? + 1)),
            b"VP8L" if bytes.get(20) == Some(&0x2f) => {
                Some(((le16(21)? & 0x3fff) + 1, ((le24(22)? >> 6) & 0x3fff) + 1))
            }
            b"VP8 " => Some((le16(26)? & 0x3fff, le16(28)? & 0x3fff)),
            _ => None,
        };
    }
    if bytes.starts_with(&[255, 216, 255]) {
        let mut i = 2;
        while i < bytes.len() {
            if bytes.get(i) != Some(&255) {
                return None;
            }
            while bytes.get(i) == Some(&255) {
                i += 1
            }
            let tag = *bytes.get(i)?;
            i += 1;
            match tag {
                0xd9 | 0xda => return None,
                0xd0..=0xd8 | 1 => continue,
                _ => {}
            }
            let len = be16(i)? as usize;
            if len < 2 || len > bytes.len() - i {
                return None;
            }
            if matches!(tag, 0xc0..=0xcf) && !matches!(tag, 0xc4 | 0xc8 | 0xcc) && len >= 8 {
                return Some((be16(i + 5)?, be16(i + 3)?));
            }
            i += len;
        }
    }
    None
}
#[napi]
pub fn image_dimensions(data: Buffer) -> V {
    match size(&data) {
        Some((width, height)) if width > 0 && height > 0 => json!({"width":width,"height":height}),
        _ => V::Null,
    }
}

// One batch per prompt. Only retain digests and labels, never Node buffers.
#[napi]
pub struct VisionBatch {
    remaining: usize,
    seen: HashMap<[u8; 32], String>,
}

#[napi]
impl VisionBatch {
    #[napi(constructor)]
    pub fn new(limit: u32) -> Self {
        Self {
            remaining: limit as usize,
            seen: HashMap::new(),
        }
    }

    #[napi]
    pub fn inspect(&mut self, data: Buffer, label: String) -> V {
        use sha2::{Digest, Sha256};
        let digest: [u8; 32] = Sha256::digest(&data[..]).into();
        if let Some(first) = self.seen.get(&digest) {
            return json!({"duplicate":first});
        }
        if data.len() > self.remaining {
            return json!({"overflow":true});
        }
        self.remaining -= data.len();
        self.seen.insert(digest, label);
        let long = size(&data).is_some_and(|(w, h)| w > 0 && h / 2 >= w);
        json!({"long":long})
    }
}

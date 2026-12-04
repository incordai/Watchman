// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! One picture of a short film of the page (`browser.watch`): its frames side by side, each cut down,
//! so an agent that reads one image sees whether something moved, how far and where it ended.
//! The frames themselves are saved too, for a closer look.

/// How wide a frame is in the sheet at most, in px. A page 1640 px across is cut to a quarter.
const CELL_WIDTH: u32 = 480;
/// The space between two frames, in px.
const GAP: u32 = 4;

/// A decoded picture as 8-bit RGBA.
struct Frame {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

fn decode(bytes: &[u8]) -> Result<Frame, String> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|error| error.to_string())?;
    let size = reader
        .output_buffer_size()
        .ok_or("The picture has no size.")?;
    let mut pixels = vec![0u8; size];
    let info = reader
        .next_frame(&mut pixels)
        .map_err(|error| error.to_string())?;
    let samples = info.color_type.samples();
    let mut rgba = Vec::with_capacity(info.width as usize * info.height as usize * 4);
    for pixel in pixels[..info.buffer_size()].chunks_exact(samples) {
        match info.color_type {
            png::ColorType::Rgb => rgba.extend_from_slice(&[pixel[0], pixel[1], pixel[2], 255]),
            png::ColorType::Rgba => rgba.extend_from_slice(pixel),
            png::ColorType::Grayscale => {
                rgba.extend_from_slice(&[pixel[0], pixel[0], pixel[0], 255])
            }
            png::ColorType::GrayscaleAlpha => {
                rgba.extend_from_slice(&[pixel[0], pixel[0], pixel[0], pixel[1]])
            }
            png::ColorType::Indexed => return Err("An indexed picture was not expanded.".into()),
        }
    }
    Ok(Frame {
        width: info.width,
        height: info.height,
        rgba,
    })
}

/// How many frames go across: all of a few, four of many.
fn columns(count: usize) -> usize {
    if count <= 3 {
        count
    } else if count <= 9 {
        3
    } else {
        4
    }
}

/// The frames of `pictures` (PNGs of one size) in rows, left to right and top to bottom, each cut
/// down by a whole number (the average of each block) to at most [`CELL_WIDTH`] across. An error
/// when there are none, one is not a picture, or they are not all the same size.
pub fn contact_sheet(pictures: &[Vec<u8>]) -> Result<Vec<u8>, String> {
    let frames = pictures
        .iter()
        .map(|bytes| decode(bytes))
        .collect::<Result<Vec<_>, _>>()?;
    let first = frames
        .first()
        .ok_or("There are no pictures to put side by side.")?;
    if frames
        .iter()
        .any(|frame| frame.width != first.width || frame.height != first.height)
    {
        return Err("The pictures are not all the same size.".into());
    }
    let factor = first.width.div_ceil(CELL_WIDTH).max(1);
    let (cell_w, cell_h) = (first.width / factor, first.height / factor);
    if cell_w == 0 || cell_h == 0 {
        return Err("The pictures are too small to put side by side.".into());
    }
    let across = columns(frames.len());
    let down = frames.len().div_ceil(across);
    let sheet_w = across as u32 * cell_w + (across as u32 - 1) * GAP;
    let sheet_h = down as u32 * cell_h + (down as u32 - 1) * GAP;
    // The gaps are dark, so the edge of each frame is plain.
    let mut sheet = vec![0u8; sheet_w as usize * sheet_h as usize * 4];
    for pixel in sheet.as_chunks_mut::<4>().0 {
        pixel.copy_from_slice(&[24, 24, 24, 255]);
    }
    for (index, frame) in frames.iter().enumerate() {
        let (left, top) = (
            (index % across) as u32 * (cell_w + GAP),
            (index / across) as u32 * (cell_h + GAP),
        );
        for y in 0..cell_h {
            for x in 0..cell_w {
                let mut sum = [0u32; 4];
                for dy in 0..factor {
                    for dx in 0..factor {
                        let at = (((y * factor + dy) * frame.width + x * factor + dx) * 4) as usize;
                        for (channel, total) in sum.iter_mut().enumerate() {
                            *total += u32::from(frame.rgba[at + channel]);
                        }
                    }
                }
                let to = (((top + y) * sheet_w + left + x) * 4) as usize;
                for (channel, total) in sum.iter().enumerate() {
                    sheet[to + channel] = (total / (factor * factor)) as u8;
                }
            }
        }
    }
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, sheet_w, sheet_h);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|error| error.to_string())?;
        writer
            .write_image_data(&sheet)
            .map_err(|error| error.to_string())?;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A `width` by `height` picture all of one colour.
    fn flat(width: u32, height: u32, rgb: [u8; 3]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let pixels: Vec<u8> = (0..width * height).flat_map(|_| rgb).collect();
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&pixels)
            .unwrap();
        out
    }

    fn pixel(sheet: &[u8], x: u32, y: u32) -> [u8; 3] {
        let decoded = decode(sheet).unwrap();
        let at = ((y * decoded.width + x) * 4) as usize;
        [decoded.rgba[at], decoded.rgba[at + 1], decoded.rgba[at + 2]]
    }

    #[test]
    fn frames_go_left_to_right_then_down_each_in_its_own_place() {
        let red = [200, 0, 0];
        let green = [0, 200, 0];
        let blue = [0, 0, 200];
        let sheet = contact_sheet(&[
            flat(8, 6, red),
            flat(8, 6, green),
            flat(8, 6, blue),
            flat(8, 6, red),
        ])
        .unwrap();
        let decoded = decode(&sheet).unwrap();
        // Four frames in three columns: 3 across, 2 down, with a gap between.
        assert_eq!(
            (decoded.width, decoded.height),
            (3 * 8 + 2 * GAP, 2 * 6 + GAP)
        );
        assert_eq!(pixel(&sheet, 1, 1), red);
        assert_eq!(pixel(&sheet, 8 + GAP + 1, 1), green);
        assert_eq!(pixel(&sheet, 2 * (8 + GAP) + 1, 1), blue);
        assert_eq!(pixel(&sheet, 1, 6 + GAP + 1), red);
        assert_eq!(
            pixel(&sheet, 8 + 1, 1),
            [24, 24, 24],
            "a gap between frames"
        );
    }

    #[test]
    fn a_wide_page_is_cut_down_by_a_whole_number_and_averaged() {
        // 1640 wide: cut to a quarter, 410 across.
        let sheet =
            contact_sheet(&[flat(1640, 8, [100, 50, 10]), flat(1640, 8, [100, 50, 10])]).unwrap();
        let decoded = decode(&sheet).unwrap();
        assert_eq!((decoded.width, decoded.height), (2 * 410 + GAP, 2));
        assert_eq!(pixel(&sheet, 5, 0), [100, 50, 10]);
    }

    #[test]
    fn it_says_why_when_there_is_nothing_to_put_side_by_side() {
        assert!(contact_sheet(&[]).is_err());
        assert!(contact_sheet(&[flat(8, 6, [0; 3]), flat(8, 7, [0; 3])])
            .unwrap_err()
            .contains("same size"));
        assert!(contact_sheet(&[b"not a picture".to_vec()]).is_err());
        assert_eq!(columns(1), 1);
        assert_eq!(columns(8), 3);
        assert_eq!(columns(20), 4);
    }
}

// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! WATCHMAN'S OWN DEVICE LIST for the Browser's device menu (the owner, 2026-11-20: from our own list, no Playwright, no
//! chromiumoxide, no external simulator): the phones and tablets a page is checked on, each with the viewport in CSS px, the
//! device pixel ratio, the user agent, whether it is a touch device, the safe area, and a note of the maker's published
//! specification the figures came from. The figures are the makers' (screen resolution and density as each publishes it,
//! and the CSS viewport that gives at that density), never a browser vendor's emulation list.
//!
//! WHAT THIS IS, AND WHAT IT IS NOT YET. This is the list and the command that serves it (`browser_devices`, read by the
//! device menu and by an agent's `browser.devices`). Putting a page into a device (`Emulation.setDeviceMetricsOverride`,
//! `setTouchEmulationEnabled`, `setUserAgentOverride` on Windows; macOS's own route) is not here: it has to be taught to the
//! snapshot's put-the-page-back step first (`snapshot.rs` `draw_as` clears the overrides after every picture).

use serde::Serialize;

/// One phone or tablet.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    /// What a command names it by: `iphone-16`.
    pub id: &'static str,
    pub name: &'static str,
    /// `phone` or `tablet`.
    pub kind: &'static str,
    /// The page's viewport in CSS px, upright.
    pub width: f64,
    pub height: f64,
    /// Device pixels per CSS px.
    pub pixel_ratio: f64,
    pub user_agent: &'static str,
    /// Every device here is a touch device; the field is what the emulation is told.
    pub touch: bool,
    /// Where the screen's own furniture is, in CSS px upright: the notch or island, the home indicator.
    pub safe_top: f64,
    pub safe_bottom: f64,
    /// The maker's published specification the figures came from.
    pub source: &'static str,
}

const IPHONE: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD: &str = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const ANDROID_TABLET: &str = "Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/// Each Android phone's user agent, its model written in.
const PIXEL_7: &str = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const PIXEL_8: &str = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const GALAXY_S24: &str = "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

/// In the order the menu lists them: phones, then tablets.
pub const CATALOG: &[Device] = &[
    Device {
        id: "iphone-se",
        name: "iPhone SE",
        kind: "phone",
        width: 375.0,
        height: 667.0,
        pixel_ratio: 2.0,
        user_agent: IPHONE,
        touch: true,
        safe_top: 20.0,
        safe_bottom: 0.0,
        source: "Apple, iPhone SE (3rd generation) tech specs: 4.7-inch Retina HD, 1334 by 750 pixels at 326 ppi (375 by 667 CSS px at 2x).",
    },
    Device {
        id: "iphone-16",
        name: "iPhone 15 / 16",
        kind: "phone",
        width: 393.0,
        height: 852.0,
        pixel_ratio: 3.0,
        user_agent: IPHONE,
        touch: true,
        safe_top: 59.0,
        safe_bottom: 34.0,
        source: "Apple, iPhone 15 and iPhone 16 tech specs: 6.1-inch Super Retina XDR, 2556 by 1179 pixels at 460 ppi (393 by 852 CSS px at 3x).",
    },
    Device {
        id: "iphone-15-pro-max",
        name: "iPhone 15 Pro Max",
        kind: "phone",
        width: 430.0,
        height: 932.0,
        pixel_ratio: 3.0,
        user_agent: IPHONE,
        touch: true,
        safe_top: 59.0,
        safe_bottom: 34.0,
        source: "Apple, iPhone 15 Pro Max tech specs: 6.7-inch Super Retina XDR, 2796 by 1290 pixels at 460 ppi (430 by 932 CSS px at 3x).",
    },
    Device {
        id: "iphone-16-pro-max",
        name: "iPhone 16 Pro Max",
        kind: "phone",
        width: 440.0,
        height: 956.0,
        pixel_ratio: 3.0,
        user_agent: IPHONE,
        touch: true,
        safe_top: 62.0,
        safe_bottom: 34.0,
        source: "Apple, iPhone 16 Pro Max tech specs: 6.9-inch Super Retina XDR, 2868 by 1320 pixels at 460 ppi (440 by 956 CSS px at 3x).",
    },
    Device {
        id: "pixel-7",
        name: "Pixel 7",
        kind: "phone",
        width: 412.0,
        height: 915.0,
        pixel_ratio: 2.625,
        user_agent: PIXEL_7,
        touch: true,
        safe_top: 24.0,
        safe_bottom: 0.0,
        source: "Google, Pixel 7 tech specs: 6.3-inch FHD+ OLED, 2400 by 1080 pixels at 416 ppi (412 by 915 CSS px at 2.625x).",
    },
    Device {
        id: "pixel-8",
        name: "Pixel 8",
        kind: "phone",
        width: 412.0,
        height: 915.0,
        pixel_ratio: 2.625,
        user_agent: PIXEL_8,
        touch: true,
        safe_top: 24.0,
        safe_bottom: 0.0,
        source: "Google, Pixel 8 tech specs: 6.2-inch Actua display, 2400 by 1080 pixels at 428 ppi (412 by 915 CSS px at 2.625x).",
    },
    Device {
        id: "galaxy-s24",
        name: "Galaxy S24",
        kind: "phone",
        width: 360.0,
        height: 780.0,
        pixel_ratio: 3.0,
        user_agent: GALAXY_S24,
        touch: true,
        safe_top: 24.0,
        safe_bottom: 0.0,
        source: "Samsung, Galaxy S24 specifications: 6.2-inch Dynamic AMOLED 2X, 2340 by 1080 pixels (360 by 780 CSS px at 3x).",
    },
    Device {
        id: "galaxy-tab-s9",
        name: "Android tablet (Galaxy Tab S9)",
        kind: "tablet",
        width: 800.0,
        height: 1280.0,
        pixel_ratio: 2.0,
        user_agent: ANDROID_TABLET,
        touch: true,
        safe_top: 24.0,
        safe_bottom: 0.0,
        source: "Samsung, Galaxy Tab S9 specifications: 11-inch Dynamic AMOLED 2X, 2560 by 1600 pixels (800 by 1280 CSS px at 2x).",
    },
    Device {
        id: "ipad",
        name: "iPad",
        kind: "tablet",
        width: 820.0,
        height: 1180.0,
        pixel_ratio: 2.0,
        user_agent: IPAD,
        touch: true,
        safe_top: 24.0,
        safe_bottom: 20.0,
        source: "Apple, iPad (10th generation) tech specs: 10.9-inch Liquid Retina, 2360 by 1640 pixels at 264 ppi (820 by 1180 CSS px at 2x).",
    },
    Device {
        id: "ipad-pro-11",
        name: "iPad Pro 11-inch",
        kind: "tablet",
        width: 834.0,
        height: 1210.0,
        pixel_ratio: 2.0,
        user_agent: IPAD,
        touch: true,
        safe_top: 24.0,
        safe_bottom: 20.0,
        source: "Apple, iPad Pro 11-inch (M4) tech specs: Ultra Retina XDR, 2420 by 1668 pixels at 264 ppi (834 by 1210 CSS px at 2x).",
    },
];

/// The list, for the device menu and an agent's `browser.devices`.
#[tauri::command]
pub fn browser_devices() -> Vec<Device> {
    CATALOG.to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// EVERY ENTRY HAS WHAT A REAL DEVICE VIEW NEEDS, and a source it came from.
    #[test]
    fn every_device_carries_its_figures_and_where_they_came_from() {
        assert!(CATALOG.len() >= 10);
        for device in CATALOG {
            assert!(
                !device.id.is_empty() && !device.name.is_empty(),
                "{device:?}"
            );
            assert!(
                device.width > 0.0 && device.height > device.width,
                "{}: upright is taller than wide",
                device.id
            );
            assert!(
                device.pixel_ratio >= 2.0 && device.pixel_ratio <= 3.0,
                "{}",
                device.id
            );
            assert!(device.touch, "{}", device.id);
            assert!(
                device.user_agent.starts_with("Mozilla/5.0 ("),
                "{}",
                device.id
            );
            assert!(
                device.source.len() > 40 && device.source.contains("CSS px"),
                "{}: {}",
                device.id,
                device.source
            );
            assert!(
                device.safe_top >= 0.0
                    && device.safe_bottom >= 0.0
                    && device.safe_top + device.safe_bottom < device.height / 4.0,
                "{}",
                device.id
            );
            assert!(["phone", "tablet"].contains(&device.kind), "{}", device.id);
        }
    }

    /// NO TWO ENTRIES SHARE AN ID, and the list is phones then tablets, as the menu shows it.
    #[test]
    fn ids_are_unique_and_phones_come_before_tablets() {
        let mut ids: Vec<&str> = CATALOG.iter().map(|d| d.id).collect();
        let before = ids.len();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), before);
        let first_tablet = CATALOG.iter().position(|d| d.kind == "tablet").unwrap();
        assert!(CATALOG[..first_tablet].iter().all(|d| d.kind == "phone"));
        assert!(CATALOG[first_tablet..].iter().all(|d| d.kind == "tablet"));
    }

    /// THE VIEWPORTS ARE WHAT EACH MAKER'S PUBLISHED RESOLUTION GIVES AT ITS DENSITY (width x height pixels / ratio, to the
    /// CSS px a browser rounds to), the check against a figure typed wrong.
    #[test]
    fn a_viewport_is_the_published_resolution_at_the_published_density() {
        // (id, published pixels across, published pixels down).
        let published = [
            ("iphone-se", 750.0, 1334.0),
            ("iphone-16", 1179.0, 2556.0),
            ("iphone-15-pro-max", 1290.0, 2796.0),
            ("iphone-16-pro-max", 1320.0, 2868.0),
            ("pixel-7", 1080.0, 2400.0),
            ("pixel-8", 1080.0, 2400.0),
            ("galaxy-s24", 1080.0, 2340.0),
            ("galaxy-tab-s9", 1600.0, 2560.0),
            ("ipad", 1640.0, 2360.0),
            ("ipad-pro-11", 1668.0, 2420.0),
        ];
        for (id, across, down) in published {
            let device = CATALOG
                .iter()
                .find(|d| d.id == id)
                .unwrap_or_else(|| panic!("{id}"));
            assert!(
                (across / device.pixel_ratio - device.width).abs() <= 1.0,
                "{id} width: {} / {} vs {}",
                across,
                device.pixel_ratio,
                device.width
            );
            assert!(
                (down / device.pixel_ratio - device.height).abs() <= 1.0,
                "{id} height: {} / {} vs {}",
                down,
                device.pixel_ratio,
                device.height
            );
        }
    }

    /// THE COMMAND SERVES THE LIST AS THE MENU READS IT: camel-cased fields.
    #[test]
    fn the_command_serves_the_whole_list_with_the_fields_the_menu_reads() {
        let served = browser_devices();
        assert_eq!(served.len(), CATALOG.len());
        let json = serde_json::to_value(served[0]).unwrap();
        for field in [
            "id",
            "name",
            "kind",
            "width",
            "height",
            "pixelRatio",
            "userAgent",
            "touch",
            "safeTop",
            "safeBottom",
            "source",
        ] {
            assert!(json.get(field).is_some(), "{field}");
        }
    }
}

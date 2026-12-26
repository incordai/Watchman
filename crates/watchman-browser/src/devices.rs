//! Watchman's own device catalog and viewport presets (1:1 port of
//! `D:\Projects\watchman\src-tauri\src\browser\devices.rs` + full iOS & Android size switching).

#![forbid(unsafe_code)]

use serde::{Deserialize, Serialize};

/// Active viewport mode for a Watchman Browser tab: Desktop OR any of Watchman's 10 maker-published
/// iOS & Android phones/tablets in Portrait or Landscape orientation.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "kebab-case")]
pub enum DeviceView {
    #[default]
    Desktop,
    Device {
        id: &'static str,
        landscape: bool,
    },
}

impl DeviceView {
    pub const fn phone() -> Self {
        DeviceView::Device {
            id: "iphone-16",
            landscape: false,
        }
    }

    pub const fn android_phone() -> Self {
        DeviceView::Device {
            id: "pixel-8",
            landscape: false,
        }
    }

    pub const fn ipad() -> Self {
        DeviceView::Device {
            id: "ipad",
            landscape: false,
        }
    }

    pub const fn ipad_landscape() -> Self {
        DeviceView::Device {
            id: "ipad",
            landscape: true,
        }
    }

    pub const fn from_id(id: &'static str, landscape: bool) -> Self {
        DeviceView::Device { id, landscape }
    }

    pub fn device_spec(self) -> Option<&'static Device> {
        match self {
            DeviceView::Desktop => None,
            DeviceView::Device { id, .. } => find_device(id).or_else(|| find_device("iphone-16")),
        }
    }

    pub fn is_desktop(self) -> bool {
        matches!(self, DeviceView::Desktop)
    }

    pub fn is_phone(self) -> bool {
        self.device_spec().is_some_and(|d| d.kind == "phone")
    }

    pub fn is_tablet(self) -> bool {
        self.device_spec().is_some_and(|d| d.kind == "tablet")
    }

    pub fn is_ipad(self) -> bool {
        self.is_tablet()
    }

    pub fn is_ios(self) -> bool {
        self.device_spec()
            .is_some_and(|d| d.id.starts_with("iphone") || d.id.starts_with("ipad"))
    }

    pub fn is_android(self) -> bool {
        self.device_spec().is_some() && !self.is_ios()
    }

    pub fn is_landscape(self) -> bool {
        matches!(self, DeviceView::Device { landscape: true, .. })
    }

    pub fn turned(self) -> Self {
        match self {
            DeviceView::Desktop => DeviceView::Desktop,
            DeviceView::Device { id, landscape } => DeviceView::Device {
                id,
                landscape: !landscape,
            },
        }
    }

    /// Logical CSS viewport `(width, height, scale, mobile, user_agent)` for CDP emulation.
    /// `None` for `Desktop` means match the Rune viewport box directly.
    pub fn emulation(self) -> Option<(u32, u32, f64, bool, &'static str)> {
        let dev = self.device_spec()?;
        let (w, h) = if self.is_landscape() {
            (dev.height as u32, dev.width as u32)
        } else {
            (dev.width as u32, dev.height as u32)
        };
        Some((w, h, dev.pixel_ratio, true, dev.user_agent))
    }

    pub fn label(self) -> String {
        let Some(dev) = self.device_spec() else {
            return "Desktop".into();
        };
        let (w, h) = if self.is_landscape() {
            (dev.height as u32, dev.width as u32)
        } else {
            (dev.width as u32, dev.height as u32)
        };
        if self.is_landscape() {
            format!("{} Landscape ({w}×{h})", dev.name)
        } else {
            format!("{} ({w}×{h})", dev.name)
        }
    }

    pub fn short_badge(self) -> String {
        let Some(dev) = self.device_spec() else {
            return "Desktop".into();
        };
        let (w, h) = if self.is_landscape() {
            (dev.height as u32, dev.width as u32)
        } else {
            (dev.width as u32, dev.height as u32)
        };
        format!("{} · {w}×{h}", dev.name)
    }

    pub fn platform_label(self) -> &'static str {
        if self.is_ios() {
            "iOS"
        } else if self.is_android() {
            "Android"
        } else {
            "Desktop"
        }
    }
}

/// One phone or tablet in Watchman's maker-published catalog.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: &'static str,
    pub name: &'static str,
    pub kind: &'static str,
    pub platform: &'static str,
    pub width: f64,
    pub height: f64,
    pub pixel_ratio: f64,
    pub user_agent: &'static str,
    pub touch: bool,
    pub safe_top: f64,
    pub safe_bottom: f64,
    pub source: &'static str,
}

pub const IPHONE: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
pub const IPAD: &str = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const ANDROID_TABLET: &str = "Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const PIXEL_7: &str = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const PIXEL_8: &str = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const GALAXY_S24: &str = "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

/// Full 10-device catalog (phones then tablets, matching `devices.rs` 1:1).
pub const CATALOG: &[Device] = &[
    Device {
        id: "iphone-se",
        name: "iPhone SE",
        kind: "phone",
        platform: "ios",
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
        platform: "ios",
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
        platform: "ios",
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
        platform: "ios",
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
        platform: "android",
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
        platform: "android",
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
        platform: "android",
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
        name: "Galaxy Tab S9",
        kind: "tablet",
        platform: "android",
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
        platform: "ios",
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
        platform: "ios",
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

pub fn find_device(id: &str) -> Option<&'static Device> {
    CATALOG.iter().find(|d| d.id == id)
}

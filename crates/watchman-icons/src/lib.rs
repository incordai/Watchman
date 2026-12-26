//! Single global Watchman icon library (`watchman-icons`):
//! - Exact Incord turbine brand mark (`INCORD_MARK` from `IncordLogo.tsx`)
//! - All 150 exact Watchman Hugeicons (`hugeicons.rs`, synced 1:1 from `src/shared/ui/icons.tsx`)
//! - All 40 exact AI provider & harness SVGs (`providers.rs`, copied from `src/assets/providers/`)
//!   rendered natively on the GPU via `rune::Icon::svg`.

#![forbid(unsafe_code)]

use rune::Icon;

pub mod files;
pub mod hugeicons;
pub mod mascots;
pub mod providers;

pub use files::{
    material_icon_by_name, resolve_file_icon, resolve_file_icon_name, resolve_folder_icon,
    resolve_folder_icon_name,
};
pub use hugeicons::*;
pub use mascots::{
    PROJECT_MASCOT_NAMES, mascot_icon_by_name, mascot_talk_icon_by_name, resolve_project_mascot,
    resolve_project_mascot_pair,
};
pub use providers::resolve_provider;

/// Exact Incord turbine vector path from `D:\Projects\watchman\src\shared\ui\IncordLogo.tsx`.
pub static INCORD_MARK: Icon = Icon {
    name: "incord-mark",
    view: 24.0,
    body: r#"<path fill="currentColor" d="M20.27,4.74a4.93,4.93,0,0,1,1.52,4.61,5.32,5.32,0,0,1-4.1,4.51,5.12,5.12,0,0,1-5.2-1.5,5.53,5.53,0,0,0,6.13-1.48A5.66,5.66,0,0,0,20.27,4.74ZM12.32,11.53a5.49,5.49,0,0,0-1.47-6.2A5.57,5.57,0,0,0,4.71,3.72,5.17,5.17,0,0,1,9.53,2.2,5.52,5.52,0,0,1,13.9,6.45,5.28,5.28,0,0,1,12.32,11.53ZM19.2,20.29a4.92,4.92,0,0,1-4.72,1.49,5.32,5.32,0,0,1-4.34-4.05A5.2,5.2,0,0,1,11.6,12.5a5.6,5.6,0,0,0,1.51,6.13A5.63,5.63,0,0,0,19.2,20.29ZM3.79,19.38A5.18,5.18,0,0,1,2.32,14a5.3,5.3,0,0,1,4.59-4,5,5,0,0,1,4.58,1.61,5.55,5.55,0,0,0-6.32,1.69A5.46,5.46,0,0,0,3.79,19.38ZM12.23,12a5.11,5.11,0,0,0,3.66-5,5.75,5.75,0,0,0-3.18-6,5,5,0,0,1,4.42,2.3,5.21,5.21,0,0,1,.24,5.92A5.4,5.4,0,0,1,12.23,12ZM11.76,12a5.18,5.18,0,0,0-3.68,5.09,5.58,5.58,0,0,0,3.19,5.79c-1,.35-2.9-.46-4-1.68A5.51,5.51,0,0,1,11.76,12ZM23,12.63a5.07,5.07,0,0,1-2.35,4.52,5.23,5.23,0,0,1-5.91.2,5.24,5.24,0,0,1-2.67-4.77,5.51,5.51,0,0,0,5.45,3.33A5.52,5.52,0,0,0,23,12.63ZM1,11.23a5,5,0,0,1,2.49-4.5,5.23,5.23,0,0,1,5.81-.06,5.3,5.3,0,0,1,2.61,4.74A5.56,5.56,0,0,0,6.56,8.06,5.71,5.71,0,0,0,1,11.23Z"/>"#,
};

/// Exact Incord cut-gap `"INCORD"` wordmark SVG (`viewBox="-6 -6 709 112"`) from `IncordLogo.tsx`.
pub static INCORD_WORDMARK: Icon =
    Icon::svg("wm-incord-wordmark", include_str!("../assets/incord-wordmark.svg"));

// Clean aliases matching existing call sites -> exact Hugeicons glyphs
pub use hugeicons::ALERT_CIRCLE as ALERT_TRIANGLE;
pub use hugeicons::CIRCLE_HELP as HELP_CIRCLE;
pub use hugeicons::CURSOR_MAGIC_SELECTION as CURSOR_CLICK;
pub use hugeicons::FILE_SCRIPT as FILE_CODE;
pub use hugeicons::FOLD_VERTICAL as FOLD;
pub use hugeicons::GIT_COMPARE as SPLIT;
pub use hugeicons::GLOBE as COMPASS;
pub use hugeicons::IMAGE_PLUS as IMAGE;
pub use hugeicons::MINUS as MINIMIZE;
pub use hugeicons::REFRESH_CW as REFRESH;
pub use hugeicons::SLIDERS_HORIZONTAL as SLIDERS;
pub use hugeicons::SQUARE as MAXIMIZE;
pub use hugeicons::SQUARE as STOP_SQUARE;
pub use hugeicons::STICKY_NOTE as FILE_TEXT;
pub use hugeicons::UNFOLD_VERTICAL as UNFOLD;
pub use hugeicons::WHITEBOARD as LAYERS;
pub use hugeicons::X as CLOSE;

// Supplementary Watchman glyphs not in Hugeicons free set
pub static STAR_FILLED: Icon = Icon {
    name: "wm-star-filled",
    view: 24.0,
    body: r#"<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>"#,
};

pub static WAVES: Icon = Icon {
    name: "wm-waves",
    view: 24.0,
    body: r#"<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>"#,
};

pub static POWER: Icon = Icon {
    name: "wm-power",
    view: 24.0,
    body: r#"<path d="M18.36 6.64a9 9 0 1 1-12.73 0" fill="none" stroke="currentColor" stroke-width="2.0" stroke-linecap="round" stroke-linejoin="round"/><line x1="12" y1="2" x2="12" y2="11.5" stroke="currentColor" stroke-width="2.0" stroke-linecap="round"/>"#,
};

pub static SCAN_TEXT: Icon = Icon {
    name: "wm-scan-text",
    view: 24.0,
    body: r#"<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 9h10M7 13h8M7 17h5" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/>"#,
};

pub static SAVE: Icon = Icon {
    name: "wm-save",
    view: 24.0,
    body: r#"<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/><polyline points="17 21 17 13 7 13 7 21" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/><polyline points="7 3 7 8 15 8" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/>"#,
};

pub static CREDIT_CARD: Icon = Icon {
    name: "wm-credit-card",
    view: 24.0,
    body: r#"<rect x="2" y="5" width="20" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.75"/><line x1="2" y1="10" x2="22" y2="10" stroke="currentColor" stroke-width="1.75"/><line x1="6" y1="15" x2="10" y2="15" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/>"#,
};

/// Apple (iOS) brand mark for mobile device emulation controls.
pub static APPLE_LOGO: Icon = Icon {
    name: "wm-apple-logo",
    view: 24.0,
    body: r#"<path fill="currentColor" d="M16.36 12.64c-.02-2.16 1.76-3.2 1.84-3.25-1-1.47-2.57-1.67-3.13-1.69-1.33-.14-2.6.78-3.28.78-.68 0-1.72-.76-2.83-.74-1.45.02-2.8.85-3.55 2.15-1.52 2.63-.39 6.53 1.09 8.67.72 1.05 1.59 2.23 2.72 2.19 1.09-.04 1.51-.71 2.83-.71 1.32 0 1.7.71 2.85.69 1.18-.02 1.92-1.07 2.64-2.12.83-1.22 1.18-2.4 1.2-2.46-.03-.01-2.36-.91-2.38-3.51ZM14.2 6.26c.6-.73 1.01-1.75.9-2.76-.87.04-1.92.58-2.54 1.31-.55.64-1.04 1.67-.91 2.66.97.07 1.95-.49 2.55-1.21Z"/>"#,
};

/// Android robot brand mark for mobile device emulation controls.
pub static ANDROID_LOGO: Icon = Icon {
    name: "wm-android-logo",
    view: 24.0,
    body: r#"<path fill="currentColor" d="M16.61 9.08 18.18 6.36a.5.5 0 1 0-.87-.5l-1.6 2.77A9.4 9.4 0 0 0 12 7.86c-1.35 0-2.62.28-3.71.77L6.69 5.86a.5.5 0 1 0-.87.5l1.57 2.72C4.98 10.42 3.32 12.86 3.04 15.8h17.92c-.28-2.94-1.94-5.38-4.35-6.72ZM8.5 13.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm7 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/>"#,
};

// Exact Web3 chain & wallet brand marks from `CryptoPaymentsCard.tsx`
pub static CHAIN_BNB: Icon = Icon {
    name: "wm-chain-bnb",
    view: 24.0,
    body: r#"<path fill="currentColor" d="M12 2.5 7.4 7.1l1.8 1.8L12 6.1l2.8 2.8 1.8-1.8L12 2.5Zm-6.6 6.6L3.6 10.9 5.4 12.7 7.2 10.9 5.4 9.1Zm13.2 0-1.8 1.8 1.8 1.8 1.8-1.8-1.8-1.8ZM12 9.2 9.2 12 12 14.8 14.8 12 12 9.2Zm-2.8 5.9-1.8 1.8L12 21.5l4.6-4.6-1.8-1.8L12 17.9l-2.8-2.8Z"/>"#,
};

pub static CHAIN_ETH: Icon = Icon {
    name: "wm-chain-eth",
    view: 24.0,
    body: r#"<path fill="currentColor" d="M12 2 6.2 12.1 12 15.5l5.8-3.4L12 2Zm0 15L6.2 13.6 12 22l5.8-8.4L12 17Z"/>"#,
};

pub static CHAIN_POLYGON: Icon = Icon {
    name: "wm-chain-polygon",
    view: 24.0,
    body: r#"<path fill="currentColor" d="M16.4 8.2a1.3 1.3 0 0 0-1.3 0l-2.9 1.7-2 1.1-2.9 1.7a1.3 1.3 0 0 1-1.3 0L3.8 11.4a1.3 1.3 0 0 1-.6-1.1V7.7c0-.4.2-.9.6-1.1L6 5.3a1.3 1.3 0 0 1 1.3 0l2.2 1.3c.4.2.6.6.6 1.1v1.7l2-1.1V6.6c0-.4-.2-.9-.6-1.1L7.3 3.1a1.3 1.3 0 0 0-1.3 0L1.8 5.5a1.3 1.3 0 0 0-.6 1.1v4.8c0 .4.2.9.6 1.1L6 14.9a1.3 1.3 0 0 0 1.3 0l2.9-1.7 2-1.1 2.9-1.7a1.3 1.3 0 0 1 1.3 0l2.2 1.3c.4.2.6.6.6 1.1v2.6c0 .4-.2.9-.6 1.1l-2.2 1.3a1.3 1.3 0 0 1-1.3 0l-2.2-1.3a1.3 1.3 0 0 1-.6-1.1v-1.7l-2 1.1v1.7c0 .4.2.9.6 1.1l4.2 2.4a1.3 1.3 0 0 0 1.3 0l4.2-2.4c.4-.2.6-.6.6-1.1v-4.8c0-.4-.2-.9-.6-1.1l-4.2-2.4Z"/>"#,
};

pub static CHAIN_BASE: Icon = Icon {
    name: "wm-chain-base",
    view: 24.0,
    body: r#"<path fill="currentColor" d="M12 2.5A9.5 9.5 0 1 0 21.5 12h-9.7a.8.8 0 0 1 0-1.6h9.6A9.5 9.5 0 0 0 12 2.5Z"/>"#,
};

pub static WALLET_TRUST: Icon = Icon {
    name: "wm-wallet-trust",
    view: 24.0,
    body: r#"<path d="M12 3 4.5 6.2V12c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6.2L12 3Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>"#,
};

pub static WALLET_METAMASK: Icon = Icon {
    name: "wm-wallet-metamask",
    view: 24.0,
    body: r#"<path fill="currentColor" d="M20.5 3.5 13 9l1.4-3.3 6.1-2.2ZM3.5 3.5 10.9 9.1 9.6 5.7 3.5 3.5Zm14.2 12.2-2 3 4.2 1.2 1.2-4.1-3.4-.1ZM2.9 15.8l1.2 4.1 4.2-1.2-2-3-3.4.1Zm5.2-5.4L6.9 12.2l4.1.2-.1-4.5-2.8 2.5Zm7.8 0-2.9-2.6-.1 4.6 4.1-.2-1.1-1.8ZM8.3 18.7l2.5-1.2-2.2-1.7-.3 2.9Zm4.9-1.2 2.5 1.2-.3-2.9-2.2 1.7Z"/>"#,
};

pub static WALLET_CONNECT: Icon = Icon {
    name: "wm-wallet-connect",
    view: 24.0,
    body: r#"<path d="M6.5 9.5c3-3 8-3 11 0M9 12.2c1.7-1.7 4.3-1.7 6 0M11.2 14.8l.8.8.8-.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>"#,
};

// Search engine & site brand logos for Incord X Search Box icon dropdowns
pub static GOOGLE_LOGO: Icon = Icon {
    name: "wm-google-logo",
    view: 24.0,
    body: r#"<path fill="currentColor" d="M21.35 11.1h-9.18v2.92h5.27c-.23 1.44-1.69 4.22-5.27 4.22-3.17 0-5.76-2.63-5.76-5.87s2.59-5.87 5.76-5.87c1.81 0 3.02.77 3.71 1.44l2.53-2.44C16.78 3.98 14.68 3 12.17 3 7.1 3 3 7.1 3 12.17s4.1 9.17 9.17 9.17c5.29 0 8.8-3.72 8.8-8.95 0-.6-.06-1.06-.15-1.29Z"/>"#,
};

pub static DUCKDUCKGO_LOGO: Icon = Icon {
    name: "wm-duckduckgo-logo",
    view: 24.0,
    body: r#"<circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path fill="currentColor" d="M9.5 9.2a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4Zm5 0a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4ZM8.5 14.6c1.5-1.1 5.5-1.1 7 0 .4.3.2 1-.3 1.1-2 .5-4.4.5-6.4 0-.5-.1-.7-.8-.3-1.1Z"/>"#,
};

pub static BRAVE_LOGO: Icon = Icon {
    name: "wm-brave-logo",
    view: 24.0,
    body: r#"<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M12 2.5 4.8 5.4l-1 4.8 3.2 7.2L12 21.5l5-4.1 3.2-7.2-1-4.8L12 2.5Z"/><path fill="currentColor" d="m8.2 9.4 2.4 1-.6 2.1L12 13.8l2-1.3-.6-2.1 2.4-1-.8 4.4-3 2.3-3-2.3-.8-4.4Z"/>"#,
};

pub static BING_LOGO: Icon = Icon {
    name: "wm-bing-logo",
    view: 24.0,
    body: r#"<path fill="currentColor" d="M5.5 3.2v15.4l4.1 2.2 8.9-5.1v-4.2l-6.1-2.2 1.7 3.7 2.2.8-6.7 3.8V5.4L5.5 3.2Z"/>"#,
};

pub static REDDIT_LOGO: Icon = Icon {
    name: "wm-reddit-logo",
    view: 24.0,
    body: r#"<path fill="currentColor" d="M21 12.2a2.2 2.2 0 0 0-3.7-1.6c-1.4-.9-3.2-1.5-5.3-1.6l1.1-4.3 3.1.7a1.6 1.6 0 1 0 .2-1.1l-3.7-.8a.6.6 0 0 0-.7.4l-1.3 5.1c-2.1.1-4 .7-5.4 1.6a2.2 2.2 0 1 0-2.4 3.6c-.1.4-.1.7-.1 1.1 0 3.4 3.9 6.2 8.8 6.2s8.8-2.8 8.8-6.2c0-.4 0-.7-.1-1.1.8-.4 1.3-1.1 1.3-2Zm-12.5 1.4a1.3 1.3 0 1 1 2.6 0 1.3 1.3 0 0 1-2.6 0Zm6.9 3.6c-.9.9-2.4 1.2-3.4 1.2s-2.5-.3-3.4-1.2a.5.5 0 0 1 .7-.7c.6.6 1.7.8 2.7.8s2.1-.2 2.7-.8a.5.5 0 0 1 .7.7Zm-.2-2.3a1.3 1.3 0 1 1 0-2.6 1.3 1.3 0 0 1 0 2.6Z"/>"#,
};

// Exact Inbox provider SVG marks ported 1:1 from `InboxProviderMark.tsx`
pub static GITLAB_MARK: Icon = Icon {
    name: "wm-gitlab-mark",
    view: 50.0,
    body: r#"<path fill="currentColor" d="m49.014 19-.067-.18-6.784-17.696a1.792 1.792 0 0 0-3.389.182l-4.579 14.02H15.651l-4.58-14.02a1.795 1.795 0 0 0-3.388-.182l-6.78 17.7-.071.175A12.595 12.595 0 0 0 5.01 33.556l.026.02.057.044 10.32 7.734 5.12 3.87 3.11 2.351a2.102 2.102 0 0 0 2.535 0l3.11-2.352 5.12-3.869 10.394-7.779.029-.022a12.595 12.595 0 0 0 4.182-14.554Z"/>"#,
};

pub static ADO_MARK: Icon = Icon {
    name: "wm-ado-mark",
    view: 16.0,
    body: r#"<path fill="currentColor" d="M15 3.62172V12.1336L11.5 15L6.075 13.025V14.9825L3.00375 10.9713L11.955 11.6704V4.00624L15 3.62172ZM12.0163 4.04994L6.99375 1V3.00125L2.3825 4.35581L1 6.12984V10.1586L2.9775 11.0325V5.86767L12.0163 4.04994Z"/>"#,
};

pub static LINEAR_MARK: Icon = Icon {
    name: "wm-linear-mark",
    view: 100.0,
    body: r#"<path fill="currentColor" d="M1.22541 61.5228c-.2225-.9485.90748-1.5459 1.59638-.857L39.3342 97.1782c.6889.6889.0915 1.8189-.857 1.5964C20.0515 94.4522 5.54779 79.9485 1.22541 61.5228ZM.00189135 46.8891c-.01764375.2833.08887215.5599.28957165.7606L52.3503 99.7085c.2007.2007.4773.3075.7606.2896 2.3692-.1476 4.6938-.46 6.9624-.9259.7645-.157 1.0301-1.0963.4782-1.6481L2.57595 39.4485c-.55186-.5519-1.49117-.2863-1.648174.4782-.465915 2.2686-.77832 4.5932-.92588465 6.9624ZM4.21093 29.7054c-.16649.3738-.08169.8106.20765 1.1l64.77602 64.776c.2894.2894.7262.3742 1.1.2077 1.7861-.7956 3.5171-1.6927 5.1855-2.684.5521-.328.6373-1.0867.1832-1.5407L8.43566 24.3367c-.45409-.4541-1.21271-.3689-1.54074.1832-.99132 1.6684-1.88843 3.3994-2.68399 5.1855ZM12.6587 18.074c-.3701-.3701-.393-.9637-.0443-1.3541C21.7795 6.45931 35.1114 0 49.9519 0 77.5927 0 100 22.4073 100 50.0481c0 14.8405-6.4593 28.1724-16.7199 37.3375-.3903.3487-.984.3258-1.3542-.0443L12.6587 18.074Z"/>"#,
};

pub static JIRA_MARK: Icon = Icon {
    name: "wm-jira-mark",
    view: 24.0,
    body: r#"<path fill="currentColor" d="M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005Zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001ZM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z"/>"#,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_hugeicons_and_provider_svgs_have_valid_viewboxes() {
        assert!(INCORD_MARK.view_box().is_some());
        assert!(INCORD_WORDMARK.view_box().is_some());
        assert!(SAVE.view_box().is_some());
        assert!(GRIP_VERTICAL.view_box().is_some());
        assert!(SEARCH.view_box().is_some());
        assert!(GITHUB.view_box().is_some());
        assert!(X_LOGO.view_box().is_some());
        assert!(LINKEDIN.view_box().is_some());
        assert!(WWW.view_box().is_some());
        assert!(GOOGLE_LOGO.view_box().is_some());
        assert!(DUCKDUCKGO_LOGO.view_box().is_some());
        assert!(BRAVE_LOGO.view_box().is_some());
        assert!(BING_LOGO.view_box().is_some());
        assert!(REDDIT_LOGO.view_box().is_some());
        assert!(GITLAB_MARK.view_box().is_some());
        assert!(ADO_MARK.view_box().is_some());
        assert!(LINEAR_MARK.view_box().is_some());
        assert!(JIRA_MARK.view_box().is_some());
        for route in [
            "claude",
            "claudecode",
            "codex",
            "openai",
            "gemini",
            "antigravity",
            "copilot",
            "opencode",
            "cursor",
            "deepseek",
            "qwen",
            "alibaba",
            "openrouter",
            "zai",
            "grok",
            "xai",
            "groq",
            "mistral",
            "together",
            "perplexity",
            "nvidia",
            "ollama",
            "cohere",
            "fireworks",
            "huggingface",
            "meta",
            "minimax",
            "moonshot",
            "fal",
            "runware",
            "atlascloud",
            "hermes",
            "pi",
            "omp",
            "fx",
            "incode",
            "api",
        ] {
            let ic = resolve_provider(route);
            assert!(ic.view_box().is_some(), "missing/invalid viewBox for provider {route}");
        }
    }
}

//! `watchman-browser` — Pure-Rust, zero-WebView Watchman Browser engine.
//!
//! Combines Rune GPU `Pixels` live surface rendering with a real persistent Chromium CDP backend,
//! Watchman's 10-device emulation catalog, `design.js` Element Picker & Agent Page Tools, and
//! Incord X Search (Home, Human/AI JSON Results, and Finance MarketPanel).

#![forbid(unsafe_code)]

pub mod cdp;
pub mod design_js;
pub mod devices;
pub mod search;

pub use cdp::{
    BrowserPageElement, BrowserPageRead, BrowserTabClient, BrowserTabHandle, ConsoleEntry,
    ConsoleLog, MouseButton, MouseKind, NEEDS_APPROVAL, PickedElement, PickedElementDetail,
    PickedElementPair, PickedElementRect, PickedReact, PickedViewport, PickerState, TabLiveState,
    discover_chromium_bin,
};
// Re-export compact interactive-only DOM annotation script and parser for low-token browser grounding.
pub use design_js::{
    ANNOTATED_DOM_JS, AnnotatedDomItem, AnnotatedDomSnapshot, format_annotated_dom_compact,
    parse_annotated_dom_json,
};
pub use devices::{CATALOG as DEVICE_CATALOG, Device, DeviceView, find_device};
pub use search::{
    COMING_SOON_LINE, DEFAULT_CATEGORY, DEFAULT_SEARCH_URL, ERASE_MS, HOLD_MS, MacdSeries,
    MarketData, NavigationTarget, PAGE_SIZE, PricePoint, QuestionAnswer, ResultComment, ResultKind,
    SEARCH_CATEGORIES, SEARCH_ENGINES, SEARCH_OPERATOR_CHIPS, SearchAnswer, SearchCategory,
    SearchEngine, Sentiment, SocialComment, SocialPost, SocialResult, SocialSite, TOP_COMMENTS,
    TYPE_MS, WebResult, category_by_id, category_color_rgb, category_scope_hint, demo_market,
    demo_results, display_host_path, ema, expand_search_query, extract_site_name, is_local_page,
    looks_like_address, macd, normalize_address, resolve_input, rsi, run_incord_search,
    search_address, search_address_for_engine, top_comments, typed_at,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_catalog_matches_watchman_specs() {
        assert_eq!(DEVICE_CATALOG.len(), 10);
        let first_tablet = DEVICE_CATALOG.iter().position(|d| d.kind == "tablet").unwrap();
        assert!(DEVICE_CATALOG[..first_tablet].iter().all(|d| d.kind == "phone"));
        assert!(DEVICE_CATALOG[first_tablet..].iter().all(|d| d.kind == "tablet"));
        assert!(DEVICE_CATALOG.iter().any(|d| d.platform == "ios" && d.kind == "phone"));
        assert!(DEVICE_CATALOG.iter().any(|d| d.platform == "android" && d.kind == "phone"));
        assert_eq!(DeviceView::ipad().turned(), DeviceView::ipad_landscape());
        assert_eq!(DeviceView::ipad_landscape().turned(), DeviceView::ipad());
        assert!(DeviceView::phone().is_ios());
        assert!(DeviceView::android_phone().is_android());
        let (pw, ph, _, _, _) = DeviceView::from_id("galaxy-s24", false).emulation().unwrap();
        assert_eq!((pw, ph), (360, 780));
        let (lw, lh, _, _, _) = DeviceView::from_id("galaxy-s24", true).emulation().unwrap();
        assert_eq!((lw, lh), (780, 360));
    }

    #[test]
    fn looks_like_address_and_resolve_input_match_search_home() {
        assert!(looks_like_address("https://example.com"));
        assert!(looks_like_address("localhost:5173"));
        assert!(looks_like_address("127.0.0.1:8080/api"));
        assert!(looks_like_address("docs.rs/serde"));
        assert!(!looks_like_address("how to use rust"));
        assert!(!looks_like_address("nvidia"));
        assert!(!looks_like_address("site:github.com"));
        assert!(!looks_like_address("business:openai"));
        assert!(!looks_like_address("filetype:pdf"));
        assert_eq!(
            expand_search_query("site:github.com rune", "business"),
            "site:github.com rune"
        );
        assert!(
            expand_search_query("business:openai", "general").contains("site:crunchbase.com")
        );
        assert!(
            search_address("nvidia", "finance").starts_with("https://www.google.com/search?q=")
        );
        assert_eq!(
            resolve_input("localhost:5173", "general"),
            Some(NavigationTarget::Address("http://localhost:5173".into()))
        );
        assert_eq!(
            resolve_input("nvidia stock", "finance"),
            Some(NavigationTarget::Search {
                query: "nvidia stock".into(),
                category: "finance".into(),
            })
        );
    }

    #[test]
    fn hover_typing_animation_cycles_topics() {
        let topics = SEARCH_CATEGORIES[0].topics;
        assert_eq!(typed_at(topics, 0), "P");
        assert_eq!(typed_at(topics, TYPE_MS * 6), "People");
        assert_eq!(typed_at(topics, TYPE_MS * 6 + HOLD_MS - 1), "People");
    }

    #[test]
    fn finance_indicators_rsi_and_macd_are_accurate() {
        let market = demo_market("NVIDIA");
        assert_eq!(market.symbol, "NVDA");
        assert_eq!(market.prices.len(), 120);
        assert!(market.rsi[13].is_none());
        let r14 = market.rsi[14].expect("RSI(14) present at index 14");
        assert!((0.0..=100.0).contains(&r14));
        assert_eq!(market.macd.histogram.len(), 120);
        assert_eq!(market.sentiment.word(), "Bullish");
    }

    #[test]
    fn local_page_eval_guard_blocks_external_origins() {
        assert!(is_local_page("http://localhost:5173/app", None));
        assert!(is_local_page("http://127.0.0.1:3000", None));
        assert!(!is_local_page("https://mail.google.com/mail", None));
        assert!(is_local_page(
            "https://dev.myapp.local:8443/page",
            Some("https://dev.myapp.local:8443")
        ));
    }

    #[test]
    fn top_comments_sorts_by_likes_descending() {
        let comments = vec![
            SocialComment { author: "a".into(), text: "low".into(), likes: Some(5) },
            SocialComment { author: "b".into(), text: "top".into(), likes: Some(402) },
            SocialComment { author: "c".into(), text: "none".into(), likes: None },
            SocialComment { author: "d".into(), text: "mid".into(), likes: Some(212) },
        ];
        let top = top_comments(&comments, TOP_COMMENTS);
        assert_eq!(top.len(), 3);
        assert_eq!(top[0].author, "b");
        assert_eq!(top[1].author, "d");
        assert_eq!(top[2].author, "a");
    }

    /// Verifies compact annotated DOM JSON parsing and `[id] role "label"` formatting.
    ///
    /// Topic: tests
    #[test]
    fn annotated_dom_compaction_assigns_numeric_ids_and_formats_compact_lines() {
        assert!(ANNOTATED_DOM_JS.contains("querySelectorAll"));
        let raw = r#"{"url":"http://localhost:5173","title":"App","items":[{"id":1,"tag":"button","role":"","label":"Deploy","href":""},{"id":2,"tag":"a","role":"link","label":"Docs","href":"/docs"}]}"#;
        let snap = parse_annotated_dom_json(raw).expect("valid annotated DOM snapshot");
        assert_eq!(snap.items.len(), 2);
        let compact = format_annotated_dom_compact(&snap);
        assert!(compact.contains("[1] button \"Deploy\""));
        assert!(compact.contains("[2] link \"Docs\" -> /docs"));
        assert!(compact.len() < raw.len());
    }

    #[test]
    #[ignore]
    fn live_chromium_cdp_opens_page_and_renders_frame() {
        let bin = discover_chromium_bin().expect("chromium binary must exist");
        eprintln!("Using chromium: {}", bin.display());
        let handle = BrowserTabHandle::open(
            "https://example.com".into(),
            960,
            640,
            DeviceView::Desktop,
            std::sync::Arc::new(|| {}),
        )
        .expect("open chromium tab");
        let start = std::time::Instant::now();
        while start.elapsed() < std::time::Duration::from_secs(10) {
            let st = handle.snapshot();
            if st.has_frame {
                eprintln!(
                    "LIVE FRAME OK: {}x{} url={} title={}",
                    st.frame_width, st.frame_height, st.url, st.title
                );
                assert!(st.frame_width > 0 && st.frame_height > 0);
                return;
            }
            if let Some(err) = st.error {
                panic!("CDP tab error: {err}");
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        panic!("Timed out waiting for live frame: {:?}", handle.snapshot());
    }
}

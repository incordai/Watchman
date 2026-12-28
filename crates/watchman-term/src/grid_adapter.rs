//! Dirty-row cached adapter from `alacritty_terminal`'s `RenderableContent` to Rune `Rc<GridRow>`.
//!
//! Unchanged rows reuse the exact same `Rc<GridRow>` pointer so Rune skips re-shaping them.
//! Default terminal background is **transparent** so Windows 11 Acrylic liquid glass shows through.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::rc::Rc;

use alacritty_terminal::grid::Indexed;
use alacritty_terminal::index::Point;
use alacritty_terminal::selection::SelectionRange;
use alacritty_terminal::term::cell::{Cell, Flags};
use alacritty_terminal::term::color::Colors as TermColors;
use alacritty_terminal::term::{RenderableContent, TermMode, point_to_viewport};
use alacritty_terminal::vte::ansi::{Color as AnsiColor, CursorShape, NamedColor, Rgb};
use rune::{Color, DecorationStyle, GridRow, Link, Span, TextDecoration, TextStyle};

use crate::links::{LinkKind, detect_links_in_row};

/// Highlight span on one visible viewport row (for find-in-terminal matches).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct SearchHighlight {
    pub row: u16,
    pub start_col: u16,
    pub end_col: u16,
    pub active: bool,
}

/// Theme palette synced with `WatchmanTheme` (Dark / Light).
#[derive(Clone, Copy, Debug)]
pub struct TerminalPalette {
    pub dark: bool,
    pub fg: Color,
    pub bg_rgb: Rgb,
    pub cursor: Color,
    pub selection_bg: Color,
    pub ansi: [Rgb; 16],
}

impl TerminalPalette {
    pub fn dark(fg: Color, cursor: Color, selection_bg: Color) -> Self {
        Self {
            dark: true,
            fg,
            bg_rgb: Rgb { r: 16, g: 18, b: 24 },
            cursor,
            selection_bg,
            ansi: [
                Rgb { r: 30, g: 32, b: 40 },   // black
                Rgb { r: 235, g: 95, b: 105 }, // red
                Rgb { r: 120, g: 205, b: 140 },// green
                Rgb { r: 238, g: 194, b: 106 },// yellow
                Rgb { r: 108, g: 168, b: 245 },// blue
                Rgb { r: 192, g: 138, b: 245 },// magenta
                Rgb { r: 96, g: 205, b: 218 }, // cyan
                Rgb { r: 205, g: 210, b: 222 },// white
                Rgb { r: 104, g: 112, b: 130 },// bright black
                Rgb { r: 250, g: 122, b: 132 },// bright red
                Rgb { r: 146, g: 226, b: 164 },// bright green
                Rgb { r: 250, g: 214, b: 132 },// bright yellow
                Rgb { r: 138, g: 192, b: 255 },// bright blue
                Rgb { r: 214, g: 164, b: 255 },// bright magenta
                Rgb { r: 128, g: 226, b: 236 },// bright cyan
                Rgb { r: 242, g: 245, b: 250 },// bright white
            ],
        }
    }

    pub fn light(fg: Color, cursor: Color, selection_bg: Color) -> Self {
        Self {
            dark: false,
            fg,
            bg_rgb: Rgb { r: 248, g: 249, b: 252 },
            cursor,
            selection_bg,
            ansi: [
                Rgb { r: 36, g: 41, b: 52 },   // black
                Rgb { r: 192, g: 48, b: 60 },  // red
                Rgb { r: 32, g: 128, b: 64 },  // green
                Rgb { r: 162, g: 110, b: 12 }, // yellow
                Rgb { r: 32, g: 102, b: 196 }, // blue
                Rgb { r: 132, g: 62, b: 186 }, // magenta
                Rgb { r: 16, g: 126, b: 144 }, // cyan
                Rgb { r: 190, g: 196, b: 208 },// white
                Rgb { r: 96, g: 104, b: 120 }, // bright black
                Rgb { r: 218, g: 62, b: 74 },  // bright red
                Rgb { r: 44, g: 152, b: 78 },  // bright green
                Rgb { r: 188, g: 132, b: 20 }, // bright yellow
                Rgb { r: 48, g: 122, b: 220 }, // bright blue
                Rgb { r: 156, g: 82, b: 212 }, // bright magenta
                Rgb { r: 24, g: 148, b: 168 }, // bright cyan
                Rgb { r: 24, g: 28, b: 36 },   // bright white
            ],
        }
    }

    pub fn color_to_rgb(&self, color: AnsiColor, colors: &TermColors, _is_fg: bool) -> Rgb {
        match color {
            AnsiColor::Spec(rgb) => rgb,
            AnsiColor::Indexed(idx) => {
                if let Some(rgb) = colors[idx as usize] {
                    rgb
                } else {
                    self.indexed_rgb(idx)
                }
            }
            AnsiColor::Named(named) => {
                if let Some(rgb) = colors[named] {
                    rgb
                } else {
                    match named {
                        NamedColor::Foreground
                        | NamedColor::BrightForeground
                        | NamedColor::DimForeground => color_to_rgb(self.fg),
                        NamedColor::Background => self.bg_rgb,
                        NamedColor::Cursor => color_to_rgb(self.cursor),
                        NamedColor::Black => self.ansi[0],
                        NamedColor::Red => self.ansi[1],
                        NamedColor::Green => self.ansi[2],
                        NamedColor::Yellow => self.ansi[3],
                        NamedColor::Blue => self.ansi[4],
                        NamedColor::Magenta => self.ansi[5],
                        NamedColor::Cyan => self.ansi[6],
                        NamedColor::White => self.ansi[7],
                        NamedColor::BrightBlack => self.ansi[8],
                        NamedColor::BrightRed => self.ansi[9],
                        NamedColor::BrightGreen => self.ansi[10],
                        NamedColor::BrightYellow => self.ansi[11],
                        NamedColor::BrightBlue => self.ansi[12],
                        NamedColor::BrightMagenta => self.ansi[13],
                        NamedColor::BrightCyan => self.ansi[14],
                        NamedColor::BrightWhite => self.ansi[15],
                        NamedColor::DimBlack => dim_rgb(self.ansi[0]),
                        NamedColor::DimRed => dim_rgb(self.ansi[1]),
                        NamedColor::DimGreen => dim_rgb(self.ansi[2]),
                        NamedColor::DimYellow => dim_rgb(self.ansi[3]),
                        NamedColor::DimBlue => dim_rgb(self.ansi[4]),
                        NamedColor::DimMagenta => dim_rgb(self.ansi[5]),
                        NamedColor::DimCyan => dim_rgb(self.ansi[6]),
                        NamedColor::DimWhite => dim_rgb(self.ansi[7]),
                    }
                }
            }
        }
    }

    fn indexed_rgb(&self, idx: u8) -> Rgb {
        if idx < 16 {
            return self.ansi[idx as usize];
        }
        if idx < 232 {
            let n = idx - 16;
            let r = n / 36;
            let g = (n % 36) / 6;
            let b = n % 6;
            let c = |v: u8| if v == 0 { 0 } else { 55 + v * 40 };
            return Rgb { r: c(r), g: c(g), b: c(b) };
        }
        let v = 8 + (idx - 232) * 10;
        Rgb { r: v, g: v, b: v }
    }

    fn palette_fingerprint(&self) -> u64 {
        let mut h = DefaultHasher::new();
        self.dark.hash(&mut h);
        let fg = color_to_rgb(self.fg);
        let cur = color_to_rgb(self.cursor);
        let sel = color_to_rgb(self.selection_bg);
        (fg.r, fg.g, fg.b).hash(&mut h);
        (self.bg_rgb.r, self.bg_rgb.g, self.bg_rgb.b).hash(&mut h);
        (cur.r, cur.g, cur.b).hash(&mut h);
        (sel.r, sel.g, sel.b, (self.selection_bg.a * 255.0) as u8).hash(&mut h);
        h.finish()
    }
}

fn srgb_encode(c: f32) -> u8 {
    let clamped = c.clamp(0.0, 1.0);
    let s = if clamped <= 0.003_130_8 {
        clamped * 12.92
    } else {
        1.055 * clamped.powf(1.0 / 2.4) - 0.055
    };
    (s * 255.0).round().clamp(0.0, 255.0) as u8
}

pub(crate) fn color_to_rgb(c: Color) -> Rgb {
    Rgb {
        r: srgb_encode(c.r),
        g: srgb_encode(c.g),
        b: srgb_encode(c.b),
    }
}

fn dim_rgb(c: Rgb) -> Rgb {
    Rgb {
        r: ((c.r as u16) * 2 / 3) as u8,
        g: ((c.g as u16) * 2 / 3) as u8,
        b: ((c.b as u16) * 2 / 3) as u8,
    }
}

fn rgb_color(c: Rgb) -> Color {
    Color::srgb_u8(c.r, c.g, c.b)
}

fn is_default_bg(bg: AnsiColor) -> bool {
    matches!(bg, AnsiColor::Named(NamedColor::Background))
}

#[derive(Clone)]
struct CachedRow {
    hash: u64,
    row: Rc<GridRow>,
}

/// Converted terminal frame handed to `rune::grid()`.
pub struct RenderedGrid {
    pub cols: u16,
    pub rows: Vec<Rc<GridRow>>,
    pub caret: Option<(u16, u16)>,
    pub caret_color: Color,
    pub mode: TermMode,
    pub display_offset: usize,
}

/// Maintains per-row `Rc<GridRow>` caches across frames.
#[derive(Default)]
pub struct GridAdapter {
    cache: Vec<Option<CachedRow>>,
    last_key: u64,
}

impl GridAdapter {
    pub fn render(
        &mut self,
        content: RenderableContent<'_>,
        cols: u16,
        screen_lines: u16,
        font_size: f32,
        cell_h: f32,
        palette: &TerminalPalette,
    ) -> RenderedGrid {
        self.render_with_highlights(content, cols, screen_lines, font_size, cell_h, palette, &[])
    }

    #[allow(clippy::too_many_arguments)]
    pub fn render_with_highlights(
        &mut self,
        content: RenderableContent<'_>,
        cols: u16,
        screen_lines: u16,
        font_size: f32,
        cell_h: f32,
        palette: &TerminalPalette,
        highlights: &[SearchHighlight],
    ) -> RenderedGrid {
        let base_style = TextStyle::new(font_size, 400.0).mono().lh(cell_h);
        let style_key = {
            let mut h = DefaultHasher::new();
            cols.hash(&mut h);
            screen_lines.hash(&mut h);
            font_size.to_bits().hash(&mut h);
            cell_h.to_bits().hash(&mut h);
            palette.palette_fingerprint().hash(&mut h);
            h.finish()
        };
        if self.last_key != style_key || self.cache.len() != screen_lines as usize {
            self.cache = vec![None; screen_lines as usize];
            self.last_key = style_key;
        }

        let display_offset = content.display_offset;
        let selection = content.selection;
        let colors = content.colors;
        let cursor_shape = content.cursor.shape;

        let mut row_cells: Vec<Vec<(u16, Cell, bool)>> = vec![Vec::new(); screen_lines as usize];
        for indexed in content.display_iter {
            let vp_line = indexed.point.line.0 + display_offset as i32;
            if vp_line < 0 || vp_line >= screen_lines as i32 {
                continue;
            }
            let col = indexed.point.column.0;
            if col >= cols as usize {
                continue;
            }
            let selected = selection
                .as_ref()
                .is_some_and(|sel| sel.contains_cell(&indexed, indexed.point, cursor_shape));
            row_cells[vp_line as usize].push((col as u16, indexed.cell.clone(), selected));
        }

        let mut out_rows = Vec::with_capacity(screen_lines as usize);
        for (r_idx, cells) in row_cells.iter().enumerate() {
            let row_hl: Vec<SearchHighlight> = highlights
                .iter()
                .copied()
                .filter(|h| h.row as usize == r_idx)
                .collect();
            let hash = hash_row(style_key, cells, &row_hl, colors, palette);
            if let Some(entry) = &self.cache[r_idx]
                && entry.hash == hash
            {
                out_rows.push(Rc::clone(&entry.row));
                continue;
            }
            let row = Rc::new(build_row(cells, cols, base_style, &row_hl, colors, palette));
            self.cache[r_idx] = Some(CachedRow {
                hash,
                row: Rc::clone(&row),
            });
            out_rows.push(row);
        }

        let caret = if cursor_shape == CursorShape::Hidden {
            None
        } else {
            point_to_viewport(display_offset, content.cursor.point)
                .filter(|p| p.line < screen_lines as usize && p.column.0 < cols as usize)
                .map(|p| (p.column.0 as u16, p.line as u16))
        };

        RenderedGrid {
            cols,
            rows: out_rows,
            caret,
            caret_color: palette.cursor,
            mode: content.mode,
            display_offset,
        }
    }

    pub fn invalidate(&mut self) {
        self.cache.clear();
        self.last_key = 0;
    }
}

fn hash_row(
    style_key: u64,
    cells: &[(u16, Cell, bool)],
    highlights: &[SearchHighlight],
    colors: &TermColors,
    palette: &TerminalPalette,
) -> u64 {
    let mut h = DefaultHasher::new();
    style_key.hash(&mut h);
    highlights.hash(&mut h);
    cells.len().hash(&mut h);
    for (col, cell, sel) in cells {
        col.hash(&mut h);
        cell.c.hash(&mut h);
        cell.flags.bits().hash(&mut h);
        sel.hash(&mut h);
        let fg = palette.color_to_rgb(cell.fg, colors, true);
        (fg.r, fg.g, fg.b).hash(&mut h);
        if !is_default_bg(cell.bg) {
            let bg = palette.color_to_rgb(cell.bg, colors, false);
            (1u8, bg.r, bg.g, bg.b).hash(&mut h);
        } else {
            0u8.hash(&mut h);
        }
        if let Some(zw) = cell.zerowidth() {
            zw.hash(&mut h);
        }
        if let Some(uc) = cell.underline_color() {
            let ur = palette.color_to_rgb(uc, colors, true);
            (ur.r, ur.g, ur.b).hash(&mut h);
        }
    }
    h.finish()
}

fn resolve_cell_colors(
    cell: &Cell,
    selected: bool,
    colors: &TermColors,
    palette: &TerminalPalette,
) -> (Color, Option<Color>) {
    let mut fg_rgb = palette.color_to_rgb(cell.fg, colors, true);
    let mut bg_opt = if is_default_bg(cell.bg) {
        None
    } else {
        Some(palette.color_to_rgb(cell.bg, colors, false))
    };

    if cell.flags.contains(Flags::DIM) {
        fg_rgb = dim_rgb(fg_rgb);
    }
    if cell.flags.contains(Flags::INVERSE) {
        let old_fg = fg_rgb;
        fg_rgb = bg_opt.unwrap_or(palette.bg_rgb);
        bg_opt = Some(old_fg);
    }

    let fg = if cell.flags.contains(Flags::HIDDEN) {
        Color::TRANSPARENT
    } else {
        rgb_color(fg_rgb)
    };
    let bg = if selected {
        Some(palette.selection_bg)
    } else {
        bg_opt.map(rgb_color)
    };
    (fg, bg)
}

fn build_row(
    cells: &[(u16, Cell, bool)],
    cols: u16,
    base_style: TextStyle,
    highlights: &[SearchHighlight],
    colors: &TermColors,
    palette: &TerminalPalette,
) -> GridRow {
    let mut slots: Vec<Option<(&Cell, bool)>> = vec![None; cols as usize];
    let mut wraps = false;
    let mut wrap_spacer = false;

    for (col, cell, sel) in cells {
        let idx = *col as usize;
        if idx < slots.len() {
            if idx + 1 == slots.len() && cell.flags.contains(Flags::WRAPLINE) {
                wraps = true;
            }
            if idx + 1 == slots.len() && cell.flags.contains(Flags::LEADING_WIDE_CHAR_SPACER) {
                wrap_spacer = true;
            }
            slots[idx] = Some((cell, *sel));
        }
    }

    let mut narrow = String::with_capacity(cols as usize);
    let mut spans: Vec<Span> = Vec::new();
    let mut decorations: Vec<TextDecoration> = Vec::new();
    let mut fills: Vec<(u16, u16, Color)> = Vec::new();
    let mut pinned: Vec<(u16, u16, String, TextStyle, Color)> = Vec::new();

    for (col, slot) in slots.iter().enumerate() {
        let Some((cell, sel)) = *slot else {
            narrow.push(' ');
            continue;
        };

        let (fg, bg) = resolve_cell_colors(cell, sel, colors, palette);
        if let Some(bg_color) = bg {
            let col_u16 = col as u16;
            if let Some(last) = fills.last_mut()
                && last.1 == col_u16
                && last.2 == bg_color
            {
                last.1 = col_u16 + 1;
            } else {
                fills.push((col_u16, col_u16 + 1, bg_color));
            }
        }

        if cell.flags.contains(Flags::WIDE_CHAR_SPACER)
            || cell.flags.contains(Flags::LEADING_WIDE_CHAR_SPACER)
        {
            narrow.push(' ');
            continue;
        }

        let bold = cell.flags.contains(Flags::BOLD);
        let italic = cell.flags.contains(Flags::ITALIC);
        let wide = cell.flags.contains(Flags::WIDE_CHAR);
        let has_zw = cell.zerowidth().is_some_and(|z| !z.is_empty());

        if wide || has_zw {
            let mut txt = String::with_capacity(8);
            txt.push(cell.c);
            if let Some(zw) = cell.zerowidth() {
                for &z in zw {
                    txt.push(z);
                }
            }
            let mut st = base_style;
            if bold {
                st.weight = 700.0;
            }
            if italic {
                st.italic = true;
            }
            pinned.push((col as u16, if wide { 2 } else { 1 }, txt, st, fg));
            narrow.push(' ');
            continue;
        }

        let ch = if cell.c == '\0' { ' ' } else { cell.c };
        let b_start = narrow.len();
        narrow.push(ch);
        let b_end = narrow.len();

        let is_plain_fg = fg == palette.fg && !bold && !italic;
        if !is_plain_fg {
            let mut sp = Span::new(b_start, b_end).color(fg);
            if bold {
                sp = sp.weight(700.0);
            }
            if italic {
                sp = sp.italic();
            }
            if let Some(prev) = spans.last_mut()
                && prev.end as usize == b_start
                && prev.color == sp.color
                && prev.weight == sp.weight
                && prev.italic == sp.italic
            {
                prev.end = b_end as u32;
            } else {
                spans.push(sp);
            }
        }

        let ul_style = if cell.flags.contains(Flags::UNDERCURL) {
            Some(DecorationStyle::Wavy)
        } else if cell.flags.contains(Flags::DOUBLE_UNDERLINE) {
            Some(DecorationStyle::Double)
        } else if cell.flags.contains(Flags::DOTTED_UNDERLINE) {
            Some(DecorationStyle::Dotted)
        } else if cell.flags.contains(Flags::DASHED_UNDERLINE) {
            Some(DecorationStyle::Dashed)
        } else if cell.flags.contains(Flags::UNDERLINE) {
            Some(DecorationStyle::Solid)
        } else {
            None
        };

        if let Some(st) = ul_style {
            let uc = cell
                .underline_color()
                .map(|c| rgb_color(palette.color_to_rgb(c, colors, true)))
                .unwrap_or(fg);
            decorations.push(TextDecoration::underline(b_start..b_end).style(st).color(uc));
        }
        if cell.flags.contains(Flags::STRIKEOUT) {
            decorations.push(TextDecoration::strikethrough(b_start..b_end).color(fg));
        }
    }

    let link_spans = detect_links_in_row(&narrow);
    let byte_offsets: Vec<usize> = narrow.char_indices().map(|(i, _)| i).collect();
    let total_bytes = narrow.len();
    let mut links = Vec::new();
    for lk in link_spans {
        let b_start = byte_offsets.get(lk.start_col as usize).copied().unwrap_or(total_bytes);
        let b_end = byte_offsets.get(lk.end_col as usize).copied().unwrap_or(total_bytes);
        if b_end <= b_start {
            continue;
        }
        decorations.push(
            TextDecoration::underline(b_start..b_end)
                .style(DecorationStyle::Dotted)
                .color(palette.fg.alpha(0.42)),
        );
        match lk.kind {
            LinkKind::Url(url) => {
                links.push(Link::new(b_start..b_end, url.clone()).href(url));
            }
            LinkKind::FilePath { path, .. } => {
                links.push(Link::new(b_start..b_end, path));
            }
        }
    }

    let mut row = GridRow::new(narrow, spans, base_style)
        .color(palette.fg)
        .byte_order(true);
    if wraps {
        row = row.wraps(true);
    }
    if wrap_spacer {
        row = row.wrap_spacer();
    }
    for (s, e, color) in fills {
        row = row.fill(s, e, color);
    }
    for hl in highlights {
        let bg = if hl.active {
            Color::srgba_u8(251, 191, 36, 130)
        } else {
            Color::srgba_u8(251, 191, 36, 62)
        };
        row = row.fill(hl.start_col, hl.end_col.min(cols), bg);
    }
    for (col, w, txt, st, fg) in pinned {
        row = row.cell(col, w, txt, st, fg);
    }
    if !decorations.is_empty() {
        row = row.text_decorations(decorations);
    }
    for link in links {
        row = row.link(link);
    }
    row
}

/// Utility helper for tests / selection checks using `Indexed`.
#[allow(dead_code)]
fn _check_indexed(_: &Indexed<&Cell>, _: Point, _: Option<SelectionRange>) {}

#[cfg(test)]
mod tests {
    use super::*;
    use alacritty_terminal::event::VoidListener;
    use alacritty_terminal::term::test::TermSize;
    use alacritty_terminal::term::{Config, Term};
    use alacritty_terminal::vte::ansi::Processor;

    #[test]
    fn dirty_row_cache_reuses_unchanged_rows_and_transparent_bg() {
        let mut term = Term::new(Config::default(), &TermSize::new(20, 4), VoidListener);
        let mut parser: Processor = Processor::new();
        parser.advance(&mut term, b"hello\r\n\x1b[32mgreen\x1b[0m\r\n\xe6\xbc\xa2wide");
        let pal = TerminalPalette::dark(
            Color::WHITE,
            Color::WHITE,
            Color::srgba_u8(76, 128, 230, 90),
        );
        let mut adapter = GridAdapter::default();
        let g1 = adapter.render(term.renderable_content(), 20, 4, 13.0, 18.0, &pal);
        assert_eq!(g1.rows.len(), 4);
        assert_eq!(g1.rows[0].fill_count(), 0); // default bg stays transparent for Acrylic!
        assert!(g1.rows[2].cell_count() >= 1); // CJK wide char pinned!

        // Re-render unchanged screen: Rc pointers must match exactly!
        let g2 = adapter.render(term.renderable_content(), 20, 4, 13.0, 18.0, &pal);
        assert!(Rc::ptr_eq(&g1.rows[0], &g2.rows[0]));
        assert!(Rc::ptr_eq(&g1.rows[1], &g2.rows[1]));
        assert!(Rc::ptr_eq(&g1.rows[2], &g2.rows[2]));

        // Mutate line 1 only: line 0 stays cached!
        parser.advance(&mut term, b"\x1b[2;1Hchanged!");
        let g3 = adapter.render(term.renderable_content(), 20, 4, 13.0, 18.0, &pal);
        assert!(Rc::ptr_eq(&g1.rows[0], &g3.rows[0]));
        assert!(!Rc::ptr_eq(&g1.rows[1], &g3.rows[1]));
    }

    /// Regression test verifying VT ANSI parsing + Rune GridAdapter rendering stays fast
    /// on a 200 KB mixed SGR + UTF-8 burst and preserves dirty-row cache reuse.
    ///
    /// Topic: tests
    #[test]
    fn vt_parser_and_grid_adapter_throughput_stays_fast_and_lossless() {
        let mut term = Term::new(Config::default(), &TermSize::new(120, 40), VoidListener);
        let mut parser: Processor = Processor::new();
        let pal = TerminalPalette::dark(
            Color::WHITE,
            Color::WHITE,
            Color::srgba_u8(76, 128, 230, 90),
        );
        let mut adapter = GridAdapter::default();
        // Use UTF-8 byte escape for the em-dash so the byte literal stays valid Rust.
        let chunk = b"\x1b[36m[INFO]\x1b[0m compiled crate \x1b[1;32mwatchman-ui\x1b[0m in 12ms \xE2\x80\x94 ok\r\n";
        let mut payload = Vec::with_capacity(chunk.len() * 3200);
        for _ in 0..3200 {
            payload.extend_from_slice(chunk);
        }
        let t0 = std::time::Instant::now();
        parser.advance(&mut term, &payload);
        let g1 = adapter.render(term.renderable_content(), 120, 40, 13.0, 18.0, &pal);
        let g2 = adapter.render(term.renderable_content(), 120, 40, 13.0, 18.0, &pal);
        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        assert!(payload.len() >= 180_000);
        assert_eq!(g1.rows.len(), 40);
        assert!(Rc::ptr_eq(&g1.rows[0], &g2.rows[0]));
        assert!(
            elapsed_ms < 2500.0,
            "VT 200KB parse + grid render exceeded ceiling: {elapsed_ms:.1}ms"
        );
    }
}

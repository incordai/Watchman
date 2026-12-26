//! Structured visual extractors for UMA Activity Cards (`chatCardsData.ts` 1:1 port):
//! - `extract_radar_charts_from_card`: `meta.charts` + bullet-line & prose market fallback
//!   (`"S&P 500 is at 7318 (down 0.4%), Gold Feb 27 is at 3602 (down 0.1%), Crude Oil Feb 27 is at 84 (down 0.6%)"`)
//! - `extract_weather_from_card`: `meta.weather` + prose weather fallback (`"Weather in Santa Rosa: 27°C (Drizzle, high 27°C / low 26°C, humidity 85%)"`)
//!   with guaranteed 6-point 18h hourly forecast normalization
//! - `extract_news_from_card`: `meta.news`/`signals`/`x_trends`/`headlines` + newline/pipe-delimited prose fallback
//! - `extract_docs_from_card`: `meta.docs`/`documents`/`filings`

#![deny(unsafe_code)]

use std::collections::HashSet;

use serde_json::Value;

use super::personal_chat::{
    ActivityCardRecord, AiOutlookInfo, DocItemData, LiveWeatherHourPoint, LiveWeatherInfo,
    NewsItemData, RadarAssetData,
};

fn s_field(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    String::new()
}

fn f_field(v: &Value, keys: &[&str]) -> Option<f32> {
    for k in keys {
        if let Some(val) = v.get(*k) {
            if let Some(n) = val.as_f64() {
                return Some(n as f32);
            }
            if let Some(s) = val.as_str() {
                let cleaned: String = s
                    .chars()
                    .filter(|c| c.is_ascii_digit() || matches!(c, '.' | '-' | '+'))
                    .collect();
                if let Ok(n) = cleaned.parse::<f32>() {
                    return Some(n);
                }
            }
        }
    }
    None
}

fn parse_leading_f32(s: &str) -> Option<f32> {
    let trimmed = s.trim_start();
    let mut buf = String::new();
    for (idx, ch) in trimmed.char_indices() {
        if ch.is_ascii_digit() || (idx == 0 && matches!(ch, '-' | '+')) || ch == '.' {
            buf.push(ch);
        } else if ch == ',' && !buf.is_empty() {
            continue;
        } else {
            break;
        }
    }
    if buf.is_empty() || buf == "-" || buf == "+" || buf == "." {
        return None;
    }
    buf.parse::<f32>().ok()
}

// ── Weather Normalization & Extractors ────────────────────────────────────

pub(crate) fn normalize_weather_hourly(
    temp_c: f32,
    condition: &str,
    raw_hourly: Vec<LiveWeatherHourPoint>,
) -> Vec<LiveWeatherHourPoint> {
    if raw_hourly.len() >= 3 {
        return raw_hourly
            .into_iter()
            .take(6)
            .enumerate()
            .map(|(i, mut pt)| {
                if i == 0 {
                    pt.label = "Now".into();
                }
                pt.temp = pt.temp.round();
                pt.rain = pt.rain.clamp(0.0, 100.0).round();
                pt
            })
            .collect();
    }
    let low = condition.to_ascii_lowercase();
    let rain_base: f32 = if low.contains("rain")
        || low.contains("drizzle")
        || low.contains("storm")
        || low.contains("shower")
    {
        62.0
    } else if low.contains("cloud")
        || low.contains("fog")
        || low.contains("haze")
        || low.contains("overcast")
    {
        18.0
    } else {
        6.0
    };
    let (now_h, _) = crate::agents::computer_use::local_time_hm();
    const OFFSETS: [f32; 6] = [0.0, 1.0, 2.0, 1.0, -1.0, -3.0];
    OFFSETS
        .iter()
        .enumerate()
        .map(|(i, &delta)| {
            let label = if i == 0 {
                "Now".to_string()
            } else {
                format!("{:02}:00", (now_h + (i as u32) * 3) % 24)
            };
            let rain_adj = match i {
                2 => 10.0,
                5 => -4.0,
                _ => 0.0,
            };
            LiveWeatherHourPoint {
                label,
                temp: (temp_c + delta).round(),
                rain: (rain_base + rain_adj).clamp(0.0, 95.0).round(),
            }
        })
        .collect()
}

fn default_uv_for_condition(condition: &str) -> f32 {
    let low = condition.to_ascii_lowercase();
    if low.contains("clear") || low.contains("sun") {
        6.0
    } else if low.contains("cloud") || low.contains("partly") {
        4.0
    } else {
        2.0
    }
}

pub(crate) fn parse_weather_value(w: &Value) -> Option<LiveWeatherInfo> {
    if !w.is_object() {
        return None;
    }
    let temp_c = f_field(w, &["temp_c", "tempC", "temp"])?;
    let feels_like_c = f_field(w, &["feels_like_c", "feelsLikeC"]).unwrap_or(temp_c);
    let condition = {
        let c = s_field(w, &["condition"]);
        if c.is_empty() { "Clear".into() } else { c }
    };
    let raw_hourly = w
        .get("hourly")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|pt| {
                    let temp = f_field(pt, &["temp"])?;
                    Some(LiveWeatherHourPoint {
                        label: {
                            let l = s_field(pt, &["label"]);
                            if l.is_empty() { "--".into() } else { l }
                        },
                        temp,
                        rain: f_field(pt, &["rain"]).unwrap_or(0.0).clamp(0.0, 100.0),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let hourly = normalize_weather_hourly(temp_c, &condition, raw_hourly);
    let max_h = hourly.iter().map(|p| p.temp).fold(temp_c, f32::max);
    let min_h = hourly.iter().map(|p| p.temp).fold(temp_c, f32::min);
    let hi_c = f_field(w, &["hi_c", "hiC"]).unwrap_or(max_h);
    let lo_c = f_field(w, &["lo_c", "loC"]).unwrap_or(min_h);
    let humidity_pct = f_field(w, &["humidity_pct", "humidityPct"])
        .unwrap_or(48.0)
        .clamp(0.0, 100.0);
    let wind_kmph = f_field(w, &["wind_kmph", "windKmph"])
        .unwrap_or(10.0)
        .max(0.0);
    let uv_index = f_field(w, &["uv_index", "uvIndex"])
        .unwrap_or_else(|| default_uv_for_condition(&condition))
        .clamp(0.0, 11.0);

    Some(LiveWeatherInfo {
        location: {
            let l = s_field(w, &["location"]);
            if l.is_empty() { "Local Weather".into() } else { l }
        },
        local_time: s_field(w, &["local_time", "localTime"]),
        temp_c: temp_c.round(),
        feels_like_c: feels_like_c.round(),
        condition,
        humidity_pct: humidity_pct.round(),
        wind_kmph: wind_kmph.round(),
        hi_c: hi_c.round(),
        lo_c: lo_c.round(),
        uv_index: uv_index.round(),
        hourly,
    })
}

fn parse_weather_from_text(text: &str) -> Option<LiveWeatherInfo> {
    let low = text.to_ascii_lowercase();
    let pos = low.find("weather in ")?;
    let after = &text[pos + "weather in ".len()..];
    let colon = after.find(':')?;
    let location = after[..colon].trim();
    if location.is_empty() || location.len() > 64 {
        return None;
    }
    let rest = after[colon + 1..].trim_start();
    let temp_c = parse_leading_f32(rest)?;
    let (condition, hi_c, lo_c, humidity_pct, wind_kmph) = if let Some(lp) = rest.find('(')
        && let Some(rp) = rest[lp + 1..].find(')')
    {
        let inside = &rest[lp + 1..lp + 1 + rp];
        let mut cond = String::new();
        let mut hi = None;
        let mut lo = None;
        let mut hum = None;
        let mut wind = None;
        for part in inside.split(',') {
            let p = part.trim();
            let pl = p.to_ascii_lowercase();
            if pl.contains("high ") || pl.contains("low ") {
                if let Some(hp) = pl.find("high ") {
                    hi = parse_leading_f32(&p[hp + 5..]);
                }
                if let Some(lp2) = pl.find("low ") {
                    lo = parse_leading_f32(&p[lp2 + 4..]);
                }
            } else if let Some(hp) = pl.find("humidity ") {
                hum = parse_leading_f32(&p[hp + 9..]);
            } else if let Some(wp) = pl.find("wind ") {
                wind = parse_leading_f32(&p[wp + 5..]);
            } else if cond.is_empty() && !p.is_empty() {
                cond = p.to_string();
            }
        }
        (
            if cond.is_empty() { "Fair".into() } else { cond },
            hi,
            lo,
            hum,
            wind,
        )
    } else {
        ("Fair".into(), None, None, None, None)
    };
    let hourly = normalize_weather_hourly(temp_c, &condition, Vec::new());
    let max_h = hourly.iter().map(|p| p.temp).fold(temp_c, f32::max);
    let min_h = hourly.iter().map(|p| p.temp).fold(temp_c, f32::min);
    let uv = default_uv_for_condition(&condition);
    Some(LiveWeatherInfo {
        location: location.to_string(),
        local_time: String::new(),
        temp_c: temp_c.round(),
        feels_like_c: temp_c.round(),
        condition,
        humidity_pct: humidity_pct.unwrap_or(55.0).clamp(0.0, 100.0).round(),
        wind_kmph: wind_kmph.unwrap_or(10.0).max(0.0).round(),
        hi_c: hi_c.unwrap_or(max_h).round(),
        lo_c: lo_c.unwrap_or(min_h).round(),
        uv_index: uv,
        hourly,
    })
}

pub fn extract_weather_from_card(card: &ActivityCardRecord) -> Option<LiveWeatherInfo> {
    card.meta
        .get("weather")
        .and_then(parse_weather_value)
        .or_else(|| card.summary.as_deref().and_then(parse_weather_from_text))
        .or_else(|| parse_weather_from_text(&card.body))
}

// ── Market Radar Charts Extractor ─────────────────────────────────────────

fn synthesize_series(
    seed_key: &str,
    target_price: f32,
    change_pct: f32,
    lo: f32,
    hi: f32,
    count: usize,
) -> (Vec<f32>, Vec<f32>) {
    let safe_p = if target_price > 0.0 { target_price } else { 100.0 };
    let pct = change_pct.clamp(-45.0, 80.0);
    let start_p = safe_p / (1.0 + pct / 100.0);
    let mut h: u32 = 2_166_136_261;
    for b in seed_key.bytes() {
        h ^= b as u32;
        h = h.wrapping_mul(16_777_619);
    }
    let span = (hi - lo).abs().max(safe_p * 0.015);
    let mut closes = Vec::with_capacity(count);
    let mut volumes = Vec::with_capacity(count);
    for i in 0..count {
        let t = i as f32 / (count.saturating_sub(1).max(1) as f32);
        h = h.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let rnd = ((h >> 16) as f32 / 65535.0) - 0.5;
        let base = start_p + (safe_p - start_p) * t;
        let wave = (t * std::f32::consts::TAU * 2.3).sin() * span * 0.14;
        let v = if i + 1 == count {
            safe_p
        } else {
            (base + wave + rnd * span * 0.18).max(0.0001)
        };
        closes.push(v);
        volumes.push(40.0 + ((h & 0xff) as f32 / 255.0) * 100.0);
    }
    (closes, volumes)
}

fn ema_series(values: &[f32], period: usize) -> Vec<f32> {
    if values.is_empty() {
        return Vec::new();
    }
    let p = period.max(1) as f32;
    let k = 2.0 / (p + 1.0);
    let mut out = Vec::with_capacity(values.len());
    out.push(values[0]);
    for &v in &values[1..] {
        let prev = *out.last().unwrap_or(&v);
        out.push(v * k + prev * (1.0 - k));
    }
    out
}

fn rsi_series_wilder(closes: &[f32], period: usize) -> Vec<Option<f32>> {
    let mut out = vec![None; closes.len()];
    if closes.len() <= period || period == 0 {
        return out;
    }
    let mut gain = 0.0f32;
    let mut loss = 0.0f32;
    for i in 1..=period {
        let change = closes[i] - closes[i - 1];
        gain += change.max(0.0);
        loss += (-change).max(0.0);
    }
    let pf = period as f32;
    gain /= pf;
    loss /= pf;
    let calc = |g: f32, l: f32| -> f32 {
        if g == 0.0 && l == 0.0 {
            50.0
        } else if l == 0.0 {
            100.0
        } else {
            100.0 - 100.0 / (1.0 + g / l)
        }
    };
    out[period] = Some(calc(gain, loss));
    for i in (period + 1)..closes.len() {
        let change = closes[i] - closes[i - 1];
        gain = (gain * (pf - 1.0) + change.max(0.0)) / pf;
        loss = (loss * (pf - 1.0) + (-change).max(0.0)) / pf;
        out[i] = Some(calc(gain, loss));
    }
    out
}

fn macd_series(closes: &[f32]) -> (Vec<f32>, Vec<f32>, Vec<f32>) {
    let fast = ema_series(closes, 12);
    let slow = ema_series(closes, 26);
    let line: Vec<f32> = fast.iter().zip(slow.iter()).map(|(a, b)| a - b).collect();
    let signal = ema_series(&line, 9);
    let hist: Vec<f32> = line.iter().zip(signal.iter()).map(|(l, s)| l - s).collect();
    (line, signal, hist)
}

fn compute_ai_outlook_from_series(
    closes: &[f32],
    override_rsi: Option<f32>,
    override_macd_hist: Option<f32>,
    override_ema20: Option<f32>,
) -> AiOutlookInfo {
    let last = closes.last().copied().unwrap_or(100.0);
    let ema_arr = ema_series(closes, closes.len().clamp(2, 20));
    let ema_val = override_ema20.unwrap_or_else(|| ema_arr.last().copied().unwrap_or(last));
    let rsi_arr = rsi_series_wilder(closes, 14);
    let last_rsi = override_rsi
        .unwrap_or_else(|| rsi_arr.iter().rev().flatten().copied().next().unwrap_or(50.0));
    let (m_line, m_sig, m_hist) = macd_series(closes);
    let last_macd = m_line.last().copied().unwrap_or(0.0);
    let last_sig = m_sig.last().copied().unwrap_or(0.0);
    let last_hist = override_macd_hist.unwrap_or_else(|| m_hist.last().copied().unwrap_or(0.0));

    let mut score: i32 = 0;
    let mut signals = Vec::new();

    if last > ema_val * 1.002 {
        score += 22;
        signals.push("Price > EMA20".into());
    } else if last < ema_val * 0.998 {
        score -= 22;
        signals.push("Below EMA20".into());
    }

    if (55.0..72.0).contains(&last_rsi) {
        score += 18;
        signals.push(format!("RSI {last_rsi:.1}"));
    } else if last_rsi >= 72.0 {
        score += 8;
        signals.push(format!("RSI {last_rsi:.1} Hot"));
    } else if (28.0..=45.0).contains(&last_rsi) && last_rsi > 28.0 {
        score -= 18;
        signals.push(format!("RSI {last_rsi:.1}"));
    } else if last_rsi <= 28.0 {
        score -= 8;
        signals.push(format!("RSI {last_rsi:.1} Low"));
    }

    if last_macd > last_sig && last_hist >= 0.0 {
        score += 20;
        signals.push("MACD +Cross".into());
    } else if last_macd < last_sig && last_hist <= 0.0 {
        score -= 20;
        signals.push("MACD < Signal".into());
    }

    if closes.len() >= 6 {
        let base = closes[closes.len() - 6];
        if base > 0.0 {
            let slope = (last - base) / base;
            if slope > 0.01 {
                score += 10;
            } else if slope < -0.01 {
                score -= 10;
            }
        }
    }

    if signals.is_empty() {
        signals.push("Range Bound".into());
    }

    let (direction, label) = if score >= 14 {
        ("up", "AI Thinks: Up")
    } else if score <= -14 {
        ("down", "AI Thinks: Down")
    } else {
        ("neutral", "AI Thinks: Neutral")
    };
    let confidence = (52.0 + (score.abs().min(70) as f32) * 0.55)
        .round()
        .clamp(50.0, 92.0) as u8;
    let (bull_pct, neutral_pct, bear_pct) = match direction {
        "up" => {
            let bull = confidence;
            let neut = ((100u8.saturating_sub(bull)) / 2).max(8);
            let bear = 100u8.saturating_sub(bull.saturating_add(neut));
            (bull, neut, bear)
        }
        "down" => {
            let bear = confidence;
            let neut = ((100u8.saturating_sub(bear)) / 2).max(8);
            let bull = 100u8.saturating_sub(bear.saturating_add(neut));
            (bull, neut, bear)
        }
        _ => (34, 34, 32),
    };
    let delta_mag = ((1.6 + (confidence as f32 - 50.0) * 0.09) * 10.0).round() / 10.0;
    let proj_delta_pct = match direction {
        "up" => delta_mag,
        "down" => -delta_mag,
        _ => 0.4,
    };

    AiOutlookInfo {
        direction: direction.into(),
        label: label.into(),
        confidence,
        bull_pct,
        neutral_pct,
        bear_pct,
        proj_delta_pct,
        signals,
    }
}

fn normalize_ai_outlook(raw: Option<&Value>, fallback: AiOutlookInfo) -> AiOutlookInfo {
    let Some(obj) = raw.filter(|v| v.is_object()) else {
        return fallback;
    };
    let dir_raw = s_field(obj, &["direction"]).to_ascii_lowercase();
    if !matches!(dir_raw.as_str(), "up" | "down" | "neutral") {
        return fallback;
    }
    let confidence = f_field(obj, &["confidence"])
        .map(|v| v.round().clamp(50.0, 99.0) as u8)
        .unwrap_or(fallback.confidence);
    let bull_pct = f_field(obj, &["bull_pct", "bullPct"])
        .map(|v| v.round().clamp(0.0, 100.0) as u8)
        .unwrap_or(fallback.bull_pct);
    let neutral_pct = f_field(obj, &["neutral_pct", "neutralPct"])
        .map(|v| v.round().clamp(0.0, 100.0) as u8)
        .unwrap_or(fallback.neutral_pct);
    let bear_pct = f_field(obj, &["bear_pct", "bearPct"])
        .map(|v| v.round().clamp(0.0, 100.0) as u8)
        .unwrap_or(fallback.bear_pct);
    let proj_delta_pct = f_field(obj, &["proj_delta_pct", "projDeltaPct"])
        .unwrap_or(fallback.proj_delta_pct);
    let signals: Vec<String> = obj
        .get("signals")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .take(4)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();
    let label = {
        let l = s_field(obj, &["label"]);
        if !l.is_empty() {
            l
        } else {
            match dir_raw.as_str() {
                "up" => "AI Thinks: Up".into(),
                "down" => "AI Thinks: Down".into(),
                _ => "AI Thinks: Neutral".into(),
            }
        }
    };
    AiOutlookInfo {
        direction: dir_raw,
        label,
        confidence,
        bull_pct,
        neutral_pct,
        bear_pct,
        proj_delta_pct,
        signals: if signals.is_empty() { fallback.signals } else { signals },
    }
}

fn infer_currency_for_symbol(raw_currency: String, symbol: &str) -> String {
    let trimmed = raw_currency.trim();
    if trimmed == "GBp" {
        return "GBp".into();
    }
    if !trimmed.is_empty() {
        return trimmed.to_ascii_uppercase();
    }
    let upper = symbol.to_ascii_uppercase();
    if upper.ends_with(".NS") || upper.ends_with(".BO") || upper == "^NSEI" || upper == "^BSESN" {
        "INR".into()
    } else if upper.ends_with(".L") {
        "GBp".into()
    } else if upper.ends_with(".T") {
        "JPY".into()
    } else if upper.ends_with(".HK") {
        "HKD".into()
    } else if upper.ends_with(".DE") || upper.ends_with(".PA") {
        "EUR".into()
    } else {
        "USD".into()
    }
}

fn hydrate_radar_asset(
    symbol: String,
    name: String,
    asset_class: String,
    currency: String,
    price: f32,
    change_pct: f32,
) -> RadarAssetData {
    let day_low = price * 0.975;
    let day_high = price * 1.022;
    let w52_low = price * 0.62;
    let w52_high = price * 1.24;
    let (closes, volumes) = synthesize_series(&symbol, price, change_pct, day_low, day_high, 48);
    let ema_arr = ema_series(&closes, closes.len().clamp(2, 20));
    let ema20 = ema_arr.last().copied().unwrap_or(price);
    let rsi_series = rsi_series_wilder(&closes, 14);
    let rsi = rsi_series.iter().rev().flatten().copied().next().unwrap_or(50.0);
    let (m_line, m_sig, m_hist) = macd_series(&closes);
    let macd = m_line.last().copied().unwrap_or(0.0);
    let macd_signal = m_sig.last().copied().unwrap_or(0.0);
    let macd_hist = m_hist.last().copied().unwrap_or(0.0);
    let avg_vol = volumes.iter().sum::<f32>() / (volumes.len().max(1) as f32);
    let last_vol = volumes.last().copied().unwrap_or(avg_vol);
    let rel_vol = (if avg_vol > 0.0 { last_vol / avg_vol } else { 1.0 }).clamp(0.2, 4.5);
    let ai_outlook = compute_ai_outlook_from_series(&closes, Some(rsi), Some(macd_hist), Some(ema20));
    let currency = infer_currency_for_symbol(currency, &symbol);
    RadarAssetData {
        symbol,
        name,
        asset_class,
        currency,
        price,
        change_pct,
        rsi,
        ema20,
        macd,
        macd_signal,
        macd_hist,
        day_low,
        day_high,
        w52_low,
        w52_high,
        rel_vol,
        closes,
        volumes,
        rsi_series,
        ai_outlook,
        source_url: None,
    }
}

fn map_known_prose_asset(raw_name: &str) -> (String, String, String, String) {
    let clean = raw_name
        .trim()
        .trim_start_matches("In markets,")
        .trim_start_matches("in markets,")
        .trim_start_matches("and ")
        .trim();
    let low = clean.to_ascii_lowercase();
    let known: &[(&str, &str, &str, &str, &str)] = &[
        ("s&p 500", "^GSPC", "S&P 500", "index", "USD"),
        ("nasdaq", "^IXIC", "Nasdaq", "index", "USD"),
        ("dow jones", "^DJI", "Dow Jones", "index", "USD"),
        ("nifty", "^NSEI", "Nifty 50", "index", "INR"),
        ("sensex", "^BSESN", "Sensex", "index", "INR"),
        ("gold", "XAU", "Gold", "commodity", "USD"),
        ("silver", "XAG", "Silver", "commodity", "USD"),
        ("crude oil", "CL=F", "Crude Oil", "commodity", "USD"),
        ("brent", "BZ=F", "Brent Oil", "commodity", "USD"),
        ("bitcoin", "BTC", "Bitcoin", "crypto", "USD"),
        ("ethereum", "ETH", "Ethereum", "crypto", "USD"),
        ("solana", "SOL", "Solana", "crypto", "USD"),
        ("nvidia", "NVDA", "NVIDIA", "equity", "USD"),
        ("apple", "AAPL", "Apple", "equity", "USD"),
        ("tesla", "TSLA", "Tesla", "equity", "USD"),
        ("microsoft", "MSFT", "Microsoft", "equity", "USD"),
    ];
    for &(needle, sym, label, cls, cur) in known {
        if low.contains(needle) {
            return (sym.into(), label.into(), cls.into(), cur.into());
        }
    }
    let fallback_sym: String = clean
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(6)
        .collect::<String>()
        .to_ascii_uppercase();
    (
        if fallback_sym.is_empty() { "MKT".into() } else { fallback_sym },
        clean.to_string(),
        "market".into(),
        "USD".into(),
    )
}

/// Parses inline prose market quotes such as:
/// `"In markets, S&P 500 is at 7318 (down 0.4%), Gold Feb 27 is at 3602 (down 0.1%), Crude Oil Feb 27 is at 84 (down 0.6%)."`
fn parse_prose_markets_from_text(text: &str) -> Vec<RadarAssetData> {
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    // Split on sentence boundaries (`". "` or newline) — NEVER on decimal points inside `0.4%` or `148.20`!
    for line in text.lines() {
        for sentence in line.split(". ") {
            let s = sentence.trim().trim_end_matches('.');
            if !s.to_ascii_lowercase().contains(" is at ") {
                continue;
            }
            for clause in s.split(',') {
                let c = clause.trim();
                let low = c.to_ascii_lowercase();
                let Some(at_pos) = low.find(" is at ") else {
                    continue;
                };
                let name_part = c[..at_pos].trim();
                if name_part.is_empty() || name_part.len() > 48 {
                    continue;
                }
                let after_at = c[at_pos + " is at ".len()..].trim_start().trim_start_matches('$');
                let Some(price) = parse_leading_f32(after_at) else {
                    continue;
                };
                if price <= 0.0 {
                    continue;
                }
                let mut change_pct = 0.0_f32;
                if let Some(lp) = after_at.find('(')
                    && let Some(rp) = after_at[lp + 1..].find(')')
                {
                    let inside = after_at[lp + 1..lp + 1 + rp].trim().to_ascii_lowercase();
                    let is_down = inside.contains("down") || inside.starts_with('-');
                    let num_slice = inside
                        .trim_start_matches("down")
                        .trim_start_matches("up")
                        .trim();
                    if let Some(mut v) = parse_leading_f32(num_slice) {
                        if is_down && v > 0.0 {
                            v = -v;
                        }
                        change_pct = v;
                    }
                }
                let (sym, name, cls, cur) = map_known_prose_asset(name_part);
                if seen.insert(sym.clone()) {
                    out.push(hydrate_radar_asset(sym, name, cls, cur, price, change_pct));
                }
            }
        }
    }
    out
}

/// Extracts structured market radar chart series from an activity card's metadata.
/// Topic: card extractors
pub fn extract_radar_charts_from_card(card: &ActivityCardRecord) -> Vec<RadarAssetData> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Some(arr) = card
        .meta
        .get("charts")
        .or_else(|| card.meta.get("markets"))
        .or_else(|| card.meta.get("radar_charts"))
        .and_then(Value::as_array)
    {
        for item in arr {
            let symbol = s_field(item, &["symbol", "ticker", "name"]).to_ascii_uppercase();
            let raw_closes: Vec<f32> = item
                .get("closes")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_f64)
                        .map(|x| x as f32)
                        .filter(|v| v.is_finite() && *v > 0.0)
                        .collect()
                })
                .unwrap_or_default();
            let Some(price) = f_field(item, &["price", "last", "close"])
                .or_else(|| raw_closes.last().copied())
            else {
                continue;
            };
            // Deduplicate by normalized base symbol so `BTC-USD` and `BTC` (or `ETH-USD` and `ETH`)
            // never create duplicate market tabs!
            let base_key = symbol
                .strip_suffix("-USD")
                .or_else(|| symbol.strip_suffix("USDT"))
                .or_else(|| symbol.strip_suffix("/USD"))
                .unwrap_or(&symbol)
                .to_string();
            if symbol.is_empty() || price <= 0.0 || !seen.insert(base_key) {
                continue;
            }
            let name = {
                let n = s_field(item, &["name", "label"]);
                if n.is_empty() { symbol.clone() } else { n }
            };
            let change_pct = f_field(item, &["change_pct", "changePct", "change_24h_pct", "pct_change"])
                .unwrap_or_else(|| {
                    if raw_closes.len() >= 2 && raw_closes[0] > 0.0 {
                        ((price - raw_closes[0]) / raw_closes[0]) * 100.0
                    } else {
                        0.0
                    }
                });
            let day_low = f_field(item, &["day_low", "dayLow"]).unwrap_or(price * 0.975);
            let day_high = f_field(item, &["day_high", "dayHigh"]).unwrap_or(price * 1.022);
            let w52_low = f_field(item, &["w52_low", "fifty_two_week_low", "w52Low"]).unwrap_or(price * 0.62);
            let w52_high = f_field(item, &["w52_high", "fifty_two_week_high", "w52High"]).unwrap_or(price * 1.24);

            let (closes, volumes) = if raw_closes.len() >= 12 {
                let raw_vols: Vec<f32> = item
                    .get("volumes")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .map(|v| v.as_f64().map(|x| x as f32).unwrap_or(0.0))
                            .collect()
                    })
                    .unwrap_or_default();
                let vols = if raw_vols.len() == raw_closes.len() {
                    raw_vols
                } else {
                    (0..raw_closes.len())
                        .map(|i| (100.0 + ((i as f32 * 0.7).sin().abs()) * 90.0).round())
                        .collect()
                };
                (raw_closes, vols)
            } else {
                synthesize_series(
                    &format!("{symbol}:{price:.2}"),
                    price,
                    change_pct,
                    day_low,
                    day_high,
                    48,
                )
            };

            let raw_rsi_series: Vec<Option<f32>> = item
                .get("rsi_series")
                .or_else(|| item.get("rsiSeries"))
                .and_then(Value::as_array)
                .map(|a| a.iter().map(|v| v.as_f64().map(|x| x as f32)).collect())
                .unwrap_or_default();
            let rsi_series = if raw_rsi_series.len() == closes.len()
                && raw_rsi_series.iter().any(Option::is_some)
            {
                raw_rsi_series
            } else {
                rsi_series_wilder(&closes, 14)
            };

            let ema_arr = ema_series(&closes, closes.len().clamp(2, 20));
            let ema20 = f_field(item, &["ema20", "ema_20"])
                .unwrap_or_else(|| ema_arr.last().copied().unwrap_or(price));
            let rsi = f_field(item, &["rsi", "rsi_14"])
                .unwrap_or_else(|| rsi_series.iter().rev().flatten().copied().next().unwrap_or(50.0));
            let (m_line, m_sig, m_hist) = macd_series(&closes);
            let macd = f_field(item, &["macd"]).unwrap_or_else(|| m_line.last().copied().unwrap_or(0.0));
            let macd_signal = f_field(item, &["macd_signal", "macdSignal"])
                .unwrap_or_else(|| m_sig.last().copied().unwrap_or(0.0));
            let macd_hist = f_field(item, &["macd_hist", "macdHist"])
                .unwrap_or_else(|| m_hist.last().copied().unwrap_or(0.0));

            let avg_vol = volumes.iter().sum::<f32>() / (volumes.len().max(1) as f32);
            let last_vol = volumes.last().copied().unwrap_or(avg_vol);
            let rel_vol = f_field(item, &["rel_vol", "relVol"])
                .unwrap_or(if avg_vol > 0.0 { last_vol / avg_vol } else { 1.0 })
                .clamp(0.2, 4.5);

            let computed = compute_ai_outlook_from_series(&closes, Some(rsi), Some(macd_hist), Some(ema20));
            let ai_outlook = normalize_ai_outlook(
                item.get("ai_outlook").or_else(|| item.get("aiOutlook")),
                computed,
            );
            let currency = infer_currency_for_symbol(s_field(item, &["currency"]), &symbol);
            let source_url = {
                let u = s_field(item, &["source_url", "sourceUrl"]);
                (!u.is_empty()).then_some(u)
            };

            out.push(RadarAssetData {
                symbol,
                name,
                asset_class: {
                    let c = s_field(item, &["asset_class", "assetClass"]);
                    if c.is_empty() { "market".into() } else { c }
                },
                currency,
                price,
                change_pct,
                rsi,
                ema20,
                macd,
                macd_signal,
                macd_hist,
                day_low,
                day_high,
                w52_low,
                w52_high,
                rel_vol,
                closes,
                volumes,
                rsi_series,
                ai_outlook,
                source_url,
            });
        }
    }
    if !out.is_empty() {
        return out;
    }

    let is_radar_or_briefing = card.connector.eq_ignore_ascii_case("research")
        || card.kind == "trend"
        || card.connector.to_ascii_lowercase().starts_with("briefing");
    if is_radar_or_briefing {
        let mut combined = card.body.clone();
        if let Some(ref s) = card.summary {
            combined.push('\n');
            combined.push_str(s);
        }
        return parse_prose_markets_from_text(&combined);
    }
    Vec::new()
}

// ── News & Docs Extractors ────────────────────────────────────────────────

fn infer_news_sentiment(text: &str) -> String {
    let low = text.to_ascii_lowercase();
    if ["drop", "plunge", "outflow", "warn", "lawsuit", "hack", "breach", "delay", "bearish", "crash", "risk", "outage"]
        .iter()
        .any(|k| low.contains(k))
    {
        "caution".into()
    } else if ["surge", "rally", "inflow", "record", "breakout", "growth", "launch", "release", "upgrade", "beats", "gains", "bullish", "approved"]
        .iter()
        .any(|k| low.contains(k))
    {
        "positive".into()
    } else {
        "neutral".into()
    }
}

fn infer_news_category(topic: &str, text: &str) -> String {
    let low = format!("{topic} {text}").to_ascii_lowercase();
    if ["btc", "bitcoin", "eth", "ethereum", "sol", "solana", "crypto", "defi", "token", "blockchain"]
        .iter()
        .any(|k| low.contains(k))
    {
        "Crypto".into()
    } else if ["stock", "market", "nvda", "nvidia", "fed", "macro", "etf", "earnings", "finance", "nifty", "sensex", "gold", "oil", "s&p"]
        .iter()
        .any(|k| low.contains(k))
    {
        "Markets".into()
    } else if ["rust", "ai", "llm", "agent", "openai", "anthropic", "meta", "github", "hacker news", "software", "gpu", "chip"]
        .iter()
        .any(|k| low.contains(k))
    {
        "AI & Dev".into()
    } else {
        "World".into()
    }
}

fn normalize_news_category(raw_cat: &str, source: &str, topic: &str, title: &str) -> String {
    let src_low = source.trim().to_ascii_lowercase();
    let cat_low = raw_cat.trim().to_ascii_lowercase();
    if src_low == "x"
        || src_low == "twitter"
        || cat_low == "x"
        || cat_low == "x trends"
        || cat_low == "twitter"
    {
        return "X".into();
    }
    if src_low == "reddit"
        || topic.trim().to_ascii_lowercase().starts_with("r/")
        || cat_low == "reddit"
    {
        return "Reddit".into();
    }
    if !raw_cat.trim().is_empty() {
        raw_cat.trim().to_string()
    } else {
        infer_news_category(if topic.is_empty() { source } else { topic }, title)
    }
}

fn sanitize_image_url(raw: &str) -> Option<String> {
    let clean = raw.trim();
    let low = clean.to_ascii_lowercase();
    if !(low.starts_with("https://") || low.starts_with("http://")) {
        return None;
    }
    let path = low.split(['?', '#']).next().unwrap_or("");
    if path.ends_with(".svg") {
        return None;
    }
    Some(clean.to_string())
}

fn classify_research_doc(source: &str, title: &str, url: Option<&str>) -> Option<(&'static str, String)> {
    let s = source.to_ascii_lowercase();
    let t = title.to_ascii_lowercase();
    let u = url.unwrap_or("").to_ascii_lowercase();

    if s.contains("edgar")
        || s == "sec"
        || s.contains("sec ")
        || u.contains("sec.gov/")
        || ["10-k", "10-q", "8-k", "20-f", "6-k", "def 14a", "13f"]
            .iter()
            .any(|k| t.contains(k))
    {
        let form = ["10-K", "10-Q", "8-K", "20-F", "6-K", "S-1", "DEF 14A", "13F"]
            .iter()
            .find(|k| t.contains(&k.to_ascii_lowercase()))
            .map(|k| format!("SEC {k}"))
            .unwrap_or_else(|| "SEC Filing".into());
        return Some(("sec", form));
    }
    let u_base = u.split(['?', '#']).next().unwrap_or("");
    if u_base.ends_with(".pdf") || s.contains("pdf") {
        return Some(("pdf", "PDF".into()));
    }
    if s.starts_with("docs/")
        || s == "docs"
        || s.contains("dev_docs")
        || s.contains("arxiv")
        || u.contains("arxiv.org/")
        || u.contains("docs.rs/")
        || u.contains("developer.mozilla.org/")
        || t.contains("whitepaper")
        || t.contains("research paper")
        || t.contains("technical report")
        || t.contains("api reference")
    {
        let label = if u.contains("arxiv.org/") || t.contains("paper") || t.contains("whitepaper") {
            "Research Doc"
        } else {
            "Docs"
        };
        return Some(("doc", label.into()));
    }
    None
}

fn is_garbage_or_placeholder_news(title: &str, summary: &str, card_id: &str) -> bool {
    if is_raw_x_hashtag_noise(title, summary, card_id) {
        return true;
    }
    let tl = title.trim().to_ascii_lowercase();
    let sl = summary.trim().to_ascii_lowercase();
    let comb = format!("{tl} {sl}");
    // Filter out connector sign-in prompts, empty placeholders, and raw setup hints
    // that belong in Settings › Connectors, NEVER in NewsBox!
    if comb.contains("sign in to x once")
        || comb.contains("settings -> connectors")
        || comb.contains("settings › connectors")
        || comb.contains("connect your ")
        || comb.contains("so watchman can read your")
        || comb.contains("not connected yet")
        || comb.contains("no articles to give")
        || tl.starts_with("[x] sign in")
        || tl.starts_with("sign in to ")
    {
        return true;
    }
    // Filter out CJK/foreign hashtag spam matching `chatCardsData.ts::CJK_OR_FOREIGN_TREND_RE`
    if comb.contains('#')
        && comb.chars().any(|c| {
            matches!(
                c as u32,
                0x2E80..=0x9FFF | 0xAC00..=0xD7AF | 0xF900..=0xFAFF | 0x0600..=0x06FF | 0x0E00..=0x0E7F
            )
        })
    {
        return true;
    }
    false
}

/// Extracts the first `http(s)://...` URL from `text`, returning `(Some(url), text_without_url)`.
fn extract_and_strip_first_url(text: &str) -> (Option<String>, String) {
    let mut found: Option<String> = None;
    let mut kept_parts: Vec<&str> = Vec::new();
    for tok in text.split_whitespace() {
        let trimmed = tok.trim_matches(|c: char| matches!(c, '(' | ')' | '[' | ']' | '<' | '>' | ',' | ';'));
        if found.is_none()
            && (trimmed.starts_with("https://") || trimmed.starts_with("http://"))
            && trimmed.len() > 12
        {
            found = Some(trimmed.trim_end_matches('.').to_string());
            continue;
        }
        kept_parts.push(tok);
    }
    let cleaned = kept_parts
        .join(" ")
        .trim()
        .trim_end_matches(['-', '—', '|', ':', '('])
        .trim()
        .to_string();
    (found, cleaned)
}

/// Maps a raw source/topic tag (like `[x] @news` or `[hackernews] hackernews`) and optional URL
/// into a clean publisher name so favicons and badges never display raw brackets like `[@]` or `[H]`.
fn clean_news_source_name(raw_source: &str, url: Option<&str>) -> String {
    if let Some(u) = url {
        let low = u.to_ascii_lowercase();
        if low.contains("trendkia.com") {
            return "TrendKia".into();
        }
        if low.contains("techcrunch.com") {
            return "TechCrunch".into();
        }
        if low.contains("news.ycombinator.com") {
            return "Hacker News".into();
        }
        if low.contains("reuters.com") {
            return "Reuters".into();
        }
        if low.contains("bloomberg.com") {
            return "Bloomberg".into();
        }
        if low.contains("theverge.com") {
            return "The Verge".into();
        }
        if low.contains("coindesk.com") {
            return "CoinDesk".into();
        }
        if low.contains("cointelegraph.com") {
            return "CoinTelegraph".into();
        }
        if low.contains("reddit.com") {
            return "Reddit".into();
        }
        if low.contains("x.com/") || low.contains("twitter.com/") {
            return "X".into();
        }
        if low.contains("github.com") {
            return "GitHub".into();
        }
    }
    let cleaned = raw_source
        .trim()
        .trim_start_matches("[x]")
        .trim_start_matches("[X]")
        .trim_start_matches("[hackernews]")
        .trim_start_matches("[reddit]")
        .trim_start_matches("[news]")
        .trim()
        .trim_start_matches('@')
        .trim();
    let low = cleaned.to_ascii_lowercase();
    match low.as_str() {
        "" | "news" | "top move" | "radar" => "News".into(),
        "hackernews" | "hn" => "Hacker News".into(),
        "trendkia" => "TrendKia".into(),
        "techcrunch" => "TechCrunch".into(),
        "twitter" | "x" => "X".into(),
        _ => cleaned.to_string(),
    }
}

fn is_raw_x_hashtag_noise(title: &str, summary: &str, card_id: &str) -> bool {
    let t = title.trim();
    let tl = t.to_ascii_lowercase();
    let combined = format!("{t} {summary}").to_ascii_lowercase();
    if card_id.to_ascii_lowercase().starts_with("xgrowth-")
        && (combined.contains("trending #hashtag")
            || combined.contains("trending hashtag")
            || combined.contains("x niche radar"))
    {
        return true;
    }
    if tl.starts_with("x niche radar")
        || tl.contains("trending #hashtag")
        || tl.contains("trending hashtag")
        || combined.contains("trending on x: #")
    {
        return true;
    }
    if !t.is_empty() && t.split(',').all(|part| part.trim().starts_with('#')) {
        return true;
    }
    false
}

fn extract_qa_list(item: &Value) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push_qa = |q_raw: &str, a_raw: &str| {
        let q = q_raw.trim();
        let a = a_raw.trim();
        if a.is_empty() {
            return;
        }
        let key = format!("{}|{}", q.to_ascii_lowercase(), a.to_ascii_lowercase());
        if seen.insert(key) {
            out.push((
                if q.is_empty() { "Key question".into() } else { q.to_string() },
                a.to_string(),
            ));
        }
    };

    for k in ["qa", "faq", "faqs"] {
        if let Some(arr) = item.get(k).and_then(Value::as_array) {
            for row in arr {
                if row.is_object() {
                    let q = s_field(row, &["question", "q"]);
                    let a = s_field(row, &["answer", "a", "text", "body"]);
                    push_qa(&q, &a);
                } else if let Some(s) = row.as_str() {
                    let st = s.trim();
                    if let Some(rest) = st.strip_prefix("Q:").or_else(|| st.strip_prefix("q:")) {
                        if let Some((q, a)) = rest
                            .split_once(" — ")
                            .or_else(|| rest.split_once(" - "))
                            .or_else(|| rest.split_once('\n'))
                        {
                            let a_clean = a.trim().strip_prefix("A:").or_else(|| a.trim().strip_prefix("a:")).unwrap_or(a.trim());
                            push_qa(q, a_clean);
                        } else {
                            push_qa("FAQ", rest);
                        }
                    } else if !st.is_empty() {
                        push_qa("FAQ", st);
                    }
                }
            }
        } else if let Some(obj) = item.get(k).filter(|v| v.is_object()) {
            let q = s_field(obj, &["question", "q"]);
            let a = s_field(obj, &["answer", "a"]);
            push_qa(&q, &a);
        }
    }
    let top_q = s_field(item, &["question"]);
    let top_a = s_field(item, &["answer"]);
    if !top_a.is_empty() {
        push_qa(&top_q, &top_a);
    }
    out.truncate(6);
    out
}

fn extract_comments_list(item: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push_txt = |raw: &str| {
        let s = raw.trim();
        if !s.is_empty() && !out.iter().any(|e| e == s) {
            out.push(s.to_string());
        }
    };
    for k in ["comments", "top_comments", "replies"] {
        if let Some(arr) = item.get(k).and_then(Value::as_array) {
            for entry in arr {
                if let Some(s) = entry.as_str() {
                    push_txt(s);
                } else if entry.is_object() {
                    let author = s_field(entry, &["author", "user", "handle"]);
                    let body = s_field(entry, &["text", "body", "comment", "content", "title"]);
                    if !body.is_empty() {
                        if author.is_empty() {
                            push_txt(&body);
                        } else {
                            push_txt(&format!("{author}: {body}"));
                        }
                    }
                }
            }
        } else if let Some(s) = item.get(k).and_then(Value::as_str) {
            push_txt(s);
        }
    }
    out.truncate(6);
    out
}

fn dedupe_news_items(items: Vec<NewsItemData>) -> Vec<NewsItemData> {
    let mut out = Vec::with_capacity(items.len());
    let mut seen_urls = HashSet::new();
    let mut seen_titles = HashSet::new();
    for item in items {
        let canon_url = item
            .url
            .as_deref()
            .map(|u| {
                u.trim()
                    .to_ascii_lowercase()
                    .split('#')
                    .next()
                    .unwrap_or("")
                    .split('?')
                    .next()
                    .unwrap_or("")
                    .trim_end_matches('/')
                    .to_string()
            })
            .unwrap_or_default();
        let norm_title: String = item
            .title
            .to_ascii_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if !canon_url.is_empty() && seen_urls.contains(&canon_url) {
            continue;
        }
        if norm_title.len() >= 10 && seen_titles.contains(&norm_title) {
            continue;
        }
        if !canon_url.is_empty() {
            seen_urls.insert(canon_url);
        }
        if norm_title.len() >= 10 {
            seen_titles.insert(norm_title);
        }
        out.push(item);
    }
    out
}

pub fn extract_news_from_card(card: &ActivityCardRecord) -> Vec<NewsItemData> {
    if is_raw_x_hashtag_noise(&card.title, card.summary.as_deref().unwrap_or(""), &card.id) {
        return Vec::new();
    }
    let mut out = Vec::new();
    for key in ["news", "signals", "x_trends", "headlines"] {
        let Some(arr) = card.meta.get(key).and_then(Value::as_array) else {
            continue;
        };
        for (i, item) in arr.iter().enumerate() {
            let title = s_field(item, &["title", "headline"]);
            if title.is_empty() {
                continue;
            }
            let source = {
                let s = s_field(item, &["source", "publisher"]);
                if s.is_empty() {
                    if key == "x_trends" { "X".into() } else { "Radar".into() }
                } else {
                    s
                }
            };
            let url = {
                let u = s_field(item, &["url", "link", "source_url", "sourceUrl", "article_url", "href"]);
                (!u.is_empty()).then_some(u).or_else(|| card.url.clone())
            };
            if classify_research_doc(&source, &title, url.as_deref()).is_some() {
                continue;
            }
            let summary = s_field(item, &["summary", "snippet"]);
            let item_id = {
                let id = s_field(item, &["id"]);
                if id.is_empty() { format!("{}-{key}-{i}", card.id) } else { id }
            };
            if is_garbage_or_placeholder_news(&title, &summary, &item_id) {
                continue;
            }
            let (url_from_sum, clean_sum_tmp) = extract_and_strip_first_url(&summary);
            let url = url.or(url_from_sum);
            let summary = clean_sum_tmp;
            let source = clean_news_source_name(&source, url.as_deref());
            let why_it_happened = s_field(item, &["why_it_happened", "whyItHappened", "why"]);
            let what_it_means = s_field(
                item,
                &["what_it_means_for_you", "what_it_means", "whatItMeans", "for_you", "forYou"],
            );
            let qa = extract_qa_list(item);
            let comments = extract_comments_list(item);
            let fallback_why = if !summary.is_empty() {
                summary.clone()
            } else if !what_it_means.is_empty() {
                what_it_means.clone()
            } else {
                why_it_happened.clone()
            };
            let topic = {
                let t = s_field(item, &["topic"]);
                if !t.is_empty() {
                    t
                } else if source == "X" {
                    "X".into()
                } else {
                    "Radar".into()
                }
            };
            let raw_cat = {
                let c = s_field(item, &["category"]);
                if !c.is_empty() {
                    c
                } else if key == "x_trends" {
                    "X".into()
                } else {
                    String::new()
                }
            };
            let category = normalize_news_category(&raw_cat, &source, &topic, &title);
            let sentiment = {
                let s = s_field(item, &["sentiment"]).to_ascii_lowercase();
                if s == "positive" || s == "bullish" {
                    "positive".into()
                } else if s == "caution" || s == "negative" || s == "bearish" {
                    "caution".into()
                } else if s == "neutral" {
                    "neutral".into()
                } else {
                    infer_news_sentiment(&format!("{title} {fallback_why}"))
                }
            };
            let img_raw = s_field(
                item,
                &[
                    "image_url",
                    "imageUrl",
                    "image",
                    "thumbnail",
                    "thumbnail_url",
                    "urlToImage",
                    "og_image",
                ],
            );
            out.push(NewsItemData {
                id: item_id,
                category,
                source,
                title,
                summary: if !summary.is_empty() {
                    summary
                } else if why_it_happened.is_empty() && what_it_means.is_empty() {
                    fallback_why
                } else {
                    String::new()
                },
                what_it_means,
                why_it_happened,
                qa,
                comments,
                sentiment,
                topic,
                time_label: s_field(item, &["time_label", "timeLabel"]),
                url,
                image_url: sanitize_image_url(&img_raw),
            });
        }
    }
    if !out.is_empty() {
        return dedupe_news_items(out);
    }

    // Fallback: split pipe-delimited / newline-delimited Research Radar updates into structured news items
    if (card.connector.eq_ignore_ascii_case("research") || card.kind == "trend")
        && !card.body.trim().is_empty()
        && !card.body.to_ascii_lowercase().starts_with("weather in ")
    {
        let is_x = card.connector.eq_ignore_ascii_case("x")
            || card.connector.eq_ignore_ascii_case("twitter");
        let chunks: Vec<&str> = card
            .body
            .split(['\n', '|'])
            .map(|l| l.trim().trim_start_matches(['•', '-', '*', ' ']).trim())
            .filter(|l| l.len() >= 24)
            .collect();
        for (i, chunk) in chunks.into_iter().take(6).enumerate() {
            let (raw_topic, rest) = if let Some(ci) = chunk.find(':')
                && ci > 0
                && ci < 36
                && !chunk[..ci].contains("http")
            {
                (chunk[..ci].trim(), chunk[ci + 1..].trim())
            } else {
                (if is_x { "X" } else { "Radar" }, chunk)
            };
            let topic = raw_topic
                .trim_start_matches("and ")
                .trim_start_matches("And ")
                .trim();
            let topic = if topic.is_empty() {
                if is_x { "X" } else { "Radar" }
            } else {
                topic
            };
            let (raw_title, raw_summary) = if let Some(lp) = rest.find(" (") {
                (
                    rest[..lp].trim().to_string(),
                    rest[lp + 2..].trim_end_matches(')').trim().to_string(),
                )
            } else if let Some((h, tail)) = rest.split_once(" — ").or_else(|| rest.split_once(" - http")) {
                (h.trim().to_string(), tail.trim().to_string())
            } else {
                (rest.to_string(), String::new())
            };
            let (url_from_title, title) = extract_and_strip_first_url(&raw_title);
            let (url_from_sum, summary) = extract_and_strip_first_url(&raw_summary);
            let item_url = url_from_sum.or(url_from_title).or_else(|| card.url.clone());
            if title.is_empty() || is_garbage_or_placeholder_news(&title, &summary, &card.id) {
                continue;
            }
            let raw_source = if is_x {
                "X".to_string()
            } else if topic.to_ascii_lowercase().starts_with("r/") {
                "Reddit".to_string()
            } else if topic.is_empty() {
                "Radar".to_string()
            } else {
                topic.to_string()
            };
            let source = clean_news_source_name(&raw_source, item_url.as_deref());
            let clean_topic = if source.eq_ignore_ascii_case("TrendKia") {
                "TrendKia".to_string()
            } else if topic.starts_with('[') || topic.starts_with('@') {
                source.clone()
            } else {
                topic.to_string()
            };
            let sentiment = infer_news_sentiment(&format!("{title} {summary}"));
            let category = normalize_news_category(if is_x { "X" } else { "" }, &source, &clean_topic, &title);
            out.push(NewsItemData {
                id: format!("{}-line-{i}", card.id),
                category,
                source,
                title,
                summary,
                what_it_means: String::new(),
                why_it_happened: String::new(),
                qa: Vec::new(),
                comments: Vec::new(),
                sentiment,
                topic: clean_topic,
                time_label: String::new(),
                url: item_url,
                image_url: None,
            });
        }
    }
    dedupe_news_items(out).into_iter().take(6).collect()
}

pub fn extract_docs_from_card(card: &ActivityCardRecord) -> Vec<DocItemData> {
    let mut out = Vec::new();
    for key in ["docs", "documents", "filings", "news"] {
        let Some(arr) = card.meta.get(key).and_then(Value::as_array) else {
            continue;
        };
        for (i, item) in arr.iter().enumerate() {
            let title = s_field(item, &["title", "name"]);
            if title.is_empty() {
                continue;
            }
            let raw_source = {
                let s = s_field(item, &["source", "publisher"]);
                if s.is_empty() { "Document".into() } else { s }
            };
            let url = {
                let u = s_field(item, &["url", "link", "source_url", "sourceUrl", "article_url", "href"]);
                (!u.is_empty()).then_some(u).or_else(|| card.url.clone())
            };
            let classified = classify_research_doc(&raw_source, &title, url.as_deref());
            if key == "news" && classified.is_none() {
                continue;
            }
            let doc_type = {
                let d = s_field(item, &["doc_type", "docType", "kind"]);
                if !d.is_empty() {
                    d
                } else if let Some((_, ref dt)) = classified {
                    dt.clone()
                } else {
                    "DOC".into()
                }
            };
            let source = if matches!(classified, Some(("sec", _))) {
                "SEC EDGAR".into()
            } else {
                raw_source
            };
            out.push(DocItemData {
                id: {
                    let id = s_field(item, &["id"]);
                    if id.is_empty() { format!("{}-doc-{key}-{i}", card.id) } else { id }
                },
                doc_type,
                title,
                source,
                date_label: s_field(item, &["date_label", "dateLabel", "date", "time_label", "timeLabel"]),
                url,
            });
        }
    }
    out.truncate(6);
    out
}

#[cfg(test)]
mod radar_rel_vol_tests {
    use super::*;

    #[test]
    fn extract_radar_charts_computes_rel_vol_fallback_cleanly() {
        let card = ActivityCardRecord {
            id: "c1".into(),
            kind: "trend".into(),
            connector: "research".into(),
            status: "ok".into(),
            title: "Market".into(),
            body: String::new(),
            summary: None,
            recipient: None,
            contact_key: None,
            timestamp: None,
            created_at_unix: 1,
            card_id: None,
            payload_sha256: None,
            action_id: None,
            undo_until_unix: None,
            url: None,
            meta: serde_json::json!({
                "markets": [{ "symbol": "BTC-USD", "price": 95000.0, "change_pct": 2.5 }]
            }),
        };
        let charts = extract_radar_charts_from_card(&card);
        assert_eq!(charts.len(), 1);
        assert!(charts[0].rel_vol >= 0.2 && charts[0].rel_vol <= 4.5);
    }
}

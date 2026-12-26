//! Exact 1:1 Rust port of Watchman's Team Network model & Natural Earth world geometry:
//! - `D:\Projects\watchman\src\features\memory\ui\network\networkModel.ts`
//! - `D:\Projects\watchman\src\features\memory\ui\network\geoWorld.ts` (`WORLD_RINGS` + `COUNTRY_LL`)

#![deny(unsafe_code)]

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

use serde::Deserialize;

use super::teams::{SelfNodeRecord, TeamPeerRecord};

const GEO_WORLD_JSON: &str = include_str!("../../assets/geo_world.json");

#[derive(Deserialize)]
struct GeoWorldRaw {
    rings: Vec<Vec<[f32; 2]>>,
    countries: HashMap<String, (f32, f32, String)>,
}

struct GeoWorldData {
    rings: Vec<Vec<[f32; 2]>>,
    countries: HashMap<String, (f32, f32, String)>,
}

fn geo_world() -> &'static GeoWorldData {
    static DATA: OnceLock<GeoWorldData> = OnceLock::new();
    DATA.get_or_init(|| {
        let parsed: GeoWorldRaw = serde_json::from_str(GEO_WORLD_JSON).unwrap_or(GeoWorldRaw {
            rings: Vec::new(),
            countries: HashMap::new(),
        });
        GeoWorldData {
            rings: parsed.rings,
            countries: parsed.countries,
        }
    })
}

/// Natural Earth 1:110m simplified coastline/border rings in `(lon, lat)` degrees.
pub fn world_rings() -> &'static [Vec<[f32; 2]>] {
    &geo_world().rings
}

/// Area-weighted centroid `(lon, lat, country_name)` for an ISO-2 country code.
pub fn country_ll(iso: &str) -> Option<(f32, f32, &'static str)> {
    let key = iso.trim().to_ascii_uppercase();
    geo_world()
        .countries
        .get(&key)
        .map(|(lon, lat, name)| (*lon, *lat, name.as_str()))
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PlacedMachine {
    pub id: String,
    pub addr: String,
    pub connected: bool,
    pub compatible: bool,
    pub relay: bool,
    pub you: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PlacedCountry {
    pub iso: String,
    pub name: String,
    pub lon: f32,
    pub lat: f32,
    pub machines: Vec<PlacedMachine>,
    pub live: usize,
    pub you: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NetworkVitals {
    pub total: usize,
    pub live: usize,
    pub countries: usize,
    pub relay: usize,
    pub private_net: usize,
    pub you_pinned: bool,
}

fn is_local_scope(scope: &str) -> bool {
    scope == "private" || scope == "loopback"
}

/// Exact 1:1 `peerLive` (`teamEngine.ts`): relay-only peers can't be directly probed,
/// so compatibility decides for them; directly reachable peers use their liveness probe.
pub fn peer_live(p: &TeamPeerRecord) -> bool {
    p.compatible && (p.relay_only || p.healthy)
}

/// Exact 1:1 `shortNode` (`teamEngine.ts`): first 8 characters of a node id.
pub fn short_node(id: &str) -> String {
    id.chars().take(8).collect()
}

/// Exact 1:1 `addrHost` (`networkModel.ts`): `"http://1.2.3.4:9180"` -> `"1.2.3.4"`.
pub fn addr_host(addr: &str) -> String {
    let trimmed = addr.trim();
    let stripped = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    stripped
        .split([':', '/'])
        .next()
        .unwrap_or("")
        .to_string()
}

/// Exact 1:1 `reachLabel` (`networkModel.ts`).
pub fn reach_label(peer: &TeamPeerRecord) -> &'static str {
    if !peer.compatible {
        "protocol mismatch"
    } else if peer.healthy && !peer.relay_only {
        "direct · same network"
    } else {
        "connected via relay"
    }
}

/// Exact 1:1 `p2pDisabled` (`networkModel.ts`).
pub fn p2p_disabled(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("404")
        || lower.contains("p2p")
        || lower.contains("memory_p2p_enabled")
        || lower.contains("device sync")
}

/// Exact 1:1 `placeByCountry` (`networkModel.ts`): groups every machine with a known
/// country (or LAN/VPN machines mapped to `self`'s country when known).
pub fn place_by_country(
    self_node: Option<&SelfNodeRecord>,
    peers: &[TeamPeerRecord],
) -> Vec<PlacedCountry> {
    struct Entry<'a> {
        id: &'a str,
        addr: &'a str,
        country: Option<&'a str>,
        scope: &'a str,
        connected: bool,
        compatible: bool,
        relay: bool,
        you: bool,
    }

    let mut all: Vec<Entry<'_>> = Vec::with_capacity(peers.len() + 1);
    if let Some(s) = self_node {
        all.push(Entry {
            id: &s.node_id,
            addr: &s.addr,
            country: s.country.as_deref(),
            scope: &s.scope,
            connected: true,
            compatible: true,
            relay: false,
            you: true,
        });
    }
    for p in peers {
        all.push(Entry {
            id: &p.node_id,
            addr: &p.addr,
            country: p.country.as_deref(),
            scope: &p.scope,
            connected: p.compatible,
            compatible: p.compatible,
            relay: p.relay_only,
            you: false,
        });
    }

    let self_country = self_node.and_then(|s| s.country.as_deref());
    let mut by_iso: BTreeMap<String, PlacedCountry> = BTreeMap::new();
    for n in all {
        let iso_opt = n
            .country
            .or_else(|| is_local_scope(n.scope).then_some(self_country).flatten());
        let Some(raw_iso) = iso_opt else { continue };
        let iso = raw_iso.trim().to_ascii_uppercase();
        let Some((lon, lat, name)) = country_ll(&iso) else {
            continue;
        };
        let entry = by_iso.entry(iso.clone()).or_insert_with(|| PlacedCountry {
            iso,
            name: name.to_string(),
            lon,
            lat,
            machines: Vec::new(),
            live: 0,
            you: false,
        });
        entry.machines.push(PlacedMachine {
            id: n.id.to_string(),
            addr: n.addr.to_string(),
            connected: n.connected,
            compatible: n.compatible,
            relay: n.relay,
            you: n.you,
        });
        if n.connected && !n.you {
            entry.live += 1;
        }
        if n.you {
            entry.you = true;
        }
    }

    by_iso.into_values().collect()
}

/// Exact 1:1 `networkVitals` (`networkModel.ts`).
pub fn network_vitals(
    self_node: Option<&SelfNodeRecord>,
    peers: &[TeamPeerRecord],
) -> NetworkVitals {
    let mut country_set: HashSet<String> = HashSet::new();
    let mut private_net = 0usize;

    if let Some(s) = self_node {
        if let Some(ref c) = s.country
            && country_ll(c).is_some()
        {
            country_set.insert(c.trim().to_ascii_uppercase());
        }
        if is_local_scope(&s.scope) {
            private_net += 1;
        }
    }
    for p in peers {
        if let Some(ref c) = p.country
            && country_ll(c).is_some()
        {
            country_set.insert(c.trim().to_ascii_uppercase());
        }
        if is_local_scope(&p.scope) {
            private_net += 1;
        }
    }

    let you_pinned = self_node
        .and_then(|s| s.country.as_deref())
        .is_some_and(|c| country_ll(c).is_some());

    NetworkVitals {
        total: peers.len() + 1,
        live: peers.iter().filter(|p| peer_live(p)).count() + 1,
        countries: country_set.len(),
        relay: peers.iter().filter(|p| p.relay_only).count(),
        private_net,
        you_pinned,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_natural_earth_rings_and_places_peers_by_country() {
        assert!(world_rings().len() >= 35, "expected Natural Earth world rings");
        assert!(country_ll("US").is_some());
        assert!(country_ll("IN").is_some());
        assert!(country_ll("GB").is_some());

        let me = SelfNodeRecord {
            node_id: "selfnode1234".into(),
            addr: "http://203.0.113.10:9180".into(),
            relay_only: false,
            scope: "public".into(),
            country: Some("US".into()),
            country_from: Some("observed".into()),
        };
        let peers = vec![
            TeamPeerRecord {
                node_id: "peerindia5678".into(),
                addr: "http://198.51.100.22:9180".into(),
                scope: "public".into(),
                country: Some("IN".into()),
                relay_only: false,
                role: "member".into(),
                can_write: true,
                compatible: true,
                healthy: true,
                last_seen_ms: 0,
                paused: false,
            },
            TeamPeerRecord {
                node_id: "peerlan99999".into(),
                addr: "http://192.168.1.44:9180".into(),
                scope: "private".into(),
                country: None,
                relay_only: true,
                role: "viewer".into(),
                can_write: false,
                compatible: true,
                healthy: false,
                last_seen_ms: 0,
                paused: false,
            },
        ];

        let placed = place_by_country(Some(&me), &peers);
        assert_eq!(placed.len(), 2);
        let us = placed.iter().find(|c| c.iso == "US").unwrap();
        assert_eq!(us.machines.len(), 2); // self + LAN peer mapped to self's location
        let v = network_vitals(Some(&me), &peers);
        assert_eq!(v.total, 3);
        assert_eq!(v.live, 3);
        assert_eq!(v.countries, 2);
        assert_eq!(v.relay, 1);
        assert!(v.you_pinned);
        assert_eq!(addr_host("http://203.0.113.10:9180"), "203.0.113.10");
        assert_eq!(reach_label(&peers[0]), "direct · same network");
        assert_eq!(reach_label(&peers[1]), "connected via relay");
    }
}

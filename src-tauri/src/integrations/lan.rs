// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! This computer's address on the local network, for a project's phone link (project links, phase 1,
//! `src/features/projects/model/projectSiteLinks.ts`): the address a phone on the same Wi-Fi uses to reach a site the
//! owner runs here. Nothing is sent: asking the system which interface it would use to reach another address is a
//! local decision, so this works offline.

use std::net::{IpAddr, Ipv4Addr, UdpSocket};

/// A private (home or office) IPv4 address: 10.x.x.x, 172.16-31.x.x or 192.168.x.x. A public, loopback or
/// link-local address is not one a phone on the Wi-Fi would use.
pub fn is_private_lan(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    a == 10 || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168)
}

/// The private address of the interface the system would use to reach the network, or `None` when there is none (no
/// Wi-Fi or cable, or only a public address).
pub fn lan_address_now() -> Option<Ipv4Addr> {
    // A UDP "connect" only chooses a route: no packet is sent, so no network is needed for the choice.
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("10.255.255.255:9").ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if is_private_lan(ip) => Some(ip),
        _ => {
            // A route out through a public address only: try the usual public target, which may pick another interface.
            let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
            socket.connect("192.0.2.1:9").ok()?;
            match socket.local_addr().ok()?.ip() {
                IpAddr::V4(ip) if is_private_lan(ip) => Some(ip),
                _ => None,
            }
        }
    }
}

/// The computer's local-network address as text, for a link a phone can open; `None` with no private network.
#[tauri::command]
pub fn lan_address() -> Option<String> {
    lan_address_now().map(|ip| ip.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fails if a public, loopback or link-local address is offered to a phone as the computer's own, or a private
    /// range is missed.
    #[test]
    fn only_private_networks_are_a_phone_link() {
        for private in [
            "10.0.0.5",
            "10.255.1.1",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.1.20",
            "192.168.0.1",
        ] {
            assert!(is_private_lan(private.parse().unwrap()), "{private}");
        }
        for other in [
            "8.8.8.8",
            "127.0.0.1",
            "169.254.3.4",
            "172.15.0.1",
            "172.32.0.1",
            "192.169.0.1",
            "100.64.0.1",
            "0.0.0.0",
        ] {
            assert!(!is_private_lan(other.parse().unwrap()), "{other}");
        }
    }

    /// Fails if the lookup panics, or answers an address that is not a private one.
    #[test]
    fn the_address_found_is_private_or_none() {
        if let Some(ip) = lan_address_now() {
            assert!(is_private_lan(ip), "{ip}");
        }
        assert!(lan_address().is_none_or(|text| text.parse::<Ipv4Addr>().is_ok()));
    }
}

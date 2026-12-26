//! Local LAN IPv4 discovery helper (`integrations/lan.rs` port — sends 0 packets).

#![deny(unsafe_code)]

use std::net::UdpSocket;

/// Determines the primary outbound LAN IPv4 address using a non-sending UDP route lookup.
pub fn local_lan_ipv4() -> Option<String> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    let addr = sock.local_addr().ok()?;
    let ip = addr.ip();
    if ip.is_loopback() || ip.is_unspecified() {
        return None;
    }
    Some(ip.to_string())
}

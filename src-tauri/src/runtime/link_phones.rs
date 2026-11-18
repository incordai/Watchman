// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! `link.phones.*`: the phones let in over the phone link, for the owner
//! without a window. On a desktop the owner lets a paired phone in from
//! Settings › Phones (the `phone_link_*` window commands in `link_local.rs`);
//! a cloud box (`watchman serve`) has no window, so the Incord gateway's
//! cloud-box device routes call these through `watchman-cli` on the box.
//! Owner only (`rpc.rs` OWNER_ONLY): a phone can't let itself or another in.
//! The list itself is `link_devices.rs`, the same one `link_local.rs` checks
//! every phone request against, so a change counts at once.

use serde::{Deserialize, Serialize};

use super::devices::Access;
use super::link_devices::{LinkDevice, LinkDeviceStore};
use super::rpc::{method, ErrorCode, Host, Method, NoParams, RpcError};

pub fn all() -> Vec<Method> {
    vec![
        method(
            "link.phones.list",
            "Owner only: the phones let in over the phone link, with what each may do.",
            list,
        ),
        method(
            "link.phones.allow",
            "Owner only: let the paired phone {id} (its relay device id) in as {name} with {access: read|full}, or change what it may do.",
            allow,
        ),
        method(
            "link.phones.forget",
            "Owner only: stop the phone {id} reaching this Watchman; it stays paired at the relay.",
            forget,
        ),
    ]
}

fn store(host: &dyn Host) -> Result<&LinkDeviceStore, RpcError> {
    host.link_devices()
        .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "this Watchman has no phone link"))
}

fn list(host: &dyn Host, _: NoParams) -> Result<Vec<LinkDevice>, RpcError> {
    Ok(store(host)?.list())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Allow {
    id: String,
    name: String,
    /// Required: what a phone may do is always chosen, never assumed.
    access: Access,
}

fn allow(host: &dyn Host, params: Allow) -> Result<LinkDevice, RpcError> {
    store(host)?
        .allow(&params.id, &params.name, params.access)
        .map_err(|e| RpcError::new(ErrorCode::InvalidParams, e))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Forget {
    id: String,
}

#[derive(Serialize)]
struct Forgotten {
    id: String,
    /// `false` when the phone wasn't let in.
    forgotten: bool,
}

fn forget(host: &dyn Host, params: Forget) -> Result<Forgotten, RpcError> {
    let forgotten = store(host)?
        .forget(&params.id)
        .map_err(|e| RpcError::new(ErrorCode::Internal, e))?;
    Ok(Forgotten {
        id: params.id,
        forgotten,
    })
}

#[cfg(test)]
mod tests {
    use super::super::rpc::tests::TestHost;
    use super::super::rpc::{call_as, Caller, Registry};
    use super::*;
    use serde_json::json;

    fn call(
        host: &TestHost,
        caller: &Caller,
        name: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, RpcError> {
        call_as(caller, name, params, &Registry::new(all()).unwrap(), host)
    }

    #[test]
    fn the_owner_lets_a_phone_in_and_the_link_sees_it_at_once() {
        let host = TestHost::new();
        let owner = Caller::Owner;
        let added = call(
            &host,
            &owner,
            "link.phones.allow",
            json!({"id": "dev_1", "name": "Ravi's phone", "access": "read"}),
        )
        .unwrap();
        assert_eq!(added["id"], "dev_1");
        assert_eq!(added["access"], "read");
        // The list the phone link checks each request against.
        let links = host.link_devices.as_deref().unwrap();
        assert_eq!(links.access_of("dev_1"), Some(Access::Read));

        call(
            &host,
            &owner,
            "link.phones.allow",
            json!({"id": "dev_1", "name": "Ravi's phone", "access": "full"}),
        )
        .unwrap();
        assert_eq!(links.access_of("dev_1"), Some(Access::Full));
        let listed = call(&host, &owner, "link.phones.list", json!({})).unwrap();
        assert_eq!(listed.as_array().unwrap().len(), 1);

        let gone = call(&host, &owner, "link.phones.forget", json!({"id": "dev_1"})).unwrap();
        assert_eq!(gone, json!({"id": "dev_1", "forgotten": true}));
        assert_eq!(links.access_of("dev_1"), None);
        let again = call(&host, &owner, "link.phones.forget", json!({"id": "dev_1"})).unwrap();
        assert_eq!(again["forgotten"], false);
    }

    #[test]
    fn a_phone_cannot_let_itself_or_another_in() {
        let host = TestHost::new();
        let phone = Caller::Device {
            id: "dev_9".into(),
            access: Access::Full,
        };
        for (name, params) in [
            (
                "link.phones.allow",
                json!({"id": "dev_9", "name": "me", "access": "full"}),
            ),
            ("link.phones.list", json!({})),
            ("link.phones.forget", json!({"id": "dev_1"})),
        ] {
            let refused = call(&host, &phone, name, params).unwrap_err();
            assert_eq!(refused.code, ErrorCode::Forbidden, "{name}");
        }
        assert_eq!(
            host.link_devices.as_deref().unwrap().access_of("dev_9"),
            None
        );
    }

    #[test]
    fn access_must_be_chosen_and_be_read_or_full() {
        let host = TestHost::new();
        let owner = Caller::Owner;
        assert!(call(
            &host,
            &owner,
            "link.phones.allow",
            json!({"id": "dev_1", "name": "Phone"})
        )
        .is_err());
        assert!(call(
            &host,
            &owner,
            "link.phones.allow",
            json!({"id": "dev_1", "name": "Phone", "access": "admin"})
        )
        .is_err());
        assert!(host.link_devices.as_deref().unwrap().list().is_empty());
    }
}

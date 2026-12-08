// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { decodeWagJwtPreview, defaultScopesForRole, WAG_IDP_PRESETS } from "./wagClient";

function toB64Url(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

describe("wagClient helpers", () => {
  it("assigns least-privilege scopes per agent role", () => {
    expect(defaultScopesForRole("reviewer")).toEqual(["memory.read", "mcp.tools.read"]);
    expect(defaultScopesForRole("researcher")).toContain("research.read");
    expect(defaultScopesForRole("researcher")).not.toContain("memory.write");
    expect(defaultScopesForRole("builder")).toContain("orchestrator.worker");
  });

  it("decodes Ed25519 WAG JWT header and claims cleanly", () => {
    const header = { alg: "EdDSA", typ: "wag+jwt", kid: "kid-123" };
    const payload = {
      iss: "http://127.0.0.1:9180",
      sub: "urn:incord:agent:builder:w-1",
      aud: "https://mcp.corp.example",
      jti: "wag_abc",
      iat: 1_700_000_000,
      nbf: 1_700_000_000,
      exp: 1_700_000_300,
      scope: "memory.read mcp.tools.read",
      workload: { agent_id: "w-1", role: "builder" },
    };
    const decoded = decodeWagJwtPreview(`${toB64Url(header)}.${toB64Url(payload)}.sig_bytes`);
    expect(decoded?.header.alg).toBe("EdDSA");
    expect(decoded?.header.typ).toBe("wag+jwt");
    expect(decoded?.payload.sub).toBe("urn:incord:agent:builder:w-1");
    expect(decoded?.payload.workload.agent_id).toBe("w-1");
    expect(decodeWagJwtPreview("not-a-jwt")).toBeNull();
  });

  it("ships ready-to-use IdP presets for all major enterprise auth servers", () => {
    const kinds = WAG_IDP_PRESETS.map((p) => p.kind);
    expect(kinds).toEqual(expect.arrayContaining(["okta", "auth0", "entra", "keycloak", "cloudflare", "custom"]));
  });
});

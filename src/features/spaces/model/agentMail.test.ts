// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  addressesOf,
  addressesProblem,
  blankAgentMail,
  blankResend,
  blankServer,
  parseDraft,
  resendProblem,
  resendRequest,
  serverProblem,
  serverRequest,
  serviceDomain,
  type ServerDraft,
} from "./agentMail";
import { CONNECTOR_KINDS, createRequest, draftProblem, parseConnectors } from "./connectors";

const secret = () => ["sample", "value", "for", "tests"].join("-");

const filled = (): ServerDraft => ({
  ...blankServer(),
  address: "Me@Mail.example",
  smtpHost: "smtp.mail.example",
  smtpUser: "me@mail.example",
  smtpPassword: secret(),
  imapHost: "imap.mail.example",
  imapUser: "me@mail.example",
  imapPassword: secret(),
});

describe("email for agents: the forms", () => {
  it("checks each field of a mail server in plain words", () => {
    expect(serverProblem(filled())).toBeNull();
    expect(serverProblem({ ...filled(), address: "me" })).toMatch(/email address/);
    expect(serverProblem({ ...filled(), smtpHost: "http://smtp.mail.example" })).toMatch(/SMTP server/);
    expect(serverProblem({ ...filled(), imapPort: "99999" })).toMatch(/IMAP port/);
    expect(serverProblem({ ...filled(), imapPassword: "" })).toMatch(/IMAP password/);
    expect(serverProblem({ ...filled(), smtpPassword: "a\nb" })).toMatch(/SMTP password/);
    expect(serverProblem({ ...filled(), folder: 'IN"BOX' })).toMatch(/folder/);
  });

  it("keeps the passwords apart from the public settings, which hold no secret", () => {
    const request = serverRequest(filled());
    expect(request).toMatchObject({ kind: "agent_mail", auth: "server", label: "Mail server · me@mail.example" });
    expect(request.secrets).toEqual({ SMTP_PASSWORD: secret(), IMAP_PASSWORD: secret() });
    const shown = JSON.stringify(request.config);
    expect(shown).not.toContain(secret());
    expect(shown).not.toMatch(/password|secret|token|key/i);
    expect(request.config).toMatchObject({ smtp_port: 465, imap_port: 993, smtp_security: "tls" });
  });

  it("asks Resend for a key and a receiving domain, the key kept apart", () => {
    expect(resendProblem(blankResend())).toMatch(/API key/);
    const draft = { apiKey: ` ${secret()} `, domain: "ABC123.resend.example", accountEmail: "" };
    expect(resendProblem(draft)).toBeNull();
    expect(resendProblem({ ...draft, accountEmail: "nope" })).toMatch(/account's email/);
    const request = resendRequest(draft);
    expect(request.secrets).toEqual({ RESEND_API_KEY: secret() });
    expect(JSON.stringify(request.config)).not.toContain(secret());
    expect(request.config).toEqual({ domain: "abc123.resend.example", addresses: [] });
  });

  it("wants each owner address on the connection's domain, once, with a one-line name", () => {
    const one = (address: string, name = "") => ({ address, name, access: {} });
    expect(addressesProblem([one("info@mail.example", "Info"), one("support@mail.example")], "mail.example")).toBeNull();
    expect(addressesProblem([one("info@other.example")], "mail.example")).toMatch(/not on mail\.example/);
    expect(addressesProblem([one("a@mail.example"), one("A@mail.example")], "mail.example")).toMatch(/twice/);
    expect(addressesProblem([one("a@mail.example", "Bad\nName")], "mail.example")).toMatch(/one short line/);
  });
});

describe("email for agents: a connector like the others", () => {
  it("is a kind of the connector dialog, saved through connector_create with its secrets apart", () => {
    expect(CONNECTOR_KINDS.map((k) => k.id)).toContain("agent_mail");
    const draft = { kind: "agent_mail" as const, value: { ...blankAgentMail(), server: filled() } };
    expect(draftProblem(draft)).toBeNull();
    const request = createRequest(draft);
    expect(request).toMatchObject({ kind: "agent_mail", auth: "server", label: "Mail server · me@mail.example" });
    expect(Object.keys(request.secrets)).toEqual(["SMTP_PASSWORD", "IMAP_PASSWORD"]);
    const resend = { kind: "agent_mail" as const, value: { ...blankAgentMail(), way: "resend" as const } };
    expect(draftProblem(resend)).toMatch(/API key/);
  });

  it("is listed with the others, its addresses and every switch read from its public settings, off unless set", () => {
    const [service] = parseConnectors({
      connectors: [
        {
          id: "c1",
          kind: "agent_mail",
          auth: "server",
          label: "Mail server · me@mail.example",
          config: { address: "me@mail.example", addresses: [{ address: "info@mail.example", name: "Info", access: { session: { read: true } } }, { name: "no address" }] },
        },
      ],
    });
    expect(service).toMatchObject({ id: "c1", kind: "agent_mail", auth: "server" });
    const addresses = addressesOf(service!);
    expect(addresses).toHaveLength(1);
    expect(addresses[0]!.access).toEqual({ session: { read: true, reply: false } });
    expect(serviceDomain(service!)).toBe("mail.example");
    expect(serviceDomain({ auth: "resend", config: { domain: "ABC.resend.example" } })).toBe("abc.resend.example");
  });

  it("reads a draft and drops one with no id", () => {
    expect(parseDraft({ id: "draft-1", from: "info@mail.example", to: "c@client.example", subject: "Re", body: "Hi", createdMs: 5 })).toMatchObject({ id: "draft-1", createdMs: 5 });
    expect(parseDraft({ from: "x" })).toBeNull();
    expect(parseDraft(null)).toBeNull();
  });
});

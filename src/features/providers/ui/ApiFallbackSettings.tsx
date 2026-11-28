// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { apiSourcesSnapshot, refreshApiSources, subscribeApiSources } from "../../settings/model/apiSources";
import { Select } from "../../settings/ui/settingsControls";
import { Block, Card, INPUT, PRIMARY_BUTTON, Row, SECONDARY_BUTTON } from "../../team/ui/parts";
import { addApiService, loadApiFallback, moved, saveApiFallback, withEntry, type ApiService } from "../model/apiFallback";

const ERROR_KEY = "providers:api-fallback";
const PICK = "__pick__";
const EMPTY_SERVICE: ApiService = { name: "", group: "", format: "openai", url: "", key_env: "", model: "" };

/**
 * WHEN AN API FAILS, and MORE FREE API SERVICES (the owner, 2026-11-27; `model/apiFallback.ts`). The fallback list: the
 * API models a failed API turn tries first, in order, before every other API and then the CLIs; any model of a service
 * with its key, a router's free ones included. The Free API services: add a service (a free endpoint) by its address,
 * format, model and the NAME of the variable for its key; its key field then shows above, under Incode.
 */
export function ApiFallbackSettings() {
  const sources = useSyncExternalStore(subscribeApiSources, apiSourcesSnapshot, apiSourcesSnapshot);
  const [entries, setEntries] = useState<string[] | null>(null);

  useEffect(() => {
    loadApiFallback().then(setEntries, (reason) => {
      setEntries([]);
      reportError(ERROR_KEY, "Couldn't read the API fallback", {
        say: "The API fallback list could not be read. Try again in a moment.",
        details: reasonText(reason),
      });
    });
  }, []);

  const save = useCallback((next: string[]) => {
    setEntries(next);
    saveApiFallback(next).then(
      () => clearError(ERROR_KEY),
      (reason) =>
        reportError(ERROR_KEY, "Couldn't save the API fallback", {
          say: "The API fallback list was not saved.",
          details: reasonText(reason),
        }),
    );
  }, []);

  const labelOf = (value: string) =>
    sources.flatMap((s) => s.models.map((m) => ({ ...m, title: s.title }))).find((m) => m.value === value);
  const options = [
    { value: PICK, label: "Add a model to try…" },
    ...sources.flatMap((s) =>
      s.models.map((m) => ({ value: m.value, label: m.label, group: m.group ?? s.title })),
    ),
  ];

  return (
    <>
      <Card title="When an API fails" description="Incode tries these first, in order, then every other API with a key, then the agent CLIs.">
        {(entries ?? []).map((entry, index) => {
          const known = labelOf(entry);
          return (
            <Row key={entry} label={known ? `${known.title}: ${known.label}` : entry}>
              <div className="flex gap-1">
                <button type="button" className={SECONDARY_BUTTON} aria-label={`Move ${entry} up`} onClick={() => save(moved(entries ?? [], index, -1))}>↑</button>
                <button type="button" className={SECONDARY_BUTTON} aria-label={`Move ${entry} down`} onClick={() => save(moved(entries ?? [], index, 1))}>↓</button>
                <button type="button" className={SECONDARY_BUTTON} onClick={() => save((entries ?? []).filter((e) => e !== entry))}>Remove</button>
              </div>
            </Row>
          );
        })}
        <Row label={sources.length ? "Add fallback model" : "No API service has a key yet: save one in API keys above"}>
          {sources.length ? (
            <Select
              label="Add a fallback model"
              value={PICK}
              options={options}
              onOpen={() => void refreshApiSources()}
              onChange={(value) => value !== PICK && save(withEntry(entries ?? [], value))}
            />
          ) : null}
        </Row>
      </Card>

      <CustomApiEndpointsCard />
    </>
  );
}

function CustomApiEndpointsCard() {
  const [service, setService] = useState<ApiService>(EMPTY_SERVICE);
  const [added, setAdded] = useState<string | null>(null);

  const add = () => {
    addApiService(service).then(
      () => {
        clearError(ERROR_KEY);
        setAdded(service.group);
        setService(EMPTY_SERVICE);
        void refreshApiSources();
      },
      (reason) =>
        reportError(ERROR_KEY, "Couldn't add the API service", {
          say: "The API service was not added. Check its fields.",
          details: reasonText(reason),
        }),
    );
  };
  const field = (key: keyof ApiService, label: string, placeholder: string) => (
    <label className="flex flex-col gap-1 text-xs text-content/70">
      {label}
      <input
        className={INPUT}
        value={service[key]}
        placeholder={placeholder}
        onChange={(e) => setService({ ...service, [key]: e.target.value })}
      />
    </label>
  );

  return (
    <Card
      title="Custom API endpoints"
      description="Register an OpenAI- or Anthropic-compatible API endpoint for Incode (for example, a free router or self-hosted gateway). Once added, save its key in API keys above under Incode."
    >
      <Block>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {field("group", "Heading", "Free NIM")}
          {field("name", "Name (lower-case)", "free-nim")}
          {field("url", "Address (https)", "https://…/v1/chat/completions")}
          {field("model", "Model id", "vendor/model")}
          {field("key_env", "Key variable name", "FREE_NIM_KEY")}
          <label className="flex flex-col gap-1 text-xs text-content/70">
            Format
            <Select
              label="Format"
              value={service.format}
              options={[
                { value: "openai", label: "Chat completions" },
                { value: "anthropic", label: "Messages" },
              ]}
              onChange={(value) => setService({ ...service, format: value === "anthropic" ? "anthropic" : "openai" })}
            />
          </label>
        </div>
        <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
          <button type="button" className={PRIMARY_BUTTON} onClick={add}>Add service</button>
          {added ? <span className="text-xs text-content/70">Added {added}: save its key in API keys above.</span> : null}
        </div>
      </Block>
    </Card>
  );
}

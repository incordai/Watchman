// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { OfflineBadge } from "../../../shared/ui/OfflineBadge";
import { isOfflineError, useReportInlineError } from "../../notifications/model/networkStatus";
import { InboxProviderMark } from "../../inbox/ui/InboxProviderMark";
import { ProjectNotificationSettings } from "../../notifications/ui/ProjectNotificationSettings";
import type { RecentProject } from "../../projects/model/recents";
import { githubStatus, type GithubStatus } from "../../inbox/model/githubTasks";
import {
  disconnectGitlab,
  gitlabConnected,
  saveGitlabConfig,
} from "../../inbox/model/gitlab";
import {
  azureDevOpsConnected,
  disconnectAzureDevOps,
  saveAzureDevOpsConfig,
  type AzureDevOpsStatus,
} from "../../inbox/model/azureDevOps";
import { JiraSettings } from "./JiraSettings";
import { LinearSettings } from "./LinearSettings";
import { GithubConnect } from "../../automations/ui/builtin/GithubConnect";
import { Group, RevealedSetting, Row, settingDomId, SettingsTabs } from "./settingsControls";
import { TokenUrlConnection } from "./TokenConnectionSettings";
import {
  useTokenConnection,
  type TokenConnectionStatus,
} from "./useTokenConnection";

/**
 * Settings › Inbox: per-project notifications, then one card per inbox source
 * (GitHub through its CLI; GitLab, ADO and Linear by token, kept in the
 * system's credential store, through `useTokenConnection.ts` and
 * `LinearSettings.tsx`; Jira in `JiraSettings.tsx`). Shown by
 * `SettingsView.tsx` for the `inbox` section; the sources' own calls live in
 * `features/inbox/model`.
 */
export function InboxPage({
  cwd,
  recents,
  notificationProjectPath,
  notificationSettingsRequest,
}: {
  cwd: string;
  recents?: RecentProject[];
  notificationProjectPath?: string | null;
  notificationSettingsRequest?: number;
}) {
  const revealed = useContext(RevealedSetting);
  return (
    <SettingsTabs
      label="Inbox sections"
      tabs={[
        {
          id: "notifications",
          label: "Notifications",
          settingIds: ["project-notifications"],
          content: (
            <div
              id={settingDomId("project-notifications")}
              data-setting-id="project-notifications"
            >
              <ProjectNotificationSettings
                cwd={cwd}
                recents={recents}
                notificationProjectPath={notificationProjectPath}
                notificationSettingsRequest={notificationSettingsRequest}
                highlighted={revealed === "project-notifications"}
              />
            </div>
          ),
        },
        {
          id: "github",
          label: "GitHub",
          icon: <InboxProviderMark provider="github" className="size-3.5 shrink-0" />,
          description: "Pull requests, reviews, and issues, read through the GitHub CLI.",
          settingIds: ["github"],
          content: (
            <div className="space-y-4">
              <GithubConnect />
              <Group
                id="github"
                title="GitHub CLI (Inbox)"
                description="Pull requests, reviews, and issues, read through the GitHub CLI."
              >
                <GithubSettings />
              </Group>
            </div>
          ),
        },
        {
          id: "gitlab",
          label: "GitLab",
          icon: <InboxProviderMark provider="gitlab" className="size-3.5 shrink-0" />,
          description: "Merge requests from GitLab.com or a self-managed instance.",
          settingIds: ["gitlab"],
          content: (
            <Group
              id="gitlab"
              title="GitLab"
              description="Merge requests from GitLab.com or a self-managed instance."
            >
              <GitlabSettings />
            </Group>
          ),
        },
        {
          id: "azuredevops",
          label: "ADO",
          icon: <InboxProviderMark provider="azuredevops" className="size-3.5 shrink-0" />,
          description: "Pull requests and Boards work items from your ADO organization.",
          settingIds: ["azuredevops"],
          content: (
            <Group
              id="azuredevops"
              title="ADO"
              description="Pull requests and Boards work items from your ADO organization."
            >
              <AzureDevOpsSettings />
            </Group>
          ),
        },
        {
          id: "jira",
          label: "Jira",
          icon: <InboxProviderMark provider="jira" className="size-3.5 shrink-0" />,
          description: "Jira Cloud issues from the projects you pick.",
          settingIds: ["jira"],
          content: (
            <Group
              id="jira"
              title="Jira"
              description="Jira Cloud issues from the projects you pick."
            >
              <JiraSettings />
            </Group>
          ),
        },
        {
          id: "linear",
          label: "Linear",
          icon: <InboxProviderMark provider="linear" className="size-3.5 shrink-0" />,
          description: "Issues assigned to you, from the teams you pick.",
          settingIds: ["linear"],
          content: (
            <Group
              id="linear"
              title="Linear"
              description="Issues assigned to you, from the teams you pick."
            >
              <LinearSettings />
            </Group>
          ),
        },
      ]}
    />
  );
}

function GithubSettings() {
  const [status, setStatus] = useState<GithubStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const checkStatus = useCallback(async () => {
    const generation = ++request.current;
    setChecking(true);
    setError(null);
    try {
      const next = await githubStatus();
      if (generation === request.current) setStatus(next);
    } catch (err: unknown) {
      if (generation === request.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (generation === request.current) setChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkStatus();
    return () => {
      request.current += 1;
    };
  }, [checkStatus]);

  const description = status?.connected
    ? "GitHub CLI is installed and authenticated. Watchman uses it for GitHub inbox items."
    : status?.installed
      ? "Run gh auth login in a terminal, complete the sign-in flow, then check again."
      : "Install GitHub CLI from cli.github.com, run gh auth login in a terminal, then check again.";
  const label = checking
    ? "Checking"
    : status?.connected
      ? "Connected"
      : status?.installed
        ? "Sign in required"
        : "Not installed";

  useReportInlineError("inbox:github-status", "GitHub connection issue", error);
  const offline = Boolean(error && isOfflineError(error));

  return (
    <>
      <Row label="Connection" description={description}>
        {offline ? <OfflineBadge compact /> : <span className="text-[12px] text-content/50">{label}</span>}
        {!checking && !status?.installed ? (
          <SecondaryButton
            onClick={() => {
              void openUrl("https://cli.github.com/").catch(() => {});
            }}
          >
            Installation guide
          </SecondaryButton>
        ) : null}
        <SecondaryButton onClick={() => void checkStatus()} disabled={checking}>
          {checking ? "Checking" : "Check again"}
        </SecondaryButton>
      </Row>
    </>
  );
}

function GitlabSettings() {
  const connection = useTokenConnection({
    initialUrl: "https://gitlab.com",
    status: gitlabConnected,
    save: saveGitlabConfig,
    disconnect: disconnectGitlab,
  });
  return (
    <TokenUrlConnection
      description="Connect GitLab.com or a self-managed GitLab instance. Use a personal access token with API access; the token is kept in your system's credential store and Disconnect deletes it."
      urlLabel="GitLab URL"
      urlPlaceholder="https://gitlab.com"
      tokenLabel="GitLab access token"
      tokenPlaceholder="glpat-…"
      connection={connection}
    />
  );
}

/** ADO answers an empty URL when it has none; the card keeps the one it shows. */
function adoStatus(status: AzureDevOpsStatus): TokenConnectionStatus {
  return { connected: status.connected, url: status.url || undefined };
}

function AzureDevOpsSettings() {
  const connection = useTokenConnection({
    initialUrl: "https://dev.azure.com/myorg",
    status: () => azureDevOpsConnected().then(adoStatus),
    save: saveAzureDevOpsConfig,
    disconnect: (url) => disconnectAzureDevOps(url).then(adoStatus),
  });
  return (
    <TokenUrlConnection
      description="Connect your ADO organization with a personal access token (Boards + Repos read & write for comments). The token is kept in your system's credential store and Disconnect deletes it."
      urlLabel="Azure DevOps organization URL"
      urlPlaceholder="https://dev.azure.com/myorg"
      tokenLabel="Azure DevOps personal access token"
      tokenPlaceholder="PAT…"
      connection={connection}
    />
  );
}

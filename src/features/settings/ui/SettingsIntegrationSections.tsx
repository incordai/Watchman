// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactNode } from "react";
import { AgentsPage } from "./AgentsSettings";
import { DesignModelsSettings } from "./DesignModelsSettings";
import { ServicesPage } from "./ServicesPage";
import { ProjectSitesPage } from "./ProjectSitesPage";
import { ProjectSecretsPage } from "./ProjectSecretsPage";
import { InboxPage } from "./InboxSettings";
import { ProvidersPage } from "./ProvidersPage";
import { VoicePage } from "../../voice/ui/VoicePage";
import { SettingsGesturesPage } from "./SettingsGesturesPage";
import { ProfilePage } from "../../profile/ui/ProfilePage";
import { PhonesPage } from "../../phones/ui/PhonesPage";
import { PermissionsPage } from "../../permissions/ui/PermissionsPage";
import { TeamSettingsPage } from "../../team/ui/TeamSettingsPage";
import { AccountPage } from "../../account/ui/AccountPage";
import { CompaniesPage } from "../../spaces/ui/CompaniesPage";
import { ConnectorsPage } from "../../spaces/ui/ConnectorsPage";
import { ConnectorAssistantPermissions } from "./ConnectorAssistantPermissions";
import { ResearchSettingsPage } from "./ResearchSettings";
import { LocalModelsSettings } from "./LocalModelsSettings";
import { isSettingsSectionShown, type SettingsSectionId } from "../model/settings";
import type { RecentProject } from "../../projects/model/recents";

export type IntegrationSectionProps = {
  section: SettingsSectionId;
  cwd: string;
  recents?: RecentProject[];
  notificationProjectPath: string | null;
  notificationSettingsRequest: number;
  onSelectSection?: (section: SettingsSectionId) => void;
  secretsProjectPath?: string | null;
  onOpenProjectSecrets?: (folder: string) => void;
};

function renderAgentAndProjectSection(props: IntegrationSectionProps): ReactNode {
  switch (props.section) {
    case "agents":
      return <AgentsPage />;
    case "services":
      return <ServicesPage />;
    case "project-sites":
      return <ProjectSitesPage recents={props.recents} onOpenSecrets={props.onOpenProjectSecrets} />;
    case "project-secrets":
      return (
        <ProjectSecretsPage
          cwd={props.secretsProjectPath || props.cwd}
          recents={props.recents}
        />
      );
    case "design":
      return <DesignModelsSettings />;
    case "research":
      return <ResearchSettingsPage />;
    case "voice":
      return <VoicePage />;
    case "gestures":
      return <SettingsGesturesPage />;
    case "local-models":
      return <LocalModelsSettings />;
    case "providers":
      return <ProvidersPage cwd={props.cwd} recents={props.recents} />;
    default:
      return null;
  }
}

function renderAccountAndTeamSection(props: IntegrationSectionProps): ReactNode {
  switch (props.section) {
    case "profile":
      return <ProfilePage />;
    case "phones":
      return <PhonesPage />;
    case "permissions":
      return <PermissionsPage />;
    case "account":
      return <AccountPage />;
    case "connectors":
      return (
        <div className="space-y-6">
          <ConnectorAssistantPermissions />
          <ConnectorsPage />
        </div>
      );
    case "companies":
      return (
        <CompaniesPage
          onOpenConnectors={
            isSettingsSectionShown("connectors")
              ? () => props.onSelectSection?.("connectors")
              : undefined
          }
        />
      );
    case "team":
      return <TeamSettingsPage />;
    case "inbox":
      return (
        <InboxPage
          cwd={props.cwd}
          recents={props.recents}
          notificationProjectPath={props.notificationProjectPath}
          notificationSettingsRequest={props.notificationSettingsRequest}
        />
      );
    default:
      return null;
  }
}

export function renderIntegrationSettingsSection(props: IntegrationSectionProps): ReactNode {
  return renderAgentAndProjectSection(props) ?? renderAccountAndTeamSection(props);
}

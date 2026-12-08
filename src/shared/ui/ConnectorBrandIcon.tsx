// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { SVGProps } from "react";

export type ConnectorBrandId =
  | "whatsapp"
  | "gmail"
  | "email"
  | "x"
  | "github"
  | "linkedin"
  | "telegram"
  | "discord"
  | "calendar"
  | "apple_calendar"
  | "google_calendar";

export const CONNECTOR_BRAND_META: Record<
  ConnectorBrandId,
  { label: string; accentClass: string; badgeBgClass: string }
> = {
  whatsapp: {
    label: "WhatsApp",
    accentClass: "text-[#25D366]",
    badgeBgClass: "bg-[#25D366]/15 border-[#25D366]/35",
  },
  gmail: {
    label: "Gmail",
    accentClass: "text-[#EA4335]",
    badgeBgClass: "bg-[#EA4335]/15 border-[#EA4335]/35",
  },
  email: {
    label: "Email",
    accentClass: "text-sky-500",
    badgeBgClass: "bg-sky-500/15 border-sky-500/35",
  },
  x: {
    label: "X",
    accentClass: "text-content",
    badgeBgClass: "bg-content/10 border-content/25",
  },
  github: {
    label: "GitHub",
    accentClass: "text-content",
    badgeBgClass: "bg-content/10 border-content/25",
  },
  linkedin: {
    label: "LinkedIn",
    accentClass: "text-[#0A66C2]",
    badgeBgClass: "bg-[#0A66C2]/15 border-[#0A66C2]/35",
  },
  telegram: {
    label: "Telegram",
    accentClass: "text-[#26A5E4]",
    badgeBgClass: "bg-[#26A5E4]/15 border-[#26A5E4]/35",
  },
  discord: {
    label: "Discord",
    accentClass: "text-[#5865F2]",
    badgeBgClass: "bg-[#5865F2]/15 border-[#5865F2]/35",
  },
  calendar: {
    label: "Calendar",
    accentClass: "text-amber-500",
    badgeBgClass: "bg-amber-500/15 border-amber-500/35",
  },
  apple_calendar: {
    label: "Apple Calendar",
    accentClass: "text-[#FF3B30]",
    badgeBgClass: "bg-[#FF3B30]/15 border-[#FF3B30]/35",
  },
  google_calendar: {
    label: "Google Calendar",
    accentClass: "text-[#4285F4]",
    badgeBgClass: "bg-[#4285F4]/15 border-[#4285F4]/35",
  },
};

export function normalizeConnectorBrand(raw: string): ConnectorBrandId {
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (key in CONNECTOR_BRAND_META) return key as ConnectorBrandId;
  if (key === "twitter") return "x";
  if (key === "mail" || key === "imap" || key === "smtp") return "email";
  if (key === "gcal") return "google_calendar";
  if (key === "ical" || key === "macos_calendar") return "apple_calendar";
  return "email";
}

export interface ConnectorBrandIconProps extends SVGProps<SVGSVGElement> {
  brand: string;
}

/** Crisp brand icon for every assistant connector (WhatsApp, Gmail, X, GitHub, LinkedIn, Telegram, Calendars). */
export function ConnectorBrandIcon({ brand, className = "size-4", ...rest }: ConnectorBrandIconProps) {
  const id = normalizeConnectorBrand(brand);
  switch (id) {
    case "whatsapp":
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" data-connector-icon="whatsapp" className={className} {...rest}>
          <circle cx="12" cy="12" r="10" fill="#25D366" />
          <path
            d="M16.6 14.3c-.2-.1-1.3-.6-1.5-.7-.2-.1-.3-.1-.5.1-.1.2-.6.7-.7.9-.1.1-.3.2-.5.1-.2-.1-1-.4-1.9-1.2-.7-.6-1.2-1.4-1.3-1.6-.1-.2 0-.3.1-.4l.3-.4c.1-.1.1-.2.2-.4.1-.1 0-.3 0-.4 0-.1-.5-1.2-.7-1.6-.2-.4-.4-.4-.5-.4h-.4c-.2 0-.4.1-.6.3-.2.2-.8.8-.8 1.9s.8 2.2.9 2.3c.1.2 1.6 2.5 3.9 3.5.5.2 1 .4 1.3.5.5.2 1 .1 1.4.1.4-.1 1.3-.5 1.5-1 .2-.5.2-.9.1-1-.1-.1-.2-.1-.4-.2Z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case "gmail":
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" data-connector-icon="gmail" className={className} {...rest}>
          <rect x="2" y="4" width="20" height="16" rx="3" fill="#FFFFFF" stroke="#E5E7EB" strokeWidth="1" />
          <path d="M3.5 6.5 12 12.75 20.5 6.5" stroke="#EA4335" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M4 18.5V7.5L12 13.2 20 7.5v11" stroke="#4285F4" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" opacity="0.25" />
          <path d="M3.5 6.5V18" stroke="#4285F4" strokeWidth="2.2" strokeLinecap="round" />
          <path d="M20.5 6.5V18" stroke="#34A853" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      );
    case "x":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" data-connector-icon="x" className={className} {...rest}>
          <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77Z" />
        </svg>
      );
    case "github":
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" data-connector-icon="github" className={className} {...rest}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12 2C6.477 2 2 6.588 2 12.248c0 4.528 2.865 8.37 6.839 9.726.5.095.682-.222.682-.494 0-.244-.009-.89-.014-1.747-2.782.619-3.369-1.374-3.369-1.374-.455-1.184-1.11-1.499-1.11-1.499-.908-.636.069-.623.069-.623 1.003.072 1.531 1.055 1.531 1.055.892 1.567 2.341 1.114 2.91.852.091-.663.349-1.115.635-1.371-2.22-.259-4.555-1.138-4.555-5.066 0-1.119.39-2.034 1.029-2.75-.103-.259-.446-1.303.098-2.717 0 0 .84-.275 2.75 1.051A9.38 9.38 0 0 1 12 6.956c.85.004 1.705.118 2.504.346 1.909-1.326 2.748-1.051 2.748-1.051.546 1.414.202 2.458.1 2.717.64.716 1.028 1.631 1.028 2.75 0 3.938-2.339 4.804-4.566 5.058.359.317.679.942.679 1.899 0 1.371-.012 2.477-.012 2.814 0 .274.18.594.688.493C19.138 20.614 22 16.774 22 12.248 22 6.588 17.523 2 12 2Z"
          />
        </svg>
      );
    case "linkedin":
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" data-connector-icon="linkedin" className={className} {...rest}>
          <rect x="2" y="2" width="20" height="20" rx="4" fill="#0A66C2" />
          <path d="M7.5 10v7M7.5 7.2v.1M11.5 17v-4.2c0-1.5 1-2.5 2.3-2.5s2.2.9 2.2 2.5V17M11.5 10v7" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "telegram":
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" data-connector-icon="telegram" className={className} {...rest}>
          <circle cx="12" cy="12" r="10" fill="#26A5E4" />
          <path d="M17.2 7.4 15.1 16.8c-.2.7-.6.9-1.2.5l-3.2-2.4-1.5 1.5c-.2.2-.3.3-.7.3l.2-3.3 6-5.4c.3-.2-.1-.4-.4-.1l-7.4 4.7-3.2-1c-.7-.2-.7-.7.1-1L16.3 6.5c.6-.2 1.1.1.9.9Z" fill="#FFFFFF" />
        </svg>
      );
    case "discord":
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" data-connector-icon="discord" className={className} {...rest}>
          <circle cx="12" cy="12" r="10" fill="#5865F2" />
          <path
            d="M16.5 8.6a10.4 10.4 0 0 0-2.6-.8l-.3.6a9.6 9.6 0 0 0-3.2 0l-.3-.6a10.4 10.4 0 0 0-2.6.8C5.9 11 5.4 13.4 5.7 15.7c1.1.8 2.1 1.3 3.2 1.6l.7-1.1a6.7 6.7 0 0 1-1-.5l.2-.2c2 .9 4.4.9 6.4 0l.2.2a6.7 6.7 0 0 1-1 .5l.7 1.1c1.1-.3 2.1-.8 3.2-1.6.3-2.6-.5-5-1.8-7.1ZM9.8 14.3c-.6 0-1.1-.6-1.1-1.3s.5-1.3 1.1-1.3 1.1.6 1.1 1.3-.5 1.3-1.1 1.3Zm4.4 0c-.6 0-1.1-.6-1.1-1.3s.5-1.3 1.1-1.3 1.1.6 1.1 1.3-.5 1.3-1.1 1.3Z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case "apple_calendar":
    case "google_calendar":
    case "calendar": {
      const headerFill = id === "apple_calendar" ? "#FF3B30" : id === "google_calendar" ? "#4285F4" : "#F59E0B";
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" data-connector-icon={id} className={className} {...rest}>
          <rect x="3" y="4" width="18" height="17" rx="3" fill="#FFFFFF" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.2" />
          <path d="M3 7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v2.5H3V7Z" fill={headerFill} />
          <path d="M8 2.5v3M16 2.5v3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <text x="12" y="17.2" textAnchor="middle" fontSize="8" fontWeight="700" fill="#1F2937">
            31
          </text>
        </svg>
      );
    }
    case "email":
    default:
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" data-connector-icon="email" className={className} {...rest}>
          <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
          <path d="M3.5 6.5 12 13l8.5-6.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
  }
}

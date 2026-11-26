// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Component, type ErrorInfo, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { SecondaryButton } from "../shared/ui/SecondaryButton";
import { reapWindow } from "./model/windowReap";

/** App's own unload listeners went with it, so the error screen reaps. */
const reapOnUnload = () => void reapWindow();

type Props = { children: ReactNode };
type State = { error: Error | null; componentStack: string };

/**
 * The last line of defence for a render error. Without it React unmounts the
 * whole tree and the window goes blank, with no message and no way back but
 * restarting the app.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: "" };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    this.setState({ componentStack: info.componentStack ?? "" });
    console.error("[watchman] render error", error, info.componentStack);
    const err = error instanceof Error ? error : new Error(String(error));
    void Promise.resolve(
      invoke("insi_errors_report_frontend", {
        title: err.name || "RenderError",
        message: err.message || String(error),
        stack: [err.stack, info.componentStack?.trim()].filter(Boolean).join("\n\n") || null,
      }),
    ).catch(() => undefined);
    this.listen(true);
  }

  componentWillUnmount() {
    this.listen(false);
  }

  private listen(on: boolean) {
    for (const type of ["pagehide", "beforeunload"] as const) {
      if (on) window.addEventListener(type, reapOnUnload);
      else window.removeEventListener(type, reapOnUnload);
    }
  }

  private retry = () => {
    this.listen(false);
    this.setState({ error: null, componentStack: "" });
  };

  private reload = () => {
    // Save the window and stop its agents first, as a normal reload does.
    this.listen(false);
    void reapWindow().finally(() => window.location.reload());
  };

  private details() {
    const { error, componentStack } = this.state;
    return [error?.stack ?? String(error), componentStack.trim()]
      .filter(Boolean)
      .join("\n\n");
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div
        role="alert"
        className="flex h-screen w-screen items-center justify-center bg-background-base p-6 text-content"
      >
        <div className="flex max-w-[560px] flex-col gap-3">
          <h1 className="text-[15px] font-medium">Watchman hit an error</h1>
          <p className="text-[13px] text-content/70">
            Part of the window failed to draw. Try again, or reload the window.
          </p>
          <pre className="max-h-[240px] overflow-auto rounded-md border border-content/10 p-3 text-[12px] whitespace-pre-wrap text-content/80">
            {error.message || String(error)}
          </pre>
          <div className="flex gap-2">
            <SecondaryButton onClick={this.reload}>Reload window</SecondaryButton>
            <SecondaryButton onClick={this.retry}>Try again</SecondaryButton>
            <SecondaryButton
              onClick={() =>
                void navigator.clipboard?.writeText(this.details()).catch(() => undefined)
              }
            >
              Copy details
            </SecondaryButton>
          </div>
        </div>
      </div>
    );
  }
}

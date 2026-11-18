// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { openLink } from "../../browser/model/openLink";
import { itemsThatWorkHere } from "../../../platform/web/surface";
import {
  createContext,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { harden } from "rehype-harden";
import {
  Block,
  CodeBlock,
  Streamdown,
  StreamdownContext,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  detectTextDirection,
  useIsCodeFenceIncomplete,
  type BlockProps,
  type Components,
} from "streamdown";
import type { Pluggable, PluggableList } from "unified";
import { ExplorerMenu, type ExplorerMenuItem } from "../../files/ui/ExplorerMenu";
import { FileActionError } from "../../files/ui/FileActionError";
import { FileTypeIcon } from "../../files/ui/FileTypeIcon";
import { boundedCode } from "../../files/editor/codeHighlightPlugin";
import { createLazyMermaidPlugin } from "../../files/editor/mermaidPlugin";
import {
  displayPath,
  isExtensionlessFileName,
  resolveDocumentImage,
  resolveWorkspaceFileReference,
} from "../../../shared/lib/paths";
import type { EditorNavigation, OpenFileFn } from "../../search/model/search";
import { remarkWorkspaceFileLinks } from "../../files/model/markdownFileLinks";
import { isAtxHeadingLine } from "../../files/model/markdownSource";
import { useColorScheme } from "../../../shared/hooks/useColorScheme";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { copyText } from "../../../platform/tauri/clipboard";
import { openPathWithDefaultApp, revealPath } from "../../../platform/tauri/fs";
import { INBOX_MEDIA_PREFIXES, isInboxMediaUrl } from "../../inbox/model/inboxMedia";
import { isNoteImagePath } from "../../notes";
import { IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import { InboxMedia } from "../../inbox/ui/InboxMedia";
import { Globe } from "../../../shared/ui/icons";
import { siteIcon, siteOf } from "../model/linkPreview";
import { DocumentImage, ImageAltText } from "./DocumentImage";
import {
  rehypeHoldImageSources,
  rehypeRestoreImageSources,
} from "./documentImageSources";
import { rehypeHardBreaks } from "./hardBreaks";
import { InsightCard } from "./InsightCard";
import { parseInsightBlocks, readInsightBlock } from "./insightBlocks";
import { rehypeWordFade, usePacedText, useWordFading } from "./wordFade";
import { TranscriptVisibility } from "./transcriptVisibility";
import { usePacedReveal } from "../../settings/model/displayPrefs";

const MERMAID_BASE_CONFIG = {
  startOnLoad: false,
  securityLevel: "strict",
  suppressErrorRendering: true,
} as const;

const mermaid = createLazyMermaidPlugin({
  config: {
    ...MERMAID_BASE_CONFIG,
    theme: "dark",
  },
});

const MARKDOWN_PLUGINS = { code: boundedCode, mermaid };

const MARKDOWN_HARDEN: Pluggable = [
  harden,
  {
    // MarkdownImage remains the final allowlist. The wildcard lets app-owned
    // relative note URLs reach that component without changing link parsing.
    allowedImagePrefixes: ["*"],
    allowedLinkPrefixes: ["*"],
    allowDataImages: true,
    imageBlockPolicy: "remove" as const,
  },
];

const MARKDOWN_REHYPE_PLUGINS: PluggableList = [
  defaultRehypePlugins.raw,
  defaultRehypePlugins.sanitize,
  MARKDOWN_HARDEN,
];

// A project document keeps its image paths as written for MarkdownImage, which
// resolves them and keeps them inside the project (`documentImageSources.ts`).
const DOCUMENT_REHYPE_PLUGINS: PluggableList = [
  defaultRehypePlugins.raw,
  defaultRehypePlugins.sanitize,
  rehypeHoldImageSources,
  MARKDOWN_HARDEN,
  rehypeRestoreImageSources,
];

const INBOX_MEDIA_REHYPE_PLUGINS: PluggableList = [
  defaultRehypePlugins.raw,
  defaultRehypePlugins.sanitize,
  [
    harden,
    {
      defaultOrigin: "https://inbox.invalid",
      allowedImagePrefixes: INBOX_MEDIA_PREFIXES,
      allowedLinkPrefixes: ["*"],
      allowDataImages: true,
      imageBlockPolicy: "remove" as const,
    },
  ],
];

// A reply that streams renders its words as spans that fade in as they land.
const FADING_MARKDOWN_REHYPE_PLUGINS: PluggableList = [
  ...MARKDOWN_REHYPE_PLUGINS,
  rehypeWordFade,
];

const FADING_INBOX_MEDIA_REHYPE_PLUGINS: PluggableList = [
  ...INBOX_MEDIA_REHYPE_PLUGINS,
  rehypeWordFade,
];

const FADING_DOCUMENT_REHYPE_PLUGINS: PluggableList = [
  ...DOCUMENT_REHYPE_PLUGINS,
  rehypeWordFade,
];

type FileLinkMenu = {
  x: number;
  y: number;
  path: string;
  navigation?: EditorNavigation;
};

const FileOpenContext = createContext<{
  cwd?: string;
  onOpenFile?: OpenFileFn;
  onFileContextMenu?: (
    event: ReactMouseEvent,
    path: string,
    navigation?: EditorNavigation,
  ) => void;
  /**
   * The Markdown file a preview shows and the project it may load images
   * from. Unset in chat, where images keep their own rules.
   */
  documentImages?: { documentPath: string; root: string };
}>({});

const RemoteMediaContext = createContext(false);

const REVEAL_LABEL = IS_MAC
  ? "Reveal in Finder"
  : IS_WIN
    ? "Reveal in File Explorer"
    : "Open Containing Folder";

function fileLinkMenuItems(
  canOpenInWatchman: boolean,
  canCopyRelativePath: boolean,
): ExplorerMenuItem[] {
  return [
    {
      kind: "item",
      id: "open-watchman",
      label: "Open in Watchman",
      disabled: !canOpenInWatchman,
    },
    { kind: "item", id: "open-default", label: "Open in Default App" },
    { kind: "item", id: "reveal", label: REVEAL_LABEL },
    { kind: "sep" },
    { kind: "item", id: "copy-path", label: "Copy Path" },
    ...(canCopyRelativePath
      ? [
          {
            kind: "item" as const,
            id: "copy-relative-path",
            label: "Copy Relative Path",
          },
        ]
      : []),
  ];
}

const LANGUAGE_FROM_EXT: Record<string, string> = {
  sh: "bash",
  zsh: "bash",
  py: "python",
  rb: "ruby",
  rs: "rust",
  ts: "typescript",
  js: "javascript",
  md: "markdown",
  yml: "yaml",
  cs: "csharp",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
};

const LANGUAGE_FILE_NAMES: Record<string, string> = {
  bash: "code.sh",
  c: "code.c",
  cpp: "code.cpp",
  "c++": "code.cpp",
  csharp: "code.cs",
  css: "code.css",
  go: "code.go",
  html: "code.html",
  java: "code.java",
  javascript: "code.js",
  js: "code.js",
  jsx: "code.jsx",
  json: "code.json",
  markdown: "code.md",
  md: "code.md",
  php: "code.php",
  python: "code.py",
  py: "code.py",
  ruby: "code.rb",
  rust: "code.rs",
  rs: "code.rs",
  shell: "code.sh",
  sh: "code.sh",
  sql: "code.sql",
  swift: "code.swift",
  toml: "code.toml",
  ts: "code.ts",
  tsx: "code.tsx",
  typescript: "code.ts",
  xml: "code.xml",
  yaml: "code.yaml",
  yml: "code.yaml",
  zsh: "code.sh",
};

// Shiki (via Streamdown's CodeBlock) treats these as plaintext and renders no
// syntax colors at all, which is common in agent output (pseudocode, file
// trees, command output) fenced as `text` or left untagged. Falling back to
// the JS grammar for these still colors strings, numbers, and punctuation,
// matching what most agent-output fences actually look like.
const PLAINTEXT_FENCE_LANGUAGES = new Set(["text", "plaintext", "txt", ""]);

function highlightLanguageFor(language: string): string {
  return PLAINTEXT_FENCE_LANGUAGES.has(language.toLowerCase()) ? "js" : language;
}

/**
 * A website link's icon (linkPreview.ts `siteIcon`), so a reply's sources show
 * where they lead; a globe while it loads, and for a site without one.
 */
function SiteIcon({ site }: { site: string }) {
  const [icon, setIcon] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    let live = true;
    setIcon(null);
    setBroken(false);
    void siteIcon(site).then((found) => {
      if (live) setIcon(found);
    });
    return () => {
      live = false;
    };
  }, [site]);
  return (
    <span
      aria-hidden
      data-site-icon={site}
      className="mr-1 inline-flex size-4 items-center justify-center overflow-hidden rounded align-[-0.2em] text-content/50"
    >
      {icon && !broken ? (
        <img src={icon} alt="" draggable={false} className="size-3.5 object-contain" onError={() => setBroken(true)} />
      ) : (
        <Globe className="size-3.5" />
      )}
    </span>
  );
}

type MarkdownLinkProps = ComponentProps<"a"> & { node?: unknown };

function MarkdownLink({
  href,
  children,
  className,
  node: _node,
  onClick,
  onContextMenu,
  dir,
  ...props
}: MarkdownLinkProps) {
  const allowRemoteMedia = useContext(RemoteMediaContext);
  const { cwd, onOpenFile, onFileContextMenu } = useContext(FileOpenContext);
  const file = href ? resolveWorkspaceFileReference(href, cwd) : undefined;
  const label = textContent(children);
  if (allowRemoteMedia && href && isInboxMediaUrl(href)) {
    return <InboxMedia src={href} alt={label} />;
  }
  // Every website link shows its site's icon; a link to a file in the project does not.
  const site = !file && href ? siteOf(href) : null;

  return (
    <a
      href={href}
      className={`text-accent/90 hover:text-accent hover:underline ${className ?? ""}`}
      {...props}
      dir={dir ?? "auto"}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (file && onOpenFile) {
          event.preventDefault();
          onOpenFile(file.path, file.navigation);
          return;
        }
        event.preventDefault();
        // Untrusted: openLink opens only http(s) and mailto:, and browser.rs checks again.
        if (href) {
          void openLink(href).catch((error) => {
            console.error("Failed to open web link:", error);
          });
        }
      }}
      onContextMenu={(event) => {
        onContextMenu?.(event);
        if (event.defaultPrevented || !file || !onFileContextMenu) return;
        onFileContextMenu(event, file.path, file.navigation);
      }}
    >
      {site ? <SiteIcon site={site} /> : null}
      {children}
    </a>
  );
}

type MarkdownCodeProps = ComponentProps<"code"> & { node?: unknown };

function MarkdownCode({
  children,
  className,
  node,
  onContextMenu,
  ...props
}: MarkdownCodeProps) {
  const incomplete = useIsCodeFenceIncomplete();
  const block = Object.prototype.hasOwnProperty.call(props, "data-block");
  if (!block) {
    const text = textContent(children);
    const fileName = inlineFileName(text);
    const { cwd, onOpenFile, onFileContextMenu } = useContext(FileOpenContext);
    const file = fileName
      ? resolveWorkspaceFileReference(text, cwd)
      : undefined;
    const open =
      file && onOpenFile
        ? () => onOpenFile(file.path, file.navigation)
        : undefined;
    return (
      <code
        {...props}
        dir="ltr"
        className={`inline-flex items-center gap-1 rounded-md bg-content/8 px-1.5 min-h-6 max-w-full [overflow-wrap:anywhere] align-baseline font-mono text-[0.8em] text-content ${
          open ? "cursor-pointer hover:text-accent hover:underline" : ""
        } ${className ?? ""}`}
        role={open ? "link" : undefined}
        tabIndex={open ? 0 : undefined}
        onClick={open}
        onContextMenu={(event) => {
          onContextMenu?.(event);
          if (event.defaultPrevented || !file || !onFileContextMenu) return;
          onFileContextMenu(event, file.path, file.navigation);
        }}
        onKeyDown={
          open
            ? (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  open();
                }
              }
            : undefined
        }
      >
        {fileName ? (
          <span aria-hidden="true">
            <FileTypeIcon name={fileName} isDir={false} size={14} />
          </span>
        ) : null}
        {children}
      </code>
    );
  }

  const meta = codeMeta(node);
  const fence = parseCodeFence(className, meta);
  if (fence.language.toLowerCase() === "mermaid") {
    return (
      <MermaidBlock code={textContent(children)} incomplete={incomplete} />
    );
  }
  const iconName =
    fence.fileName ??
    (fence.language ? fileNameForLanguage(fence.language) : "");
  const lineNumbers = !/\bnoLineNumbers\b/.test(meta);
  const code = textContent(children);
  // highlightLanguageFor swaps the fence language for "js" so Shiki still
  // colors plaintext fences, but Streamdown's CodeBlock reuses that same
  // value for the header label. Without this, a `text` fence would show a
  // "js" header, and an untagged fence would gain a header it never had.
  // Render our own label with the original language instead, and hide
  // Streamdown's via CSS (see .markdown-code-fallback-label in index.css).
  const isPlaintextFallback = PLAINTEXT_FENCE_LANGUAGES.has(
    fence.language.toLowerCase(),
  );

  return (
    <div className="markdown-code-shell" dir="ltr">
      {iconName ? (
        <span className="markdown-code-icon" aria-hidden="true">
          <FileTypeIcon name={iconName} isDir={false} />
        </span>
      ) : null}
      {fence.filePath ? (
        <MarkdownCodePath path={fence.filePath} startLine={fence.startLine} />
      ) : isPlaintextFallback ? (
        <span className="markdown-code-fallback-label">{fence.language}</span>
      ) : null}
      <CodeCopyButton code={code} />
      <CodeBlock
        className={className}
        code={code}
        isIncomplete={incomplete}
        language={highlightLanguageFor(fence.language)}
        lineNumbers={lineNumbers}
        startLine={fence.startLine}
      />
    </div>
  );
}

function CodeCopyButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    setCopied(false);
    return () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    };
  }, [code]);

  return (
    <button
      type="button"
      title={copied ? "Copied" : "Copy code"}
      aria-label={copied ? "Copied" : "Copy code"}
      className={`markdown-code-copy ${copied ? "is-copied" : ""}`}
      onClick={() => {
        void copyText(code.replace(/\r?\n$/, "")).then(
          () => {
            setCopied(true);
            if (timer.current != null) window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => setCopied(false), 1500);
          },
          () => {},
        );
      }}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <g className="markdown-code-copy-pages">
          <path d="M12 4H6a2 2 0 0 0-2 2v6" />
          <rect x="7" y="7" width="9" height="9" rx="1.5" />
        </g>
        <path
          className="markdown-code-copy-check"
          d="M4.5 10.5 8.2 14 15.5 6.5"
        />
      </svg>
    </button>
  );
}

type MarkdownImageProps = ComponentProps<"img"> & { node?: unknown };

const noteImageSrcCache = new Map<string, string>();

function NoteAssetImage({
  asset,
  alt,
  ...props
}: Omit<MarkdownImageProps, "src" | "node"> & { asset: string }) {
  const [src, setSrc] = useState(() => noteImageSrcCache.get(asset));

  useEffect(() => {
    if (src) return;
    let cancelled = false;
    void invoke<string>("notes_image_path", { asset })
      .then((path) => {
        const next = convertFileSrc(path);
        noteImageSrcCache.set(asset, next);
        if (!cancelled) setSrc(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [asset, src]);

  return (
    <img
      {...props}
      src={src}
      alt={alt ?? ""}
      data-note-image={asset}
      draggable={false}
      loading="lazy"
    />
  );
}

function MarkdownImage({
  src,
  alt,
  node: _node,
  ...props
}: MarkdownImageProps) {
  const allowRemoteMedia = useContext(RemoteMediaContext);
  const { documentImages } = useContext(FileOpenContext);
  const url = typeof src === "string" ? src.trim() : "";
  if (url.startsWith("data:image/")) {
    return <img {...props} src={url} alt={alt ?? ""} />;
  }
  if (isNoteImagePath(url)) {
    return <NoteAssetImage {...props} asset={url} alt={alt} />;
  }
  if (documentImages) {
    const image = resolveDocumentImage(
      url,
      documentImages.documentPath,
      documentImages.root,
    );
    if (!image) return <ImageAltText alt={alt} title={url || undefined} />;
    return (
      <DocumentImage
        path={image.path}
        root={documentImages.root}
        relative={image.relative}
        alt={alt}
        title={props.title}
        width={props.width}
        height={props.height}
        align={(props as { align?: string }).align}
      />
    );
  }
  if (!allowRemoteMedia || !url || !isInboxMediaUrl(url)) return null;
  return <InboxMedia src={url} alt={alt} />;
}

/**
 * A document's `<picture>` shows its `<img>`, which loads through
 * MarkdownImage. A `<source>` would make the webview fetch its own URL
 * instead, so documents drop them.
 */
function MarkdownPictureSource({
  node: _node,
  ...props
}: ComponentProps<"source"> & { node?: unknown }) {
  const { documentImages } = useContext(FileOpenContext);
  return documentImages ? null : <source {...props} />;
}

const MARKDOWN_COMPONENTS = {
  a: MarkdownLink,
  code: MarkdownCode,
  img: MarkdownImage,
  source: MarkdownPictureSource,
} satisfies Components;

/**
 * With dir="auto" Streamdown wraps each block in
 * `<div dir="..." style="display: contents">`. WebKit's triple-click then runs
 * past the block to the end of the reply, because a contents box gives the
 * selection no block boundary to stop at (#496). Keep the per-block direction
 * but put it on a real block box; index.css zeroes its margins so spacing still
 * comes from the block inside it.
 *
 * A block `parseInsightBlocks` made from an insight aside renders its body,
 * rulers removed, inside an InsightCard, its direction taken from the body.
 */
function DirectionalBlock({ dir: blockDir, ...props }: BlockProps) {
  const { isAnimating } = useContext(StreamdownContext);
  const insight = readInsightBlock(props.content);
  const dir =
    insight && blockDir ? detectTextDirection(insight.body) : blockDir;
  const block = insight ? (
    <InsightCard closed={insight.closed} filling={isAnimating}>
      <Block {...props} content={insight.body} />
    </InsightCard>
  ) : (
    <Block {...props} />
  );
  return dir ? (
    <div dir={dir} className="agent-markdown-block">
      {block}
    </div>
  ) : (
    block
  );
}

export const AgentMarkdown = memo(function AgentMarkdown({
  text,
  streaming,
  className,
  cwd,
  onOpenFile,
  allowRemoteMedia,
  hardBreaks,
  documentPath,
}: {
  text: string;
  streaming?: boolean;
  className?: string;
  cwd?: string;
  onOpenFile?: OpenFileFn;
  allowRemoteMedia?: boolean;
  /** Show a newline inside a block as a line break, as a document does (#591). */
  hardBreaks?: boolean;
  /**
   * The Markdown file this text is, which shows the images it refers to in its
   * project, `cwd`.
   */
  documentPath?: string;
}) {
  const [fileMenu, setFileMenu] = useState<FileLinkMenu | null>(null);
  const [fileActionError, setFileActionError] = useState<string | null>(null);
  const onFileContextMenu = useCallback(
    (event: ReactMouseEvent, path: string, navigation?: EditorNavigation) => {
      event.preventDefault();
      event.stopPropagation();
      setFileMenu({ x: event.clientX, y: event.clientY, path, navigation });
    },
    [],
  );
  const fileOpen = useMemo(
    () => ({
      cwd,
      onOpenFile,
      onFileContextMenu,
      documentImages:
        documentPath && cwd ? { documentPath, root: cwd } : undefined,
    }),
    [cwd, onOpenFile, onFileContextMenu, documentPath],
  );
  const remarkPlugins = useMemo<PluggableList>(
    () => [
      ...Object.values(defaultRemarkPlugins),
      [remarkWorkspaceFileLinks, { cwd }],
    ],
    [cwd],
  );
  const remoteMedia = !!allowRemoteMedia;
  const visible = useContext(TranscriptVisibility);
  // With smooth reveal off, received text shows at once (no backlog to pace).
  const smoothReveal = usePacedReveal();
  const paced = usePacedText(text, !!streaming, visible && smoothReveal);
  const fading = useWordFading(!!streaming || paced.revealing);
  // Spans stay while words are fading so a word already on screen keeps its
  // element. Dropping one mid-fade would remount it and fade it again. Once
  // the fade is over they come off, or a finished reply would keep a span per
  // word for as long as this transcript stays mounted.
  const isDocument = !!fileOpen.documentImages;
  const baseRehypePlugins = fading
    ? remoteMedia
      ? FADING_INBOX_MEDIA_REHYPE_PLUGINS
      : isDocument
        ? FADING_DOCUMENT_REHYPE_PLUGINS
        : FADING_MARKDOWN_REHYPE_PLUGINS
    : remoteMedia
      ? INBOX_MEDIA_REHYPE_PLUGINS
      : isDocument
        ? DOCUMENT_REHYPE_PLUGINS
        : MARKDOWN_REHYPE_PLUGINS;
  // Hard breaks go last, so nothing after them undoes them, and after the word
  // fade, whose word spans would otherwise hide the newlines from them.
  const rehypePlugins = useMemo(
    () =>
      hardBreaks ? [...baseRehypePlugins, rehypeHardBreaks] : baseRehypePlugins,
    [baseRehypePlugins, hardBreaks],
  );

  const onFileMenuPick = (id: string) => {
    if (!fileMenu) return;
    const path = fileMenu.path;
    setFileMenu(null);
    setFileActionError(null);

    if (id === "open-watchman") {
      if (fileMenu.navigation) onOpenFile?.(path, fileMenu.navigation);
      else onOpenFile?.(path);
      return;
    }

    let action: Promise<void>;
    switch (id) {
      case "open-default":
        action = openPathWithDefaultApp(path);
        break;
      case "reveal":
        action = revealPath(path);
        break;
      case "copy-path":
        action = copyText(path);
        break;
      case "copy-relative-path":
        action = copyText(displayPath(path, cwd));
        break;
      default:
        return;
    }
    void action.catch((error) => {
      console.error(`Failed to run file-link action ${id}:`, error);
      setFileActionError(
        `Could not ${id === "open-default" ? "open the file in its default app" : "complete the file action"}: ${String(error)}`,
      );
    });
  };

  return (
    <RemoteMediaContext.Provider value={remoteMedia}>
      <FileOpenContext.Provider value={fileOpen}>
        <>
          <Streamdown
            // The word-fade plugin marks changed ancestors for the renderer's
            // memoized elements, so dropping its spans at fade end reconciles
            // the existing reply. Remounting it there tore down code and media
            // and briefly collapsed the reply, clamping the scroll position.
            BlockComponent={DirectionalBlock}
            // An insight aside is one block, rulers and all, so the card holds it whole.
            parseMarkdownIntoBlocksFn={parseInsightBlocks}
            className={`agent-markdown min-w-0 font-sans text-sm leading-6 ${fading ? "word-fading" : ""} ${className ?? ""}`}
            components={MARKDOWN_COMPONENTS}
            controls={false}
            dir="auto"
            isAnimating={!!streaming || paced.revealing}
            plugins={MARKDOWN_PLUGINS}
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
          >
            {paced.text}
          </Streamdown>
          {fileMenu ? (
            <ExplorerMenu
              x={fileMenu.x}
              y={fileMenu.y}
              items={itemsThatWorkHere("file-menu", fileLinkMenuItems(!!onOpenFile, !!cwd))}
              ariaLabel="File link actions"
              onPick={onFileMenuPick}
              onClose={() => setFileMenu(null)}
            />
          ) : null}
          {fileActionError ? (
            <FileActionError
              message={fileActionError}
              onDismiss={() => setFileActionError(null)}
            />
          ) : null}
        </>
      </FileOpenContext.Provider>
    </RemoteMediaContext.Provider>
  );
});

export const MarkdownPreview = memo(function MarkdownPreview({
  text,
  streaming,
  cwd,
  onOpenFile,
  header,
  hardBreaks,
  documentPath,
}: {
  text: string;
  streaming?: boolean;
  cwd?: string;
  onOpenFile?: OpenFileFn;
  header?: ReactNode;
  hardBreaks?: boolean;
  /** The Markdown file shown, whose images load from the project, `cwd`. */
  documentPath?: string;
}) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();

  return (
    <div
      ref={lockOverscroll}
      tabIndex={0}
      role="region"
      aria-label="Markdown preview"
      className="markdown-preview h-full overflow-y-auto overscroll-none [overflow-anchor:none]"
    >
      <div className="px-6 py-8">
        {header}
        <AgentMarkdown
          text={text}
          streaming={streaming}
          cwd={cwd}
          onOpenFile={onOpenFile}
          hardBreaks={hardBreaks}
          documentPath={documentPath}
        />
      </div>
    </div>
  );
});

export const MarkdownSource = memo(function MarkdownSource({
  text,
}: {
  text: string;
}) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();

  return (
    <div
      ref={lockOverscroll}
      tabIndex={0}
      role="region"
      aria-label="Markdown source"
      className="markdown-preview h-full overflow-y-auto overscroll-none [overflow-anchor:none]"
    >
      <pre className="min-h-full min-w-0 whitespace-pre-wrap wrap-break-word px-4 py-3 font-mono text-[13px] leading-5 text-content/85">
        <MarkdownSourceHighlight text={text} />
      </pre>
    </div>
  );
});

export function MarkdownSourceHighlight({ text }: { text: string }) {
  if (!text) return null;
  return (
    <>
      {text.split(/(\n)/).map((part, index) =>
        part === "\n" ? (
          "\n"
        ) : isAtxHeadingLine(part) ? (
          <span key={index} className="markdown-source-heading">
            {part}
          </span>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

function MermaidBlock({
  code,
  incomplete,
}: {
  code: string;
  incomplete: boolean;
}) {
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const colorScheme = useColorScheme();

  useEffect(() => {
    if (incomplete) {
      setSvg(null);
      setFailed(false);
      return;
    }
    let cancelled = false;
    setSvg(null);
    setFailed(false);
    const id = `mermaid-${Math.abs(hashCode(code)).toString(36)}-${Date.now().toString(36)}`;
    void mermaid
      .getMermaid({
        ...MERMAID_BASE_CONFIG,
        theme: colorScheme === "light" ? "default" : "dark",
      })
      .render(id, code)
      .then((result) => {
        if (cancelled) return;
        setSvg(result.svg);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [code, incomplete, colorScheme]);

  if (incomplete || failed) {
    return (
      <div className="markdown-code-shell" dir="ltr">
        <span className="markdown-code-icon" aria-hidden="true">
          <FileTypeIcon name="diagram.mmd" isDir={false} />
        </span>
        <CodeCopyButton code={code} />
        <CodeBlock
          code={code}
          isIncomplete={incomplete}
          language="mermaid"
          lineNumbers={false}
        />
      </div>
    );
  }

  if (!svg) {
    return (
      <div className="h-32 animate-pulse rounded-[10px] border border-content/10 bg-content/6" />
    );
  }

  return (
    <div
      className="mermaid-block overflow-x-auto rounded-[10px] border border-content/10 bg-content/6 p-3"
      data-streamdown="mermaid-block"
      dir="ltr"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

function hashCode(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (hash << 5) - hash + value.charCodeAt(i);
    hash |= 0;
  }
  return hash;
}

function codeMeta(node: unknown): string {
  if (!node || typeof node !== "object" || !("properties" in node)) return "";
  const properties = node.properties;
  if (
    !properties ||
    typeof properties !== "object" ||
    !("metastring" in properties)
  ) {
    return "";
  }
  return typeof properties.metastring === "string" ? properties.metastring : "";
}

function textContent(value: ReactNode): string {
  if (typeof value === "string" || typeof value === "number")
    return String(value);
  if (Array.isArray(value)) return value.map(textContent).join("");
  if (isValidElement<{ children?: ReactNode }>(value)) {
    return textContent(value.props.children);
  }
  return "";
}

function parseCodeFence(
  className: string | undefined,
  meta: string,
): {
  language: string;
  startLine?: number;
  fileName?: string;
  filePath?: string;
} {
  const raw = className?.match(/\blanguage-([^\s]+)/)?.[1] ?? "";
  const metaStart = meta.match(/\bstartLine=(\d+)/);
  const metaStartLine = metaStart ? Number(metaStart[1]) : undefined;

  const citation = raw.match(/^(\d+):(\d+):(.+)$/);
  if (citation) {
    const filePath = citation[3];
    const fileName = filePath.split(/[/\\]/).filter(Boolean).pop() ?? filePath;
    return {
      language: languageFromFileName(fileName),
      startLine: Number(citation[1]),
      fileName,
      filePath,
    };
  }

  if (/[/\\]/.test(raw)) {
    const fileName = raw.split(/[/\\]/).filter(Boolean).pop() ?? raw;
    return {
      language: languageFromFileName(fileName),
      startLine: metaStartLine,
      fileName,
      filePath: raw,
    };
  }

  return { language: raw, startLine: metaStartLine };
}

function MarkdownCodePath({
  path,
  startLine,
}: {
  path: string;
  startLine?: number;
}) {
  const { cwd, onOpenFile, onFileContextMenu } = useContext(FileOpenContext);
  const file = resolveWorkspaceFileReference(path, cwd);
  if (!file || !onOpenFile) {
    return <span className="markdown-code-path">{path}</span>;
  }
  const navigation =
    file.navigation ??
    (startLine && startLine > 0 ? { line: startLine } : undefined);
  return (
    <button
      type="button"
      className="markdown-code-path markdown-code-path-link"
      title={file.path}
      onClick={() => onOpenFile(file.path, navigation)}
      onContextMenu={(event) =>
        onFileContextMenu?.(event, file.path, navigation)
      }
    >
      {path}
    </button>
  );
}

function languageFromFileName(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower === "dockerfile") return "dockerfile";
  if (lower === "makefile") return "makefile";
  const ext = lower.includes(".")
    ? lower.slice(lower.lastIndexOf(".") + 1)
    : lower;
  return LANGUAGE_FROM_EXT[ext] ?? ext;
}

function fileNameForLanguage(language: string): string {
  const key = language.toLowerCase();
  return LANGUAGE_FILE_NAMES[key] ?? `code.${key}`;
}

function inlineFileName(value: string): string | undefined {
  const text = value.trim();
  if (!text || text.length > 240 || /\s/.test(text)) return undefined;

  const withoutLocation = text.replace(
    /(?::\d+(?::\d+)?|#L\d+(?:-L\d+)?)$/,
    "",
  );
  const fileName = withoutLocation.split(/[/\\]/).filter(Boolean).pop();
  if (!fileName || !/^[\w%@+().-]+$/.test(fileName)) return undefined;

  if (isExtensionlessFileName(fileName)) {
    return fileName;
  }

  const extension = fileName.includes(".")
    ? fileName.split(".").pop()
    : undefined;
  return extension && /^[a-z][a-z0-9+-]{0,11}$/i.test(extension)
    ? fileName
    : undefined;
}

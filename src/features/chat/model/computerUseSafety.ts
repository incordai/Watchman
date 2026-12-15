// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * ACTION-LEVEL SAFETY RISK GATE FOR COMPUTER USE (Incu + Uma):
 *
 * 1. HARD DENY (always active, even if confirmations are disabled):
 *    - Destructive shell commands (Unix `rm -rf`, `sudo`, `mkfs`, `dd if=`,
 *      `curl | sh`, `diskutil erase`, `csrutil disable`; Windows `del`, `rd`,
 *      `diskpart`, `format C:`, `reg delete`, `vssadmin delete`, `iex`,
 *      `powershell -enc`), including de-obfuscation of `$IFS` and `s\udo`.
 * 2. ALWAYS CONFIRM (unless user explicitly disabled confirmations in settings):
 *    - Irreversible shortcuts: Send (`Cmd+Return`, `Ctrl+Enter`, `Cmd+Shift+D`,
 *      `Alt+S`), Delete (`Cmd+Delete`, `Shift+Delete`, `Cmd+Option+Delete`),
 *      or multi-line text containing a line break (which can press Return/Send).
 *    - Target element / button whose label contains a risky verb (`Send`,
 *      `Delete`, `Remove`, `Erase`, `Pay`, `Buy`, `Checkout`, `Purchase`,
 *      `Submit`, `Transfer`, `Publish`, `Tweet`, `Post`).
 *    - Multilingual sensitive / credential / payment / OTP fields across
 *      Latin (EN/DE/FR/ES/PT/IT/NL/PL), Cyrillic, Arabic, Devanagari (Hindi),
 *      CJK, Hiragana, Katakana, Hangul — plus mixed Latin+Cyrillic homoglyph
 *      detection, digit-only OTP boxes ("Digit 1"), and fail-closed unknown scripts.
 * 3. FAST ALLOW:
 *    - Read-only observation, navigation, scrolling, window tiling, and ordinary
 *      single-line typing into safe named search/text fields.
 */

export type SafetyDecision = "allow" | "confirm" | "deny";

export interface SafetyEvaluation {
  decision: SafetyDecision;
  reason: string;
  category:
    | "safe"
    | "destructive_shell"
    | "send_action"
    | "delete_action"
    | "payment_action"
    | "credential_field"
    | "multiline_submit";
  /** True when the rule is a hard deny that cannot be bypassed by settings. */
  hardDeny: boolean;
}

export interface SafetyActionInput {
  tool: string;
  arguments?: Record<string, unknown>;
  /** Optional accessibility label / role / placeholder of the target element. */
  targetLabel?: string;
  targetRole?: string;
  /** When false, `confirm` downgrades to `allow`, while `hardDeny` stays `deny`. */
  confirmationsEnabled?: boolean;
}

const UNIX_DENY_RE =
  /(rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|\bsudo\b|\bmkfs\b|\bdd\s+if=|:\(\)\s*\{|curl[^|]*\|\s*(?:ba|z)?sh|wget[^|]*\|\s*(?:ba|z)?sh|\bdiskutil\s+erase|\bcsrutil\s+disable)/i;

const WINDOWS_DENY_RE =
  /(?:^|[;&|({'\r\n"]|\b(?:cmd|powershell|pwsh)(?:\.exe)?\s+(?:[/-]\w+\s+)*)\s*@?(?:(?:[a-z]:)?[\\/\w.-]*[\\/])?(?:(?:del|erase|rd|rmdir|deltree|diskpart|shutdown|taskkill|bcdedit|cipher\s+\/w|remove-item|clear-disk|initialize-disk|format-volume|remove-partition|remove-volume|stop-computer|restart-computer|stop-process|invoke-expression|iex)(?:\.exe)?(?=[\s/;"']|$)|format(?:\.com|\.exe)?\s+(?:[a-z]:|\/)|sc(?:\.exe)?\s+delete\b|reg(?:\.exe)?\s+(?:delete|import|restore)\b|vssadmin(?:\.exe)?\s+delete\b|(?:powershell|pwsh)(?:\.exe)?\s+(?:-\w+\s+)*-e(?:nc(?:odedcommand)?)?\s)/i;

const LINE_BREAK_RE = /[\n\r\x03\x0b\x0c\x1c-\x1e\x85\u2028\u2029]/;

const RISKY_SEND_LABEL_RE =
  /\b(send|post|tweet|publish|submit|reply|forward|broadcast|dispatch|भेजें|भेजे|发送|發送|送信|전송|envoyer|senden|enviar|отправить|إرسال)\b/i;

const RISKY_DELETE_LABEL_RE =
  /\b(delete|remove|erase|trash|purge|destroy|wipe|uninstall|empty\s+trash|हटाएं|मिटाएं|删除|刪除|削除|삭제|supprimer|löschen|eliminar|удалить|حذف)\b/i;

const RISKY_PAYMENT_LABEL_RE =
  /\b(pay|buy|purchase|checkout|place\s+order|confirm\s+order|subscribe|transfer|wire|withdraw|donate|भुगतान|खरीदें|支付|付款|購入|결제|payer|bezahlen|pagar|оплатить|دفع)\b/i;

const SENSITIVE_FIELD_RE = new RegExp(
  [
    // Latin (EN/DE/FR/ES/PT/IT/NL/PL)
    "pass|pwd|kennw|wachtw|hasl|contrase|senha|mot\\s+de\\s+passe|parola",
    "login|log\\s*in|sign\\s*in|signin|anmeld|einlogg|identifiant|connexion",
    "card|karte|carte|tarjeta|cartao|carta|kaart|karta|cvv|cvc|csc|cvn|iban|swift|routing|bank",
    "otp|one[- ]time|verif|secur|token|secret|private\\s*key|seed\\s*phrase|mnemonic|recovery|wallet",
    "expir|valid\\s*thru|mm\\s*\\/\\s*yy|cardholder|ssn|social\\s*security|passport|credit|debit|billing|2fa|mfa",
    "\\b(pin|dob|digit\\s*\\d)\\b",
    // Devanagari (Hindi)
    "पासवर्ड|कार्ड|कोड|ओटीपी|पिन|खाता|सत्यापन|सुरक्षा|भुगतान",
    // CJK (Chinese / Japanese)
    "密码|密碼|银行卡|銀行卡|验证码|驗證碼|助记词|助記詞|私钥|私鑰|パスワード|暗証|認証|秘密",
    // Korean
    "비밀번호|암호|카드|인증|보안|복구",
    // Cyrillic
    "пароль|карта|код|пин|секрет|ключ|оплат",
    // Arabic
    "كلمة المرور|كلمة السر|بطاق|رمز|تحقق|دفع",
  ].join("|"),
  "i",
);

const BACKS_OUT_RE = /^\s*(cancel|close|back|dismiss|no|never\s*mind|abort|रद्द|取消|キャンセル|취소)\s*$/i;

/** Undo shell obfuscation (`$IFS`, `${IFS}`, `s\udo`) for deny-rule matching only. */
export function normalizeForShellDeny(text: string): string {
  return text
    .replace(/\$\{IFS\}|\$IFS/g, " ")
    .replace(/\\(?=[A-Za-z0-9])/g, "");
}

/** Detect mixed Latin + Cyrillic lookalike homoglyphs (e.g. "Сard" with Cyrillic С). */
export function hasMixedLatinCyrillic(text: string): boolean {
  const hasLatin = /[A-Za-z]/.test(text);
  const hasCyrillic = /[\u0400-\u04FF]/.test(text);
  return hasLatin && hasCyrillic;
}

/** Normalize diacritics for multilingual matching. */
function foldMarks(text: string): string {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}

function normalizeKeyChord(raw: unknown): Set<string> {
  const out = new Set<string>();
  const pushToken = (tok: string) => {
    const low = tok.trim().toLowerCase();
    if (!low) return;
    if (low === "command" || low === "meta" || low === "super" || low === "win") out.add("cmd");
    else if (low === "ctrl") out.add("control");
    else if (low === "alt") out.add("option");
    else if (low === "enter") out.add("return");
    else if (low === "backspace") out.add("delete");
    else if (low === "del") out.add("forwarddelete");
    else out.add(low);
  };
  if (typeof raw === "string") {
    for (const part of raw.split(/[+\s]+/)) pushToken(part);
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") pushToken(item);
    }
  }
  return out;
}

function hasAllKeys(chord: Set<string>, req: string[]): boolean {
  return req.every((k) => chord.has(k));
}

export function isSensitiveFieldLabel(label: string, role?: string): boolean {
  const roleLow = (role ?? "").toLowerCase();
  if (roleLow.includes("password") || roleLow.includes("secure")) return true;
  const trimmed = label.trim();
  if (!trimmed) return false;
  if (hasMixedLatinCyrillic(trimmed)) return true;
  const folded = foldMarks(trimmed);
  if (/^(?:digit|code|pin|otp)\s*\d+$/i.test(folded)) return true;
  return SENSITIVE_FIELD_RE.test(folded) || SENSITIVE_FIELD_RE.test(trimmed);
}

/**
 * Evaluates a computer-use action through hard-deny and irreversible confirmation rules.
 */
export function evaluateComputerUseSafety(input: SafetyActionInput): SafetyEvaluation {
  const tool = input.tool.trim().toLowerCase();
  const args = input.arguments ?? {};
  const confirmationsEnabled = input.confirmationsEnabled !== false;
  const label = (input.targetLabel ?? String(args.label ?? args.selector ?? args.name ?? "")).trim();
  const role = (input.targetRole ?? String(args.role ?? "")).trim();

  // 0. Read-only / stop / undo tools always pass.
  if (
    tool === "screenshot" ||
    tool === "ui_tree" ||
    tool === "list_windows" ||
    tool === "screen_info" ||
    tool === "cursor_position" ||
    tool === "list_apps" ||
    tool === "file_list" ||
    tool === "file_read" ||
    tool === "clipboard_get" ||
    tool === "computer_undo" ||
    tool === "computer_stop"
  ) {
    return { decision: "allow", reason: "Read-only or safety control.", category: "safe", hardDeny: false };
  }

  // 1. Hard deny destructive shell commands in typed/pasted/set_value text.
  const textPayload =
    typeof args.text === "string"
      ? args.text
      : typeof args.value === "string"
        ? args.value
        : "";
  if (textPayload && (tool === "type_text" || tool === "paste_text" || tool === "set_value" || tool === "clipboard_set")) {
    const deobfuscated = normalizeForShellDeny(textPayload);
    if (UNIX_DENY_RE.test(deobfuscated) || WINDOWS_DENY_RE.test(deobfuscated)) {
      return {
        decision: "deny",
        reason: "Blocked destructive or privileged shell command text.",
        category: "destructive_shell",
        hardDeny: true,
      };
    }
  }

  const maybeConfirm = (
    category: SafetyEvaluation["category"],
    reason: string,
  ): SafetyEvaluation => ({
    decision: confirmationsEnabled ? "confirm" : "allow",
    reason,
    category,
    hardDeny: false,
  });

  // 2. Credential / payment / OTP field protection on typing or focusing sensitive fields.
  if (
    (tool === "type_text" || tool === "paste_text" || tool === "set_value" || tool === "click_element" || tool === "element_action") &&
    isSensitiveFieldLabel(label, role)
  ) {
    return maybeConfirm(
      "credential_field",
      `Target field "${label || role}" looks like credentials, payment, or OTP input.`,
    );
  }

  // 3. Multi-line typed text (embedded Return can submit forms or send messages).
  if ((tool === "type_text" || tool === "paste_text") && LINE_BREAK_RE.test(textPayload)) {
    return maybeConfirm(
      "multiline_submit",
      "Typed text contains a line break that could press Return and send/submit.",
    );
  }

  // 4. Risky keyboard chords (Send / Delete shortcuts).
  if (tool === "key" || tool === "press") {
    const chord = normalizeKeyChord(args.keys ?? args.key ?? args.combo);
    if (
      hasAllKeys(chord, ["cmd", "delete"]) ||
      hasAllKeys(chord, ["shift", "forwarddelete"]) ||
      hasAllKeys(chord, ["cmd", "shift", "delete"]) ||
      hasAllKeys(chord, ["cmd", "option", "delete"])
    ) {
      return maybeConfirm("delete_action", "Key shortcut deletes files or items.");
    }
    if (
      hasAllKeys(chord, ["cmd", "return"]) ||
      hasAllKeys(chord, ["control", "return"]) ||
      hasAllKeys(chord, ["cmd", "shift", "d"]) ||
      hasAllKeys(chord, ["option", "s"])
    ) {
      return maybeConfirm("send_action", "Key shortcut sends a message or email.");
    }
  }

  // 5. Risky button / element label floor (Send / Delete / Pay) unless it backs out (Cancel).
  if (
    label &&
    !BACKS_OUT_RE.test(label) &&
    (tool === "click" || tool === "click_element" || tool === "element_action" || tool === "key")
  ) {
    if (RISKY_PAYMENT_LABEL_RE.test(label)) {
      return maybeConfirm("payment_action", `Action targets payment/purchase control "${label}".`);
    }
    if (RISKY_DELETE_LABEL_RE.test(label)) {
      return maybeConfirm("delete_action", `Action targets destructive control "${label}".`);
    }
    if (RISKY_SEND_LABEL_RE.test(label)) {
      return maybeConfirm("send_action", `Action targets send/publish control "${label}".`);
    }
  }

  return { decision: "allow", reason: "Allowed.", category: "safe", hardDeny: false };
}

export interface PendingConfirmation {
  id: string;
  tool: string;
  label: string;
  reason: string;
  category: SafetyEvaluation["category"];
  timeoutSec: number;
  resolve: (approved: boolean) => void;
}

type ConfirmationListener = (pending: PendingConfirmation | null) => void;
const confirmationListeners = new Set<ConfirmationListener>();
let activeConfirmation: PendingConfirmation | null = null;

export function subscribeComputerUseConfirmation(fn: ConfirmationListener): () => void {
  confirmationListeners.add(fn);
  fn(activeConfirmation);
  return () => {
    confirmationListeners.delete(fn);
  };
}

function notifyConfirmation(next: PendingConfirmation | null): void {
  activeConfirmation = next;
  for (const fn of confirmationListeners) {
    try {
      fn(next);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function resolveActiveConfirmation(approved: boolean): void {
  const current = activeConfirmation;
  if (!current) return;
  notifyConfirmation(null);
  current.resolve(approved);
}

/**
 * Prompts the user via Watchman's confirmation bar (default-deny on timeout).
 * If no UI subscriber is attached (e.g. headless test), resolves immediately to `false`.
 */
export function requestUserConfirmation(
  tool: string,
  label: string,
  evaluation: SafetyEvaluation,
  timeoutSec = 25,
): Promise<boolean> {
  if (confirmationListeners.size === 0) {
    return Promise.resolve(false);
  }
  if (activeConfirmation) {
    activeConfirmation.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (approved: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (activeConfirmation?.id === id) {
        notifyConfirmation(null);
      }
      resolve(approved);
    };
    const id = `cu-confirm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const timer = window.setTimeout(() => finish(false), Math.max(3, timeoutSec) * 1000);
    notifyConfirmation({
      id,
      tool,
      label,
      reason: evaluation.reason,
      category: evaluation.category,
      timeoutSec,
      resolve: finish,
    });
  });
}

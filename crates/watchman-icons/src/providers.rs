//! All 40+ exact Watchman AI provider & harness brand icons copied from
//! `D:\Projects\watchman\src\assets\providers\` and rendered natively via `Icon::svg`.

#![forbid(unsafe_code)]

use rune::Icon;

pub static ALIBABA_COLOR: Icon = Icon::svg("wm-prov-alibaba-color", include_str!("../assets/providers/alibaba-color.svg"));
pub static ANTHROPIC: Icon = Icon::svg("wm-prov-anthropic", include_str!("../assets/providers/anthropic.svg"));
pub static ANTIGRAVITY: Icon = Icon::svg("wm-prov-antigravity", include_str!("../assets/providers/antigravity.svg"));
pub static API_OPENROUTER: Icon = Icon::svg("wm-prov-api-openrouter", include_str!("../assets/providers/api-openrouter.svg"));
pub static API_ZAI: Icon = Icon::svg("wm-prov-api-zai", include_str!("../assets/providers/api-zai.svg"));
pub static API: Icon = Icon::svg("wm-prov-api", include_str!("../assets/providers/api.svg"));
pub static ATLASCLOUD: Icon = Icon::svg("wm-prov-atlascloud", include_str!("../assets/providers/atlascloud.svg"));
pub static CLAUDE: Icon = Icon::svg("wm-prov-claude", include_str!("../assets/providers/claude.svg"));
pub static CLAUDECODE_COLOR: Icon = Icon::svg("wm-prov-claudecode-color", include_str!("../assets/providers/claudecode-color.svg"));
pub static CODEX: Icon = Icon::svg("wm-prov-codex", include_str!("../assets/providers/codex.svg"));
pub static COHERE: Icon = Icon::svg("wm-prov-cohere", include_str!("../assets/providers/cohere.svg"));
pub static COPILOT: Icon = Icon::svg("wm-prov-copilot", include_str!("../assets/providers/copilot.svg"));
pub static CURSOR: Icon = Icon::svg("wm-prov-cursor", include_str!("../assets/providers/cursor.svg"));
pub static DEEPSEEK_COLOR: Icon = Icon::svg("wm-prov-deepseek-color", include_str!("../assets/providers/deepseek-color.svg"));
pub static FAL: Icon = Icon::svg("wm-prov-fal", include_str!("../assets/providers/fal.svg"));
pub static FIREWORKS: Icon = Icon::svg("wm-prov-fireworks", include_str!("../assets/providers/fireworks.svg"));
pub static FX: Icon = Icon::svg("wm-prov-fx", include_str!("../assets/providers/fx.svg"));
pub static GEMINI: Icon = Icon::svg("wm-prov-gemini", include_str!("../assets/providers/gemini.svg"));
pub static GITHUBCOPILOT: Icon = Icon::svg("wm-prov-githubcopilot", include_str!("../assets/providers/githubcopilot.svg"));
pub static GROK: Icon = Icon::svg("wm-prov-grok", include_str!("../assets/providers/grok.svg"));
pub static GROQ: Icon = Icon::svg("wm-prov-groq", include_str!("../assets/providers/groq.svg"));
pub static HERMES: Icon = Icon::svg("wm-prov-hermes", include_str!("../assets/providers/hermes.svg"));
pub static HUGGINGFACE: Icon = Icon::svg("wm-prov-huggingface", include_str!("../assets/providers/huggingface.svg"));
pub static META: Icon = Icon::svg("wm-prov-meta", include_str!("../assets/providers/meta.svg"));
pub static MINIMAX: Icon = Icon::svg("wm-prov-minimax", include_str!("../assets/providers/minimax.svg"));
pub static MISTRAL: Icon = Icon::svg("wm-prov-mistral", include_str!("../assets/providers/mistral.svg"));
pub static MOONSHOT: Icon = Icon::svg("wm-prov-moonshot", include_str!("../assets/providers/moonshot.svg"));
pub static NVIDIA: Icon = Icon::svg("wm-prov-nvidia", include_str!("../assets/providers/nvidia.svg"));
pub static OLLAMA: Icon = Icon::svg("wm-prov-ollama", include_str!("../assets/providers/ollama.svg"));
pub static OMP: Icon = Icon::svg("wm-prov-omp", include_str!("../assets/providers/omp.svg"));
pub static OPENAI: Icon = Icon::svg("wm-prov-openai", include_str!("../assets/providers/openai.svg"));
pub static OPENCODE: Icon = Icon::svg("wm-prov-opencode", include_str!("../assets/providers/opencode.svg"));
pub static OPENROUTER_COLOR: Icon = Icon::svg("wm-prov-openrouter-color", include_str!("../assets/providers/openrouter-color.svg"));
pub static PERPLEXITY: Icon = Icon::svg("wm-prov-perplexity", include_str!("../assets/providers/perplexity.svg"));
pub static PI: Icon = Icon::svg("wm-prov-pi", include_str!("../assets/providers/pi.svg"));
pub static QWEN_COLOR: Icon = Icon::svg("wm-prov-qwen-color", include_str!("../assets/providers/qwen-color.svg"));
pub static RUNWARE: Icon = Icon::svg("wm-prov-runware", include_str!("../assets/providers/runware.svg"));
pub static TOGETHER: Icon = Icon::svg("wm-prov-together", include_str!("../assets/providers/together.svg"));
pub static XAI: Icon = Icon::svg("wm-prov-xai", include_str!("../assets/providers/xai.svg"));
pub static ZAI: Icon = Icon::svg("wm-prov-zai", include_str!("../assets/providers/zai.svg"));

/// Resolve any provider, harness id, or API route (e.g. `claude`, `codex`,
/// `api:openrouter::...`, `gemini`, `deepseek`, `xai`, `incode`) to its exact brand icon.
/// Mirrors `D:\Projects\watchman\src\features\sessions\ui\HarnessIcon.tsx`.
pub fn resolve_provider(name_or_route: &str) -> &'static Icon {
    let raw = name_or_route.trim().to_ascii_lowercase();
    let cleaned = raw
        .strip_prefix("api:")
        .or_else(|| raw.strip_prefix("incode:"))
        .unwrap_or(&raw);
    let head = cleaned.split("::").next().unwrap_or(cleaned);
    let compact: String = head
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();

    match compact.as_str() {
        s if s.starts_with("claudecode") => &CLAUDECODE_COLOR,
        s if s.starts_with("claude") => &CLAUDE,
        s if s.starts_with("anthropic") => &ANTHROPIC,
        "codex" => &CODEX,
        s if s.starts_with("openai") || s.starts_with("chatgpt") || s.starts_with("gpt") => &OPENAI,
        s if s.starts_with("antigravity") || s == "agy" => &ANTIGRAVITY,
        s if s.starts_with("gemini") || s.starts_with("google") => &GEMINI,
        s if s.starts_with("copilot") || s == "githubcopilot" => &COPILOT,
        s if s.starts_with("opencode") => &OPENCODE,
        s if s.starts_with("cursor") => &CURSOR,
        s if s.starts_with("deepseek") => &DEEPSEEK_COLOR,
        s if s.starts_with("qwen") => &QWEN_COLOR,
        s if s.starts_with("alibaba") || s.starts_with("dashscope") => &ALIBABA_COLOR,
        s if s.starts_with("openrouter") => &OPENROUTER_COLOR,
        s if s.starts_with("zai") || s.starts_with("zhipu") || s == "glm" => &ZAI,
        s if s.starts_with("grok") => &GROK,
        s if s.starts_with("xai") => &XAI,
        s if s.starts_with("groq") => &GROQ,
        s if s.starts_with("mistral") => &MISTRAL,
        s if s.starts_with("together") => &TOGETHER,
        s if s.starts_with("perplexity") || s == "pplx" => &PERPLEXITY,
        s if s.starts_with("nvidia") || s == "nim" => &NVIDIA,
        s if s.starts_with("ollama") => &OLLAMA,
        s if s.starts_with("cohere") => &COHERE,
        s if s.starts_with("fireworks") => &FIREWORKS,
        s if s.starts_with("huggingface") || s == "hf" => &HUGGINGFACE,
        s if s.starts_with("meta") || s.starts_with("llama") => &META,
        s if s.starts_with("minimax") => &MINIMAX,
        s if s.starts_with("moonshot") || s.starts_with("kimi") => &MOONSHOT,
        s if s.starts_with("fal") => &FAL,
        s if s.starts_with("runware") => &RUNWARE,
        s if s.starts_with("atlas") => &ATLASCLOUD,
        s if s.starts_with("hermes") => &HERMES,
        "pi" => &PI,
        "omp" => &OMP,
        "fx" => &FX,
        s if s.starts_with("incord") || s.starts_with("incode") || s.starts_with("manthan") || s == "local" => &crate::INCORD_MARK,
        _ => &API,
    }
}

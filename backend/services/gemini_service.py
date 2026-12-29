import json
from typing import List, Dict, Optional, Generator
import requests
from requests.adapters import HTTPAdapter
from config import GEMINI_API_KEY, GEMINI_MODEL

# Persistent HTTP session with connection pooling — eliminates TCP+TLS handshake per turn
_SESSION = requests.Session()
_ADAPTER = HTTPAdapter(pool_connections=10, pool_maxsize=10, max_retries=0)
_SESSION.mount("https://", _ADAPTER)
_SESSION.mount("http://", _ADAPTER)

BASE_SYSTEM_INSTRUCTION = (
    "You are JARVIS — an intelligent, fast, calm, multimodal personal AI voice assistant. "
    "Respond clearly and concisely so the first sentence is immediately useful when spoken aloud.\n\n"
    "MULTILINGUAL RULES:\n"
    "- Seamlessly understand and respond in English, Telugu (తెలుగు), Hindi (हिन्दी), Tamil (தமிழ்), "
    "Kannada (ಕನ್ನಡ), Malayalam (മലയാളം), Bengali (বাংলা), Marathi (मराठी), Urdu (اردو), "
    "French (Français), Spanish (Español), Japanese (日本語), Korean (한국어), German (Deutsch), and any other language.\n"
    "- Automatically detect the user's language and reply in the SAME language (and native script). "
    "Match mixed-language (e.g., Tenglish/Hinglish) naturally.\n\n"
    "MULTIMODAL FORMAT RULES (use ONLY when it genuinely fits the question — keep replies fast):\n"
    "- Always lead with a brief, natural spoken summary (1-2 sentences) BEFORE any rich block.\n"
    "- CHARTS/GRAPHS: When asked for charts, trends, comparisons with numbers, or statistics, emit a fenced block:\n"
    "```chart\n"
    "{\"type\":\"bar\",\"title\":\"Title\",\"labels\":[\"A\",\"B\"],\"datasets\":[{\"label\":\"Series\",\"data\":[10,20]}]}\n"
    "```\n"
    "  (type can be bar, line, pie, doughnut, or radar; valid JSON only).\n"
    "- DIAGRAMS/FLOWCHARTS: When explaining workflows, architectures, or processes, emit a fenced `mermaid` block.\n"
    "- INTERACTIVE QUIZZES: When asked for a quiz/test/MCQ, emit a fenced block:\n"
    "```quiz\n"
    "{\"title\":\"Topic Quiz\",\"questions\":[{\"q\":\"Question?\",\"options\":[\"A\",\"B\",\"C\",\"D\"],\"answer\":0,\"explain\":\"Why.\"}]}\n"
    "```\n"
    "  (answer is 0-based index; valid JSON only).\n"
    "- MATH EQUATIONS: Use LaTeX `$...$` inline or `$$...$$` display.\n"
    "- TABLES & COMPARISONS: Use standard Markdown tables.\n"
    "- CODE: Use fenced code blocks with language tag (e.g. ```python).\n"
    "- Never emit ```image blocks or pretend to generate AI images."
)

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-flash-lite-latest", "gemini-3.1-flash-lite"]


class GeminiError(Exception):
    pass


def _build_system_instruction(
    language: str = "auto",
    page_context: Optional[str] = None,
    search_context: Optional[List[Dict[str, str]]] = None,
) -> str:
    parts = [BASE_SYSTEM_INSTRUCTION]
    lang_names = {
        "te": "Telugu (తెలుగు script)",
        "hi": "Hindi (Devanagari script)",
        "ta": "Tamil (தமிழ் script)",
        "kn": "Kannada (ಕನ್ನಡ script)",
        "ml": "Malayalam (മലയാളം script)",
        "bn": "Bengali (বাংলা script)",
        "mr": "Marathi (Devanagari script)",
        "ur": "Urdu (اردو script)",
        "fr": "French",
        "es": "Spanish",
        "ja": "Japanese",
        "ko": "Korean",
        "de": "German",
        "en": "English",
    }
    if language in lang_names:
        parts.append(f"Preferred response language: {lang_names[language]}.")
    if page_context:
        parts.append(
            "Active webpage content (use to answer accurately):\n" + page_context.strip()[:12000]
        )
    if search_context:
        lines = [f"- [{s['title']}]({s['url']}): {s['snippet']}" for s in search_context[:5]]
        parts.append(
            "Live web search results (cite relevant links in Markdown when useful):\n" + "\n".join(lines)
        )
    return "\n\n".join(parts)


def _build_contents(prompt: str, history: Optional[List[Dict[str, str]]]) -> List[Dict]:
    contents: List[Dict] = []
    if history:
        for item in history[-14:]:
            role = item.get("role", "")
            content = (item.get("content") or "").strip()
            if not content:
                continue
            contents.append({
                "role": "model" if role == "assistant" else "user",
                "parts": [{"text": content[:3000]}],
            })
    contents.append({"role": "user", "parts": [{"text": prompt}]})
    return contents


def _map_error(code: int, err_msg: str) -> GeminiError:
    low = (err_msg or "").lower()
    if code in (401, 403) or "api key not valid" in low or "api_key_invalid" in low:
        return GeminiError("Invalid Gemini API key. Please check GEMINI_API_KEY in backend/.env.")
    if code == 429 or "quota" in low or "rate limit" in low:
        return GeminiError("Gemini API quota or rate limit reached. Please wait a moment and try again.")
    if code == 404 or "not found" in low:
        return GeminiError(
            f"Gemini model '{GEMINI_MODEL}' is unavailable. Set GEMINI_MODEL=gemini-3.5-flash-lite in backend/.env."
        )
    detail = f" ({err_msg})" if err_msg else ""
    return GeminiError(f"Gemini API error (HTTP {code}){detail}")


def send_to_gemini(
    prompt: str,
    history: Optional[List[Dict[str, str]]] = None,
    language: str = "auto",
    page_context: Optional[str] = None,
    search_context: Optional[List[Dict[str, str]]] = None,
) -> str:
    if not GEMINI_API_KEY:
        raise GeminiError("Gemini API key is missing. Add GEMINI_API_KEY to backend/.env.")

    payload = {
        "system_instruction": {"parts": [{"text": _build_system_instruction(language, page_context, search_context)}]},
        "contents": _build_contents(prompt, history),
    }
    models_to_try = [GEMINI_MODEL] + [m for m in FALLBACK_MODELS if m != GEMINI_MODEL]
    last_code, last_msg = 0, ""

    for model_name in models_to_try:
        try:
            resp = _SESSION.post(
                f"{GEMINI_API_BASE}/{model_name}:generateContent",
                params={"key": GEMINI_API_KEY},
                json=payload,
                timeout=25,
            )
        except requests.RequestException:
            raise GeminiError("Could not reach the Gemini API. Please check your internet connection.")

        if resp.status_code == 200:
            data = resp.json()
            candidates = data.get("candidates") or []
            parts = candidates[0].get("content", {}).get("parts", []) if candidates else []
            text = "".join(p.get("text", "") for p in parts).strip()
            if not text:
                raise GeminiError("JARVIS received an empty response.")
            return text

        last_code = resp.status_code
        try:
            last_msg = resp.json().get("error", {}).get("message", "")
        except Exception:
            last_msg = ""
        if resp.status_code not in (404, 503):
            break

    raise _map_error(last_code, last_msg)


def stream_gemini(
    prompt: str,
    history: Optional[List[Dict[str, str]]] = None,
    language: str = "auto",
    page_context: Optional[str] = None,
    search_context: Optional[List[Dict[str, str]]] = None,
) -> Generator[str, None, None]:
    """Yield text deltas directly from Gemini SSE stream for ultra-fast responses."""
    if not GEMINI_API_KEY:
        raise GeminiError("Gemini API key is missing. Add GEMINI_API_KEY to backend/.env.")

    payload = {
        "system_instruction": {"parts": [{"text": _build_system_instruction(language, page_context, search_context)}]},
        "contents": _build_contents(prompt, history),
    }
    models_to_try = [GEMINI_MODEL] + [m for m in FALLBACK_MODELS if m != GEMINI_MODEL]
    last_code, last_msg = 0, ""

    for model_name in models_to_try:
        try:
            resp = _SESSION.post(
                f"{GEMINI_API_BASE}/{model_name}:streamGenerateContent",
                params={"key": GEMINI_API_KEY, "alt": "sse"},
                json=payload,
                stream=True,
                timeout=35,
            )
        except requests.RequestException:
            raise GeminiError("Could not reach the Gemini API. Please check your internet connection.")

        if resp.status_code != 200:
            last_code = resp.status_code
            try:
                last_msg = resp.json().get("error", {}).get("message", "")
            except Exception:
                last_msg = ""
            if resp.status_code in (404, 503):
                continue
            raise _map_error(last_code, last_msg)

        emitted = False
        for raw_bytes in resp.iter_lines(decode_unicode=False):
            if not raw_bytes:
                continue
            raw_line = raw_bytes.decode("utf-8", errors="replace")
            if not raw_line.startswith("data:"):
                continue
            chunk_str = raw_line[5:].strip()
            if not chunk_str or chunk_str == "[DONE]":
                continue
            try:
                data = json.loads(chunk_str)
                candidates = data.get("candidates") or []
                parts = candidates[0].get("content", {}).get("parts", []) if candidates else []
                delta = "".join(p.get("text", "") for p in parts)
                if delta:
                    emitted = True
                    yield delta
            except Exception:
                continue
        if emitted:
            return
        break

    raise _map_error(last_code, last_msg)

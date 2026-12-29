import ast
import math
import operator
import random
import re
import secrets
import string
from datetime import datetime
from typing import List, Dict, Optional
import wikipedia

from services import automation_service as auto
from services import notes_service as notes
from services.gemini_service import send_to_gemini
from services.search_service import search_web
from services.weather_service import get_weather

JOKES = [
    "Why do programmers prefer dark mode? Because light attracts bugs.",
    "There are 10 kinds of people in the world: those who understand binary and those who don't.",
    "A SQL query walks into a bar, walks up to two tables, and asks: 'Can I join you?'",
    "Why did the developer go broke? Because he used up all his cache.",
    "How many programmers does it take to change a light bulb? None — that's a hardware problem.",
    "Why do Java developers wear glasses? Because they don't C#.",
]

_SAFE_OPS = {
    ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
    ast.Div: operator.truediv, ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod,
    ast.Pow: operator.pow, ast.USub: operator.neg, ast.UAdd: operator.pos,
}
_SAFE_FUNCS = {
    "sqrt": math.sqrt, "abs": abs, "round": round,
    "sin": lambda x: math.sin(math.radians(x)),
    "cos": lambda x: math.cos(math.radians(x)),
    "tan": lambda x: math.tan(math.radians(x)),
    "log": math.log10, "ln": math.log, "pi": math.pi, "e": math.e,
}

_SENSITIVE_CLICK_WORDS = {"delete", "remove", "buy", "pay", "checkout", "purchase", "send", "submit", "confirm", "uninstall", "transfer"}
_LIVE_INFO_RE = re.compile(
    r"\b(latest|today'?s?\s+news|breaking news|current news|live score|who won|stock price|price of|search the web|search online|look up online)\b",
    re.I,
)
_EXPLICIT_IMG_SEARCH_RE = re.compile(
    r"^(?:show(?:\s+me)?|find|get|display|search(?:\s+google)?\s+for)\s+(?:images?|pictures?|photos?|pics?)\s+(?:of|for)\s+(.+)$|"
    r"^(?:images?|pictures?|photos?|pics?)\s+of\s+(.+)$|"
    r"^google\s+images?\s+(?:of|for)\s+(.+)$",
    re.I,
)
_VISUAL_TOPIC_RE = re.compile(
    r"^(?:who is|who was|what is (?:a|an|the)|tell me about|explain about|where is|describe)\s+([a-zA-Z0-9\s\-']+)$",
    re.I,
)
_NON_VISUAL_WORDS = {
    "code", "python", "javascript", "recursion", "algorithm", "function", "api", "json", "sql",
    "html", "css", "bug", "error", "math", "formula", "equation", "derivative", "integral",
    "quiz", "joke", "time", "date", "password", "note", "timer", "meaning", "difference",
    "streaming", "your name", "you", "jarvis",
}


def extract_visual_topic(text: str) -> Optional[str]:
    """Return a clean image search query when the prompt is clearly about a visual topic."""
    raw = (text or "").strip().rstrip("?.!")
    if m := _EXPLICIT_IMG_SEARCH_RE.match(raw):
        return (m.group(1) or m.group(2) or m.group(3) or "").strip()
    if m := _VISUAL_TOPIC_RE.match(raw):
        topic = m.group(1).strip()
        if 2 <= len(topic) <= 50 and not any(w in topic.lower() for w in _NON_VISUAL_WORDS):
            return topic
    return None


def _safe_eval(expr: str) -> float:
    cleaned = (
        expr.lower().replace("×", "*").replace("÷", "/").replace("^", "**")
        .replace("x", "*").replace("plus", "+").replace("minus", "-")
        .replace("times", "*").replace("multiplied by", "*").replace("divided by", "/").strip()
    )
    if m := re.match(r"^(\d+(?:\.\d+)?)\s*%\s*of\s*(\d+(?:\.\d+)?)$", cleaned):
        return (float(m[1]) / 100.0) * float(m[2])
    cleaned = re.sub(r"(\d+(?:\.\d+)?)\s*%", r"(\1/100)", cleaned)
    tree = ast.parse(cleaned, mode="eval")

    def _eval(node):
        if isinstance(node, ast.Expression):
            return _eval(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return node.value
        if isinstance(node, ast.BinOp) and type(node.op) in _SAFE_OPS:
            if isinstance(node.op, ast.Pow):
                right = _eval(node.right)
                if abs(right) > 1000:
                    raise ValueError("Exponent too large")
                return _SAFE_OPS[type(node.op)](_eval(node.left), right)
            return _SAFE_OPS[type(node.op)](_eval(node.left), _eval(node.right))
        if isinstance(node, ast.UnaryOp) and type(node.op) in _SAFE_OPS:
            return _SAFE_OPS[type(node.op)](_eval(node.operand))
        if isinstance(node, ast.Name) and node.id in _SAFE_FUNCS and isinstance(_SAFE_FUNCS[node.id], (int, float)):
            return _SAFE_FUNCS[node.id]
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in _SAFE_FUNCS:
            fn = _SAFE_FUNCS[node.func.id]
            if callable(fn):
                return fn(*[_eval(a) for a in node.args])
        raise ValueError("Unsupported expression")

    return _eval(tree)


def _format_num(val: float) -> str:
    if isinstance(val, float) and val.is_integer():
        return str(int(val))
    return f"{val:.6g}" if isinstance(val, float) else str(val)


def _r(response: str, action: str, **extra) -> dict:
    payload = {"response": response, "action": action}
    for k, v in extra.items():
        if v is not None:
            payload[k] = v
    return payload


def _parse_timer(t: str) -> Optional[dict]:
    m = re.search(
        r"(?:set (?:a )?timer(?: for)?|timer(?: for)?|countdown(?: for)?)\s+(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)",
        t,
    )
    if not m:
        return None
    amount = int(m[1])
    unit = m[2]
    if unit.startswith("h"):
        seconds, label = amount * 3600, f"{amount} hour{'s' if amount != 1 else ''}"
    elif unit.startswith("m"):
        seconds, label = amount * 60, f"{amount} minute{'s' if amount != 1 else ''}"
    else:
        seconds, label = amount, f"{amount} second{'s' if amount != 1 else ''}"
    if seconds <= 0 or seconds > 86400:
        return None
    return {"seconds": seconds, "label": label}


def _has_telugu(text: str) -> bool:
    return bool(re.search(r"[\u0C00-\u0C7F]", text))


def needs_web_search(text: str) -> bool:
    return bool(_LIVE_INFO_RE.search(text or ""))


_ORDINALS = {
    "first": 1, "1st": 1, "one": 1,
    "second": 2, "2nd": 2, "two": 2,
    "third": 3, "3rd": 3, "three": 3,
    "fourth": 4, "4th": 4, "four": 4,
    "fifth": 5, "5th": 5, "five": 5,
    "sixth": 6, "6th": 6, "six": 6,
    "seventh": 7, "7th": 7, "seven": 7,
    "eighth": 8, "8th": 8, "eight": 8,
    "ninth": 9, "9th": 9, "nine": 9,
    "tenth": 10, "10th": 10, "ten": 10,
}

_LANG_NAME_TO_CODE = {
    "english": ("en", "en-IN", "English"),
    "telugu": ("te", "te-IN", "Telugu"),
    "hindi": ("hi", "hi-IN", "Hindi"),
    "tamil": ("ta", "ta-IN", "Tamil"),
    "kannada": ("kn", "kn-IN", "Kannada"),
    "malayalam": ("ml", "ml-IN", "Malayalam"),
    "bengali": ("bn", "bn-IN", "Bengali"),
    "marathi": ("mr", "mr-IN", "Marathi"),
    "urdu": ("ur", "ur-IN", "Urdu"),
    "french": ("fr", "fr-FR", "French"),
    "spanish": ("es", "es-ES", "Spanish"),
    "german": ("de", "de-DE", "German"),
    "japanese": ("ja", "ja-JP", "Japanese"),
    "korean": ("ko", "ko-KR", "Korean"),
}


def _parse_voice_pref_command(t: str) -> Optional[dict]:
    """Detect voice gender and/or language switch commands."""
    want_gender = None
    if re.search(r"\b(male|man|boy)\b", t) and re.search(r"\b(voice|speak|talk|change|switch|use)\b", t):
        want_gender = "Male"
    elif re.search(r"\b(female|woman|girl|lady)\b", t) and re.search(r"\b(voice|speak|talk|change|switch|use)\b", t):
        want_gender = "Female"

    want_lang = None
    for name, info in _LANG_NAME_TO_CODE.items():
        if re.search(rf"\b{name}\b", t) and re.search(r"\b(speak|talk|switch|change|use|voice|respond|reply|in)\b", t):
            want_lang = info
            break

    if not want_gender and not want_lang:
        return None
    return {"gender": want_gender, "lang": want_lang}


def try_local_command(
    text: str,
    default_city: str = "",
    language: str = "auto",
) -> Optional[dict]:
    """Handle instant local/browser commands without calling Gemini. Returns None if AI should handle it."""
    raw = text.strip()
    # Strip leading wake phrase so "Hey JARVIS, open Gmail" runs instantly without calling Gemini
    raw = re.sub(r"^(?:hey|hi|ok|okay)\s+jarvis[,.\s]+", "", raw, flags=re.I).strip()
    raw = re.sub(r"^(?:హే\s*జార్విస్|జార్విస్)[,.\s]+", "", raw).strip()
    t = raw.lower().rstrip("?.!")

    # Voice Gender / Language Switching Commands
    if vp := _parse_voice_pref_command(t):
        pref = {}
        parts = []
        if vp["lang"]:
            short, locale, label = vp["lang"]
            pref["lang"] = locale
            pref["short_lang"] = short
            parts.append(label)
        if vp["gender"]:
            pref["gender"] = vp["gender"]
            parts.append(f"{vp['gender'].lower()} voice")
        if vp["lang"] and vp["lang"][0] == "te":
            reply = (
                "సరే, ఇకపై నేను తెలుగులో పురుష స్వరంతో మాట్లాడతాను."
                if vp["gender"] == "Male"
                else ("సరే, ఇకపై నేను తెలుగులో స్త్రీ స్వరంతో మాట్లాడతాను." if vp["gender"] == "Female" else "సరే, ఇకపై నేను తెలుగులో మాట్లాడతాను.")
            )
        else:
            reply = f"Voice updated to {' with '.join(parts)}."
        return _r(reply, "voice_settings", voice_preference=pref)

    # Greetings (English + Indian languages)
    if t in {"hi", "hello", "hey", "hey jarvis", "hello jarvis", "hi jarvis", "good morning", "good afternoon", "good evening", "jarvis"}:
        if language == "te":
            return _r("నమస్కారం! నేను జార్విస్. మీకు ఎలా సహాయం చేయగలను?", "greeting")
        if language == "hi":
            return _r("नमस्ते! मैं जार्विस हूँ। मैं आपकी कैसे मदद कर सकता हूँ?", "greeting")
        hour = datetime.now().hour
        greet = "Good morning" if hour < 12 else ("Good afternoon" if hour < 17 else "Good evening")
        return _r(f"{greet}. JARVIS online. How can I help?", "greeting")
    if t in {"నమస్కారం", "హలో", "హే జార్విస్", "జార్విస్"}:
        return _r("నమస్కారం! నేను జార్విస్. మీకు ఎలా సహాయం చేయగలను?", "greeting")
    if t in {"नमस्ते", "हेलो", "जार्विस"}:
        return _r("नमस्ते! मैं जार्विस हूँ। मैं आपकी कैसे मदद कर सकता हूँ?", "greeting")

    # Browser Extension Control Commands (always fresh across ALL windows)
    if re.search(r"\b(list|show|what)\s+(?:all\s+)?(?:open\s+)?tabs\b|^tabs$|^all tabs$", t):
        return _r("Checking all open browser tabs.", "browser", browser_action={"type": "list_tabs"})
    if t in {"new tab", "open new tab", "open a new tab"}:
        return _r("Opening a new tab.", "browser", browser_action={"type": "new_tab"})
    if re.search(r"\b(?:switch to |go to |focus )?(?:the )?(?:other|next|another) (?:browser )?window\b", t):
        return _r("Switching to the other browser window.", "browser", browser_action={"type": "switch_window"})
    if re.search(r"\b(?:switch to |go to |open )?(?:the )?tab (?:i )?(?:haven'?t|have not|never) (?:opened|visited|activated)(?: yet)?\b|\bunvisited tab\b|\bunloaded tab\b", t):
        return _r("Looking for an unvisited tab.", "browser", browser_action={"type": "switch_tab", "mode": "unvisited"})
    if re.search(r"^(?:switch to |go to )?(?:the )?next tab$", t):
        return _r("Switching to the next tab.", "browser", browser_action={"type": "switch_tab", "direction": "next"})
    if re.search(r"^(?:switch to |go to )?(?:the )?(?:previous|prev|last) tab$", t):
        return _r("Switching to the previous tab.", "browser", browser_action={"type": "switch_tab", "direction": "prev"})
    if m := re.search(r"^(?:switch to |go to )(?:the )?(\w+)\s+tab$", t):
        if m[1] in _ORDINALS:
            num = _ORDINALS[m[1]]
            return _r(f"Switching to tab {num}.", "browser", browser_action={"type": "switch_tab", "index": num})
    if m := re.search(r"^(?:switch to |go to )(?:the )?tab\s+#?(\d+)$", t):
        return _r(f"Switching to tab {m[1]}.", "browser", browser_action={"type": "switch_tab", "index": int(m[1])})
    if m := re.search(r"^(?:switch to |go to )(?:the )?(?:tab\s+)?(.+?)(?:\s+tab)?$", t):
        target = m[1].strip()
        if target and target not in {"the", "other"}:
            return _r(f"Switching to {target}.", "browser", browser_action={"type": "switch_tab", "query": target})
    if t in {"close tab", "close this tab", "close current tab"}:
        return _r("Closing the current tab.", "browser", browser_action={"type": "close_tab"}, confirm_required=True)
    if m := re.search(r"^close tab\s+(.+)$", t):
        return _r(f"Closing tab matching '{m[1]}'.", "browser", browser_action={"type": "close_tab", "query": m[1].strip()}, confirm_required=True)
    if t in {"refresh", "reload", "refresh page", "reload page", "refresh tab", "reload tab"}:
        return _r("Reloading the page.", "browser", browser_action={"type": "reload"})
    if t in {"go back", "back", "previous page"}:
        return _r("Going back.", "browser", browser_action={"type": "back"})
    if t in {"go forward", "forward", "next page"}:
        return _r("Going forward.", "browser", browser_action={"type": "forward"})
    if re.search(r"^scroll\s+(down|up|to top|top|to bottom|bottom)$", t):
        direction = re.search(r"(down|up|top|bottom)", t).group(1)
        return _r(f"Scrolling {direction}.", "browser", browser_action={"type": "scroll", "direction": direction})
    if m := re.search(r"^click(?: on)?\s+(.+)$", t):
        target = m[1].strip()
        is_sensitive = any(w in target.lower() for w in _SENSITIVE_CLICK_WORDS)
        return _r(
            f"Attempting to click '{target}'.",
            "browser",
            browser_action={"type": "click", "target": target},
            confirm_required=is_sensitive,
        )
    if re.search(r"\b(read|extract)\s+(?:this\s+|the\s+)?(?:page|webpage|site|article|tab)\b", t):
        return _r("Reading the active webpage.", "browser", browser_action={"type": "read_page", "summarize": False})
    if re.search(r"\bsummari[sz]e\s+(?:this\s+|the\s+)?(?:page|webpage|site|article|tab)\b", t):
        return _r("Summarizing the active webpage.", "browser", browser_action={"type": "read_page", "summarize": True})

    # Explicit Google Image Search (separate from AI image generation!)
    if m := _EXPLICIT_IMG_SEARCH_RE.match(raw.rstrip("?.!")):
        query = (m.group(1) or m.group(2) or m.group(3) or "").strip()
        if query:
            return _r(
                f"Here are real-world images of {query}.",
                "image_search",
                image_query=query,
            )

    # Play on YouTube
    if m := re.search(r"^play (.+?)(?: on youtube)?$", t):
        res = auto.youtube_search(m[1].strip())
        return _r(res["text"], "youtube", url=res["url"], url_label=res["label"], browser_action=res["browser_action"])

    # Google Search
    if m := re.search(r"^(?:search google for|search for|google search|google) (.+)$", t):
        res = auto.google_search(m[1].strip())
        results = search_web(m[1].strip(), max_results=5)
        return _r(
            res["text"],
            "google",
            url=res["url"],
            url_label=res["label"],
            links=results,
            browser_action=res["browser_action"],
        )

    # Multilingual / Tenglish / Hinglish "open" and "switch" commands
    if m := re.search(r"^(.+?)\s+(?:ki|ku|ko)\s+switch\s+(?:avvu|avvandi|cheyyi|cheyi|karo)$", t):
        target = m[1].strip()
        res = auto.open_site(target, allow_web_lookup=False)
        match_hint = res["browser_action"]["match"] if res.get("browser_action") else None
        return _r(
            f"Switching to {target}.",
            "browser",
            browser_action={"type": "switch_tab", "query": target, "match": match_hint},
        )
    if m := re.search(r"^(.+?)\s+(?:కి|కు)\s+(?:స్విచ్\s*అవ్వు|స్విచ్\s*అవ్వండి|వెళ్ళు)$", t):
        target = m[1].strip()
        return _r(f"Switching to {target}.", "browser", browser_action={"type": "switch_tab", "query": target})
    if m := re.search(r"^(.+?)\s+(?:open\s+(?:cheyyi|cheyi|chey|cheyandi|karo|kardo)|kholo|teeyu|ఓపెన్\s*చేయి|ఓపెన్\s*చేయండి|తెరువు)$", t):
        target = m[1].strip()
        if target in auto.APPS:
            res = auto.open_app(target)
            return _r(res["text"], "app")
        res = auto.open_site(target)
        return _r(res["text"], "website", url=res["url"], url_label=res["label"], browser_action=res["browser_action"])

    # Open websites (all 27 Google apps + popular + domain + web lookup) or desktop apps
    if m := re.search(r"^open\s+(?:the\s+)?(.+)$", t):
        target = m[1].strip()
        if target in auto.APPS:
            res = auto.open_app(target)
            return _r(res["text"], "app")
        res = auto.open_site(target)
        if res["url"] or target in auto.SITES:
            return _r(res["text"], "website", url=res["url"], url_label=res["label"], browser_action=res["browser_action"])
        # If target looks like a website request (not a sentence), ask for clarification
        if len(target.split()) <= 3:
            return _r(res["text"], "website")

    # Timers
    if timer := _parse_timer(t):
        return _r(f"Timer set for {timer['label']}.", "timer", timer=timer)

    # Notes CRUD
    if m := re.search(r"^(?:take a note|add a note|add note|note down|remember that|save note)\s*:?\s+(.+)$", raw, re.I):
        note = notes.add_note(m[1].strip())
        return _r(f"Saved note #{note['id']}: \"{note['content']}\"", "note", note=note)
    if t in {"show notes", "show my notes", "list notes", "my notes", "read my notes", "notes"}:
        all_notes = notes.list_notes()
        if not all_notes:
            return _r("You don't have any saved notes yet.", "note")
        lines = [f"- **#{n['id']}** {'~~' + n['content'] + '~~' if n['completed'] else n['content']}" for n in all_notes[:12]]
        return _r("Here are your notes:\n" + "\n".join(lines), "note", notes=all_notes)
    if m := re.search(r"^delete note #?(\d+)$", t):
        ok = notes.delete_note(int(m[1]))
        return _r(f"Deleted note #{m[1]}." if ok else f"Note #{m[1]} not found.", "note")
    if t in {"clear notes", "delete all notes"}:
        count = notes.clear_notes()
        return _r(f"Cleared {count} note{'s' if count != 1 else ''}.", "note")

    # Time & Date
    if (re.search(r"\b(time)\b", t) and re.search(r"\b(what|current|tell|now|is it)\b|^time$", t)) or "సమయం" in t:
        now = datetime.now().strftime("%I:%M %p")
        if language == "te" or _has_telugu(raw):
            return _r(f"ప్రస్తుత సమయం {now}.", "time")
        return _r(f"It's {now}.", "time")
    if re.search(r"\b(date|day is it|today's date)\b", t) or "తేదీ" in t:
        today = datetime.now().strftime("%A, %d %B %Y")
        if language == "te" or _has_telugu(raw):
            return _r(f"ఈరోజు తేదీ {today}.", "date")
        return _r(f"Today is {today}.", "date")

    # Jokes & utilities
    if "joke" in t:
        return _r(random.choice(JOKES), "joke")
    if any(p in t for p in ("flip a coin", "coin flip", "toss a coin")):
        return _r(f"It landed on **{random.choice(['Heads', 'Tails'])}**.", "utility")
    if re.search(r"roll (?:a )?(?:(\d+)\s*)?d(?:ie|ice)(?:s)?", t):
        return _r(f"You rolled a **{random.randint(1, 6)}**.", "utility")
    if m := re.search(r"random number between (\d+) and (\d+)", t):
        a, b = sorted((int(m[1]), int(m[2])))
        return _r(f"Random number between {a} and {b}: **{random.randint(a, b)}**.", "utility")
    if "generate" in t and "password" in t:
        length = max(8, min(64, int(m[1]))) if (m := re.search(r"(\d+)", t)) else 16
        alphabet = string.ascii_letters + string.digits + "!@#$%^&*"
        pwd = "".join(secrets.choice(alphabet) for _ in range(length))
        return _r(f"Here's a secure {length}-character password:\n```\n{pwd}\n```", "utility")

    # Safe Calculator
    if m := re.search(r"^(?:calculate|calc|compute|solve|what is|what's)\s+([0-9+\-*/().%\s^x×÷a-z]+)$", t):
        candidate = m[1].strip()
        if re.search(r"\d", candidate) and re.search(r"[+\-*/%^×÷]|percent|of|sqrt|plus|minus|times|divided", candidate):
            try:
                return _r(f"`{candidate}` = **{_format_num(_safe_eval(candidate))}**", "calculator")
            except Exception:
                pass

    # Weather
    if "weather" in t or "వాతావరణం" in t:
        city = default_city
        if m := re.search(r"\b(?:in|for|at)\s+([a-zA-Z\s,]+)$", t):
            city = re.sub(r"\b(today|tomorrow|now|right now|please|outside)\b", "", m[1]).strip(" ,")
        res = get_weather(city)
        return _r(res["text"], "weather", weather=res["data"])

    # Wikipedia
    if m := re.search(r"^(?:search wikipedia for|wikipedia|wiki)\s+(.+)$", t):
        topic = m[1].strip()
        try:
            summary = wikipedia.summary(topic, sentences=3, auto_suggest=True)
            url = f"https://en.wikipedia.org/wiki/{topic.replace(' ', '_')}"
            return _r(summary, "wikipedia", url=url, url_label=f"Wikipedia: {topic.title()}", browser_action={"type": "open_url", "url": url})
        except wikipedia.DisambiguationError as e:
            return _r(f"'{topic}' is ambiguous. Did you mean: {', '.join(e.options[:5])}?", "wikipedia")
        except wikipedia.PageError:
            return _r(f"I couldn't find a Wikipedia page for '{topic}'.", "wikipedia")
        except Exception:
            return _r("Unable to reach Wikipedia right now.", "wikipedia")

    return None


def process_command(
    text: str,
    history: Optional[List[Dict[str, str]]] = None,
    default_city: str = "",
    language: str = "auto",
    page_context: Optional[str] = None,
) -> dict:
    if not page_context:
        local = try_local_command(text, default_city=default_city, language=language)
        if local is not None:
            return local
    links = search_web(text, max_results=4) if (not page_context and needs_web_search(text)) else None
    reply = send_to_gemini(
        text.strip(),
        history=history,
        language=language,
        page_context=page_context,
        search_context=links,
    )
    return _r(reply, "gemini", links=links)

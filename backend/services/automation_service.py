import platform
import re
import shutil
import subprocess
from typing import Optional, Tuple
from urllib.parse import quote_plus, urlparse

from services.search_service import search_web

# All 27 major Google applications + popular web platforms + aliases
SITES = {
    # --- Google Applications (27) ---
    "google": "https://www.google.com",
    "google search": "https://www.google.com",
    "gmail": "https://mail.google.com",
    "google mail": "https://mail.google.com",
    "mail": "https://mail.google.com",
    "youtube": "https://www.youtube.com",
    "yt": "https://www.youtube.com",
    "google drive": "https://drive.google.com",
    "drive": "https://drive.google.com",
    "google docs": "https://docs.google.com/document/u/0/",
    "docs": "https://docs.google.com/document/u/0/",
    "google sheets": "https://docs.google.com/spreadsheets/u/0/",
    "sheets": "https://docs.google.com/spreadsheets/u/0/",
    "spreadsheets": "https://docs.google.com/spreadsheets/u/0/",
    "google slides": "https://docs.google.com/presentation/u/0/",
    "slides": "https://docs.google.com/presentation/u/0/",
    "google maps": "https://maps.google.com",
    "maps": "https://maps.google.com",
    "google photos": "https://photos.google.com",
    "photos": "https://photos.google.com",
    "google calendar": "https://calendar.google.com",
    "calendar": "https://calendar.google.com",
    "google meet": "https://meet.google.com",
    "meet": "https://meet.google.com",
    "google classroom": "https://classroom.google.com",
    "classroom": "https://classroom.google.com",
    "google translate": "https://translate.google.com",
    "translate": "https://translate.google.com",
    "google keep": "https://keep.google.com",
    "keep": "https://keep.google.com",
    "google tasks": "https://tasks.google.com",
    "tasks": "https://tasks.google.com",
    "google contacts": "https://contacts.google.com",
    "contacts": "https://contacts.google.com",
    "google news": "https://news.google.com",
    "news": "https://news.google.com",
    "google gemini": "https://gemini.google.com",
    "gemini": "https://gemini.google.com",
    "google colab": "https://colab.research.google.com",
    "colab": "https://colab.research.google.com",
    "colaboratory": "https://colab.research.google.com",
    "google scholar": "https://scholar.google.com",
    "scholar": "https://scholar.google.com",
    "google earth": "https://earth.google.com",
    "earth": "https://earth.google.com",
    "google forms": "https://docs.google.com/forms/u/0/",
    "forms": "https://docs.google.com/forms/u/0/",
    "google play": "https://play.google.com",
    "play store": "https://play.google.com",
    "google finance": "https://www.google.com/finance/",
    "finance": "https://www.google.com/finance/",
    "google flights": "https://www.google.com/travel/flights",
    "flights": "https://www.google.com/travel/flights",
    "google books": "https://books.google.com",
    "books": "https://books.google.com",
    "google ai studio": "https://aistudio.google.com",
    "ai studio": "https://aistudio.google.com",
    "aistudio": "https://aistudio.google.com",

    # --- Telugu script aliases ---
    "జిమెయిల్": "https://mail.google.com",
    "యూట్యూబ్": "https://www.youtube.com",
    "గూగుల్ డ్రైవ్": "https://drive.google.com",
    "గూగుల్ మ్యాప్స్": "https://maps.google.com",
    "గూగుల్": "https://www.google.com",

    # --- Popular Platforms & Developer Tools ---
    "github": "https://github.com",
    "gh": "https://github.com",
    "linkedin": "https://www.linkedin.com",
    "instagram": "https://www.instagram.com",
    "insta": "https://www.instagram.com",
    "whatsapp": "https://web.whatsapp.com",
    "whatsapp web": "https://web.whatsapp.com",
    "chatgpt": "https://chatgpt.com",
    "openai": "https://chatgpt.com",
    "claude": "https://claude.ai",
    "perplexity": "https://www.perplexity.ai",
    "netflix": "https://www.netflix.com",
    "amazon": "https://www.amazon.in",
    "flipkart": "https://www.flipkart.com",
    "reddit": "https://www.reddit.com",
    "stackoverflow": "https://stackoverflow.com",
    "stack overflow": "https://stackoverflow.com",
    "wikipedia": "https://en.wikipedia.org",
    "spotify": "https://open.spotify.com",
    "twitter": "https://x.com",
    "x": "https://x.com",
    "facebook": "https://www.facebook.com",
    "discord": "https://discord.com/app",
    "notion": "https://www.notion.so",
    "figma": "https://www.figma.com",
    "canva": "https://www.canva.com",
    "zoom": "https://zoom.us",
    "slack": "https://app.slack.com",
    "twitch": "https://www.twitch.tv",
    "huggingface": "https://huggingface.co",
    "hugging face": "https://huggingface.co",
    "vercel": "https://vercel.com",
    "render": "https://dashboard.render.com",
    "leetcode": "https://leetcode.com",
    "kaggle": "https://www.kaggle.com",
    "coursera": "https://www.coursera.org",
    "udemy": "https://www.udemy.com",
}

APPS = {
    "vs code": {"Windows": ["code"], "Linux": ["code"], "Darwin": ["open", "-a", "Visual Studio Code"]},
    "vscode": {"Windows": ["code"], "Linux": ["code"], "Darwin": ["open", "-a", "Visual Studio Code"]},
    "calculator": {"Windows": ["calc"], "Linux": ["gnome-calculator"], "Darwin": ["open", "-a", "Calculator"]},
    "terminal": {"Windows": ["cmd"], "Linux": ["x-terminal-emulator"], "Darwin": ["open", "-a", "Terminal"]},
    "files": {"Windows": ["explorer"], "Linux": ["xdg-open", "."], "Darwin": ["open", "."]},
}

# Match key for precise tab matching (distinguishes Google Docs vs Sheets vs Slides vs Forms vs Drive!)
_MATCH_KEYS = {
    "https://docs.google.com/document/u/0/": "docs.google.com/document",
    "https://docs.google.com/spreadsheets/u/0/": "docs.google.com/spreadsheets",
    "https://docs.google.com/presentation/u/0/": "docs.google.com/presentation",
    "https://docs.google.com/forms/u/0/": "docs.google.com/forms",
    "https://www.google.com/finance/": "google.com/finance",
    "https://www.google.com/travel/flights": "google.com/travel/flights",
}

_DOMAIN_RE = re.compile(r"^(?:https?://)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(/.*)?$", re.I)


def _match_hint(url: str) -> str:
    if url in _MATCH_KEYS:
        return _MATCH_KEYS[url]
    try:
        return urlparse(url).netloc.replace("www.", "").lower()
    except Exception:
        return ""


def _resolve_via_web_search(name: str) -> Tuple[Optional[str], Optional[str]]:
    """Resolve an unknown website name to its official URL via web search with confidence check."""
    token = re.sub(r"[^a-z0-9]", "", name.lower())
    if len(token) < 2:
        return None, None
    results = search_web(f"{name} official website", max_results=4)
    for r in results:
        url = r.get("url", "")
        if not url.startswith(("http://", "https://")):
            continue
        parsed = urlparse(url)
        host = parsed.netloc.replace("www.", "").lower()
        host_clean = re.sub(r"[^a-z0-9]", "", host.split(".")[0])
        if token in host_clean or (len(host_clean) >= 3 and host_clean in token):
            official = f"{parsed.scheme}://{parsed.netloc}"
            return official, name.title()
    return None, None


def resolve_site_url(target: str, allow_web_lookup: bool = True) -> Tuple[Optional[str], Optional[str]]:
    raw = target.strip()
    key = raw.lower()
    if key in SITES:
        return SITES[key], raw.title() if key.isascii() else raw
    if _DOMAIN_RE.match(key):
        url = key if key.startswith(("http://", "https://")) else f"https://{key}"
        return url, key
    if allow_web_lookup:
        return _resolve_via_web_search(raw)
    return None, None


def open_site(name: str, allow_web_lookup: bool = True) -> dict:
    url, label = resolve_site_url(name, allow_web_lookup=allow_web_lookup)
    if not url:
        return {
            "text": f"I'm not confident which website '{name}' refers to. Could you share its exact name or domain (e.g. example.com)?",
            "url": None,
            "label": None,
            "browser_action": None,
        }
    return {
        "text": f"Opening {label}.",
        "url": url,
        "label": label,
        "browser_action": {
            "type": "open_or_switch",
            "url": url,
            "query": name.strip(),
            "match": _match_hint(url),
            "label": label,
        },
    }


def google_search(query: str) -> dict:
    url = "https://www.google.com/search?q=" + quote_plus(query)
    return {
        "text": f"Searching Google for '{query}'.",
        "url": url,
        "label": f"Google: {query}",
        "browser_action": {"type": "open_url", "url": url},
    }


def youtube_search(query: str) -> dict:
    url = "https://www.youtube.com/results?search_query=" + quote_plus(query)
    return {
        "text": f"Searching YouTube for '{query}'.",
        "url": url,
        "label": f"YouTube: {query}",
        "browser_action": {"type": "open_url", "url": url},
    }


def open_app(name: str) -> dict:
    cmd = APPS[name].get(platform.system())
    display = "VS Code" if name in ("vs code", "vscode") else name.title()
    if not cmd or not shutil.which(cmd[0]):
        return {"text": f"{display} isn't available on this system.", "url": None}
    try:
        subprocess.Popen(cmd)
        return {"text": f"Opening {display}.", "url": None}
    except Exception:
        return {"text": f"Could not launch {display}.", "url": None}

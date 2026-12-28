import platform
import re
import shutil
import subprocess
from urllib.parse import quote_plus

SITES = {
    "google": "https://www.google.com",
    "gmail": "https://mail.google.com",
    "youtube": "https://www.youtube.com",
    "github": "https://github.com",
    "reddit": "https://www.reddit.com",
    "linkedin": "https://www.linkedin.com",
    "stackoverflow": "https://stackoverflow.com",
    "stack overflow": "https://stackoverflow.com",
    "wikipedia": "https://en.wikipedia.org",
    "spotify": "https://open.spotify.com",
    "netflix": "https://www.netflix.com",
    "maps": "https://maps.google.com",
    "google maps": "https://maps.google.com",
    "drive": "https://drive.google.com",
    "google drive": "https://drive.google.com",
    "calendar": "https://calendar.google.com",
    "google calendar": "https://calendar.google.com",
    "news": "https://news.google.com",
    "twitter": "https://x.com",
    "x": "https://x.com",
    "amazon": "https://www.amazon.in",
    "chatgpt": "https://chatgpt.com",
    "whatsapp": "https://web.whatsapp.com",
}

APPS = {
    "vs code": {
        "Windows": ["code"],
        "Linux": ["code"],
        "Darwin": ["open", "-a", "Visual Studio Code"],
    },
    "vscode": {
        "Windows": ["code"],
        "Linux": ["code"],
        "Darwin": ["open", "-a", "Visual Studio Code"],
    },
    "calculator": {
        "Windows": ["calc"],
        "Linux": ["gnome-calculator"],
        "Darwin": ["open", "-a", "Calculator"],
    },
    "terminal": {
        "Windows": ["cmd"],
        "Linux": ["x-terminal-emulator"],
        "Darwin": ["open", "-a", "Terminal"],
    },
    "files": {
        "Windows": ["explorer"],
        "Linux": ["xdg-open", "."],
        "Darwin": ["open", "."],
    },
}

_DOMAIN_RE = re.compile(r"^(?:https?://)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(/.*)?$", re.I)


def resolve_site_url(target: str):
    key = target.strip().lower()
    if key in SITES:
        return SITES[key], key.title()
    if _DOMAIN_RE.match(key):
        url = key if key.startswith(("http://", "https://")) else f"https://{key}"
        return url, key
    return None, None


def open_site(name: str) -> dict:
    url, label = resolve_site_url(name)
    if not url:
        return {"text": f"I don't recognize the website '{name}'.", "url": None, "label": None}
    return {
        "text": f"Opening {label}.",
        "url": url,
        "label": label,
        "browser_action": {"type": "open_url", "url": url},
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
        subprocess.Popen(cmd)  # list args, no shell -> no injection
        return {"text": f"Opening {display}.", "url": None}
    except Exception:
        return {"text": f"Could not launch {display}.", "url": None}

import time
from typing import Dict, List, Tuple
import requests
from config import GOOGLE_CSE_API_KEY, GOOGLE_CSE_CX

_CACHE: Dict[str, Tuple[float, dict]] = {}
_CACHE_TTL = 600
_MAX_CACHE = 80


def _cache_get(key: str):
    item = _CACHE.get(key)
    if not item:
        return None
    expires, val = item
    if time.time() > expires:
        _CACHE.pop(key, None)
        return None
    return val


def _cache_set(key: str, val: dict):
    if len(_CACHE) >= _MAX_CACHE:
        oldest = min(_CACHE, key=lambda k: _CACHE[k][0])
        _CACHE.pop(oldest, None)
    _CACHE[key] = (time.time() + _CACHE_TTL, val)


def search_images(query: str, max_results: int = 8) -> dict:
    """Google Image Search ONLY via Google Custom Search JSON API (SafeSearch active)."""
    clean = (query or "").strip()
    if not clean:
        return {"ok": False, "configured": bool(GOOGLE_CSE_API_KEY and GOOGLE_CSE_CX), "provider": "Google Images", "query": "", "images": []}

    if not (GOOGLE_CSE_API_KEY and GOOGLE_CSE_CX):
        return {
            "ok": False,
            "configured": False,
            "provider": "Google Images",
            "query": clean,
            "images": [],
            "safe_search": True,
            "error": "Google Image Search is not configured. Add GOOGLE_CSE_API_KEY and GOOGLE_CSE_CX to backend/.env.",
        }

    cache_key = f"{clean.lower()}:{max_results}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    try:
        r = requests.get(
            "https://www.googleapis.com/customsearch/v1",
            params={
                "key": GOOGLE_CSE_API_KEY,
                "cx": GOOGLE_CSE_CX,
                "q": clean,
                "searchType": "image",
                "safe": "active",
                "num": min(10, max(1, max_results)),
                "imgSize": "large",
            },
            timeout=10,
        )
        if r.status_code != 200:
            err_msg = ""
            try:
                err_msg = r.json().get("error", {}).get("message", "")
            except Exception:
                pass
            return {
                "ok": False,
                "configured": True,
                "provider": "Google Images",
                "query": clean,
                "images": [],
                "safe_search": True,
                "error": err_msg or f"Google Image Search failed (HTTP {r.status_code}).",
            }

        items = r.json().get("items") or []
        images: List[Dict[str, str]] = []
        for it in items:
            img_url = (it.get("link") or "").strip()
            if not img_url.startswith(("http://", "https://")):
                continue
            info = it.get("image") or {}
            images.append({
                "title": (it.get("title") or clean).strip()[:120],
                "url": img_url,
                "full_url": img_url,
                "thumb": info.get("thumbnailLink") or img_url,
                "source_url": info.get("contextLink") or img_url,
                "source": it.get("displayLink") or "Google Images",
            })

        result = {
            "ok": bool(images),
            "configured": True,
            "provider": "Google Images",
            "query": clean,
            "images": images,
            "safe_search": True,
        }
        if images:
            _cache_set(cache_key, result)
        return result
    except requests.RequestException:
        return {
            "ok": False,
            "configured": True,
            "provider": "Google Images",
            "query": clean,
            "images": [],
            "safe_search": True,
            "error": "Unable to reach Google Image Search right now.",
        }

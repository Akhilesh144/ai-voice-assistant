import html
import re
from typing import List, Dict
from urllib.parse import quote_plus
import requests

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"
    )
}


def search_web(query: str, max_results: int = 5) -> List[Dict[str, str]]:
    """Retrieve real-time web search results via DuckDuckGo HTML endpoint."""
    q = query.strip()
    if not q:
        return []

    results: List[Dict[str, str]] = []
    try:
        r = requests.get(
            "https://html.duckduckgo.com/html/",
            params={"q": q},
            headers=HEADERS,
            timeout=10,
        )
        if r.status_code == 200:
            # Parse title, url, and snippet cleanly without extra deps
            blocks = re.findall(
                r'<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>(.*?)</a>.*?'
                r'(?:<a[^>]+class="result__snippet"[^>]*>(.*?)</a>|<div[^>]+class="result__snippet"[^>]*>(.*?)</div>)',
                r.text,
                re.S,
            )
            for raw_url, raw_title, snip1, snip2 in blocks:
                title = html.unescape(re.sub(r"<[^>]+>", "", raw_title)).strip()
                snippet = html.unescape(re.sub(r"<[^>]+>", "", snip1 or snip2)).strip()
                url = html.unescape(raw_url).strip()
                if "uddg=" in url:
                    m = re.search(r"uddg=([^&]+)", url)
                    if m:
                        from urllib.parse import unquote
                        url = unquote(m.group(1))
                if title and url.startswith(("http://", "https://")):
                    results.append({"title": title, "url": url, "snippet": snippet})
                if len(results) >= max_results:
                    break
    except Exception:
        pass

    # Fallback to DuckDuckGo Instant Answer API
    if not results:
        try:
            r = requests.get(
                "https://api.duckduckgo.com/",
                params={"q": q, "format": "json", "no_html": 1, "skip_disambig": 1},
                timeout=8,
            )
            if r.status_code == 200:
                d = r.json()
                if d.get("AbstractText") and d.get("AbstractURL"):
                    results.append({
                        "title": d.get("Heading") or q,
                        "url": d["AbstractURL"],
                        "snippet": d["AbstractText"],
                    })
                for topic in d.get("RelatedTopics", [])[:max_results]:
                    if isinstance(topic, dict) and topic.get("Text") and topic.get("FirstURL"):
                        results.append({
                            "title": topic["Text"].split(" - ")[0][:80],
                            "url": topic["FirstURL"],
                            "snippet": topic["Text"],
                        })
                    if len(results) >= max_results:
                        break
        except Exception:
            pass

    if not results:
        results.append({
            "title": f"Search Google for {q}",
            "url": f"https://www.google.com/search?q={quote_plus(q)}",
            "snippet": "Open live search results in your browser.",
        })
    return results

import time
from typing import AsyncIterator, Dict, List, Optional, Tuple
import edge_tts

SUPPORTED_LANGS = [
    "en", "te", "hi", "ta", "kn", "ml", "bn", "mr", "ur", "fr", "es", "de", "ja", "ko"
]

# Dynamic voice cache populated from edge_tts.list_voices()
_VOICE_CACHE: Dict[str, List[Dict[str, str]]] = {}
_CACHE_EXPIRES = 0.0
_CACHE_TTL = 3600  # 1 hour

# Minimal emergency fallback only if edge_tts.list_voices() cannot be reached
_EMERGENCY_FALLBACK: Dict[str, List[Dict[str, str]]] = {
    "en": [
        {"id": "en-IN-PrabhatNeural", "name": "Prabhat (en-IN)", "gender": "Male", "lang": "en-IN"},
        {"id": "en-IN-NeerjaNeural", "name": "Neerja (en-IN)", "gender": "Female", "lang": "en-IN"},
        {"id": "en-GB-RyanNeural", "name": "Ryan (en-GB)", "gender": "Male", "lang": "en-GB"},
        {"id": "en-GB-SoniaNeural", "name": "Sonia (en-GB)", "gender": "Female", "lang": "en-GB"},
    ],
    "te": [
        {"id": "te-IN-MohanNeural", "name": "Mohan (te-IN)", "gender": "Male", "lang": "te-IN"},
        {"id": "te-IN-ShrutiNeural", "name": "Shruti (te-IN)", "gender": "Female", "lang": "te-IN"},
    ],
    "hi": [
        {"id": "hi-IN-MadhurNeural", "name": "Madhur (hi-IN)", "gender": "Male", "lang": "hi-IN"},
        {"id": "hi-IN-SwaraNeural", "name": "Swara (hi-IN)", "gender": "Female", "lang": "hi-IN"},
    ],
}


def _short_display_name(short_name: str, locale: str) -> str:
    # e.g. "te-IN-MohanNeural" -> "Mohan (te-IN)"
    tail = short_name.split("-")[-1].replace("Neural", "").replace("Multilingual", " Multi")
    return f"{tail} ({locale})"


async def get_voices_catalog(force_refresh: bool = False) -> Dict[str, List[Dict[str, str]]]:
    """Dynamically retrieve available neural male & female voices from edge-tts."""
    global _VOICE_CACHE, _CACHE_EXPIRES
    if _VOICE_CACHE and not force_refresh and time.time() < _CACHE_EXPIRES:
        return _VOICE_CACHE

    try:
        raw_voices = await edge_tts.list_voices()
        catalog: Dict[str, List[Dict[str, str]]] = {}

        for v in raw_voices:
            locale = v.get("Locale", "")
            short_lang = locale.split("-")[0].lower()
            if not short_lang:
                continue
            gender = (v.get("Gender") or "").capitalize()
            short_name = v.get("ShortName", "")
            if not short_name or gender not in ("Male", "Female"):
                continue

            entry = {
                "id": short_name,
                "name": _short_display_name(short_name, locale),
                "gender": gender,
                "lang": locale,
            }
            catalog.setdefault(short_lang, []).append(entry)

        # Sort so preferred regional locales appear first, and Male/Female are easy to pick
        for lang_code, items in catalog.items():
            items.sort(key=lambda x: (
                0 if (lang_code == "en" and x["lang"] in ("en-IN", "en-GB", "en-US")) else 1,
                0 if x["lang"].endswith("-IN") else 1,
                x["gender"],
                x["name"],
            ))
            # Cap extremely large languages (e.g. en/es/fr) to top 6 diverse voices per gender
            males = [i for i in items if i["gender"] == "Male"][:6]
            females = [i for i in items if i["gender"] == "Female"][:6]
            catalog[lang_code] = males + females

        if catalog:
            _VOICE_CACHE = catalog
            _CACHE_EXPIRES = time.time() + _CACHE_TTL
            return catalog
    except Exception:
        pass

    return _VOICE_CACHE or _EMERGENCY_FALLBACK


async def resolve_voice(
    lang: str = "en",
    voice_id: str = "",
    gender: str = "Male",
) -> Tuple[str, bool]:
    """
    Resolve a voice ID honoring both language and preferred gender.
    Returns (voice_id, gender_matched).
    """
    catalog = await get_voices_catalog()
    short = (lang or "en").split("-")[0].lower()
    want_gender = (gender or "Male").strip().capitalize()
    if want_gender not in ("Male", "Female"):
        want_gender = "Male"

    # If user explicitly picked a voice ID matching this language, use it
    if voice_id:
        if voice_id.lower().startswith(short + "-"):
            # Verify gender metadata if available
            pool = catalog.get(short, [])
            found = next((v for v in pool if v["id"] == voice_id), None)
            matched = (found["gender"] == want_gender) if found else True
            return voice_id, matched

    pool = catalog.get(short) or catalog.get("en") or _EMERGENCY_FALLBACK["en"]
    gender_matches = [v for v in pool if v["gender"].lower() == want_gender.lower()]
    if gender_matches:
        return gender_matches[0]["id"], True

    # Honest fallback: requested gender unavailable for this language
    return pool[0]["id"], False


def _format_prosody(rate: float = 1.0, pitch: float = 1.0):
    rate_pct = max(-50, min(100, round((float(rate) - 1.0) * 100)))
    pitch_hz = max(-50, min(50, round((float(pitch) - 1.0) * 50)))
    return f"{rate_pct:+d}%", f"{pitch_hz:+d}Hz"


async def stream_speech(
    text: str,
    lang: str = "en",
    voice: str = "",
    gender: str = "Male",
    rate: float = 1.0,
    pitch: float = 1.0,
) -> AsyncIterator[bytes]:
    """Stream MP3 audio bytes immediately as edge-tts generates them."""
    chosen, _ = await resolve_voice(lang=lang, voice_id=voice, gender=gender)
    rate_str, pitch_str = _format_prosody(rate, pitch)
    communicate = edge_tts.Communicate(
        text=text.strip(),
        voice=chosen,
        rate=rate_str,
        pitch=pitch_str,
    )
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            yield chunk["data"]


async def synthesize_speech(
    text: str,
    lang: str = "en",
    voice: str = "",
    gender: str = "Male",
    rate: float = 1.0,
    pitch: float = 1.0,
) -> Tuple[bytes, str, bool]:
    chosen, matched = await resolve_voice(lang=lang, voice_id=voice, gender=gender)
    rate_str, pitch_str = _format_prosody(rate, pitch)
    communicate = edge_tts.Communicate(
        text=text.strip(),
        voice=chosen,
        rate=rate_str,
        pitch=pitch_str,
    )
    chunks: List[bytes] = []
    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            chunks.append(chunk["data"])
    return b"".join(chunks), chosen, matched

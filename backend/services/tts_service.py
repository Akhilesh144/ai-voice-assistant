from typing import AsyncIterator, Dict, List
import edge_tts

# Natural neural voices (Male & Female) per language
VOICE_CATALOG: Dict[str, List[Dict[str, str]]] = {
    "en": [
        {"id": "en-IN-PrabhatNeural", "name": "Prabhat (India)", "gender": "Male", "lang": "en-IN"},
        {"id": "en-IN-NeerjaNeural", "name": "Neerja (India)", "gender": "Female", "lang": "en-IN"},
        {"id": "en-GB-RyanNeural", "name": "Ryan (UK - Jarvis)", "gender": "Male", "lang": "en-GB"},
        {"id": "en-GB-SoniaNeural", "name": "Sonia (UK)", "gender": "Female", "lang": "en-GB"},
        {"id": "en-US-AndrewNeural", "name": "Andrew (US)", "gender": "Male", "lang": "en-US"},
        {"id": "en-US-AriaNeural", "name": "Aria (US)", "gender": "Female", "lang": "en-US"},
    ],
    "te": [
        {"id": "te-IN-MohanNeural", "name": "Mohan (తెలుగు)", "gender": "Male", "lang": "te-IN"},
        {"id": "te-IN-ShrutiNeural", "name": "Shruti (తెలుగు)", "gender": "Female", "lang": "te-IN"},
    ],
    "hi": [
        {"id": "hi-IN-MadhurNeural", "name": "Madhur (हिन्दी)", "gender": "Male", "lang": "hi-IN"},
        {"id": "hi-IN-SwaraNeural", "name": "Swara (हिन्दी)", "gender": "Female", "lang": "hi-IN"},
    ],
    "ta": [
        {"id": "ta-IN-ValluvarNeural", "name": "Valluvar (தமிழ்)", "gender": "Male", "lang": "ta-IN"},
        {"id": "ta-IN-PallaviNeural", "name": "Pallavi (தமிழ்)", "gender": "Female", "lang": "ta-IN"},
    ],
    "kn": [
        {"id": "kn-IN-GaganNeural", "name": "Gagan (ಕನ್ನಡ)", "gender": "Male", "lang": "kn-IN"},
        {"id": "kn-IN-SapnaNeural", "name": "Sapna (ಕನ್ನಡ)", "gender": "Female", "lang": "kn-IN"},
    ],
    "ml": [
        {"id": "ml-IN-MidhunNeural", "name": "Midhun (മലയാളം)", "gender": "Male", "lang": "ml-IN"},
        {"id": "ml-IN-SobhanaNeural", "name": "Sobhana (മലയാളം)", "gender": "Female", "lang": "ml-IN"},
    ],
    "bn": [
        {"id": "bn-IN-BashkarNeural", "name": "Bashkar (বাংলা)", "gender": "Male", "lang": "bn-IN"},
        {"id": "bn-IN-TanishaaNeural", "name": "Tanishaa (বাংলা)", "gender": "Female", "lang": "bn-IN"},
    ],
    "mr": [
        {"id": "mr-IN-ManoharNeural", "name": "Manohar (मराठी)", "gender": "Male", "lang": "mr-IN"},
        {"id": "mr-IN-AarohiNeural", "name": "Aarohi (मराठी)", "gender": "Female", "lang": "mr-IN"},
    ],
    "ur": [
        {"id": "ur-IN-SalmanNeural", "name": "Salman (اردو)", "gender": "Male", "lang": "ur-IN"},
        {"id": "ur-IN-GulNeural", "name": "Gul (اردو)", "gender": "Female", "lang": "ur-IN"},
    ],
    "fr": [
        {"id": "fr-FR-HenriNeural", "name": "Henri (Français)", "gender": "Male", "lang": "fr-FR"},
        {"id": "fr-FR-DeniseNeural", "name": "Denise (Français)", "gender": "Female", "lang": "fr-FR"},
    ],
    "es": [
        {"id": "es-ES-AlvaroNeural", "name": "Alvaro (Español)", "gender": "Male", "lang": "es-ES"},
        {"id": "es-ES-ElviraNeural", "name": "Elvira (Español)", "gender": "Female", "lang": "es-ES"},
    ],
    "ja": [
        {"id": "ja-JP-KeitaNeural", "name": "Keita (日本語)", "gender": "Male", "lang": "ja-JP"},
        {"id": "ja-JP-NanamiNeural", "name": "Nanami (日本語)", "gender": "Female", "lang": "ja-JP"},
    ],
    "ko": [
        {"id": "ko-KR-InJoonNeural", "name": "InJoon (한국어)", "gender": "Male", "lang": "ko-KR"},
        {"id": "ko-KR-SunHiNeural", "name": "SunHi (한국어)", "gender": "Female", "lang": "ko-KR"},
    ],
    "de": [
        {"id": "de-DE-ConradNeural", "name": "Conrad (Deutsch)", "gender": "Male", "lang": "de-DE"},
        {"id": "de-DE-KatjaNeural", "name": "Katja (Deutsch)", "gender": "Female", "lang": "de-DE"},
    ],
}


def get_voices_catalog() -> Dict[str, List[Dict[str, str]]]:
    return VOICE_CATALOG


def resolve_voice(lang: str = "en", voice_id: str = "", gender: str = "") -> str:
    if voice_id:
        return voice_id
    short = (lang or "en").split("-")[0].lower()
    pool = VOICE_CATALOG.get(short, VOICE_CATALOG["en"])
    if gender:
        for v in pool:
            if v["gender"].lower() == gender.lower():
                return v["id"]
    return pool[0]["id"]


def _format_prosody(rate: float = 1.0, pitch: float = 1.0):
    rate_pct = max(-50, min(100, round((float(rate) - 1.0) * 100)))
    pitch_hz = max(-50, min(50, round((float(pitch) - 1.0) * 50)))
    return f"{rate_pct:+d}%", f"{pitch_hz:+d}Hz"


async def stream_speech(
    text: str,
    lang: str = "en",
    voice: str = "",
    gender: str = "",
    rate: float = 1.0,
    pitch: float = 1.0,
) -> AsyncIterator[bytes]:
    """Stream MP3 audio bytes immediately as edge-tts generates them (low latency)."""
    chosen = resolve_voice(lang=lang, voice_id=voice, gender=gender)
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
    gender: str = "",
    rate: float = 1.0,
    pitch: float = 1.0,
) -> bytes:
    chunks: List[bytes] = []
    async for data in stream_speech(text, lang=lang, voice=voice, gender=gender, rate=rate, pitch=pitch):
        chunks.append(data)
    return b"".join(chunks)

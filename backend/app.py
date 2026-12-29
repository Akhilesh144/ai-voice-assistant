import json
import threading
from datetime import datetime
from pathlib import Path
from typing import List, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from config import GEMINI_API_KEY, GEMINI_MODEL, WEATHER_API_KEY, GOOGLE_CSE_API_KEY, GOOGLE_CSE_CX, DEFAULT_CITY
from services.gemini_service import GeminiError, stream_gemini
from services.image_search_service import search_images
from services import notes_service
from services.search_service import search_web
from services.system_service import get_system_status
from services.tts_service import get_voices_catalog, resolve_voice, stream_speech, synthesize_speech
from services.weather_service import get_weather
from utils. command_processor import extract_visual_topic, needs_web_search, process_command, try_local_command

app = FastAPI(title="JARVIS — AI Voice Assistant", version="4.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

FRONTEND = Path(__file__).resolve().parent.parent / "frontend"
if FRONTEND.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND)), name="static")


@app.middleware("http")
async def disable_static_cache(request, call_next):
    response = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return response


notes_service.init_db()


class HistoryItem(BaseModel):
    role: str
    content: str


class Msg(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    history: Optional[List[HistoryItem]] = None
    city: Optional[str] = None
    language: Optional[str] = "auto"
    page_context: Optional[str] = None


class ImageReq(BaseModel):
    prompt: str = Field(min_length=1, max_length=1000)


class NoteCreate(BaseModel):
    content: str = Field(min_length=1, max_length=500)


class NoteUpdate(BaseModel):
    completed: Optional[bool] = None


class SpeakReq(BaseModel):
    message: str = Field(min_length=1, max_length=4000)


class TtsReq(BaseModel):
    text: str = Field(min_length=1, max_length=2500)
    lang: str = "en"
    voice: str = ""
    gender: str = ""
    rate: float = Field(default=1.0, ge=0.5, le=2.0)
    pitch: float = Field(default=1.0, ge=0.5, le=1.5)


@app.get("/api/health")
def health():
    return {
        "success": True,
        "assistant": "JARVIS",
        "status": "online",
        "gemini_configured": bool(GEMINI_API_KEY),
        "weather_configured": bool(WEATHER_API_KEY),
        "google_images_configured": bool(GOOGLE_CSE_API_KEY and GOOGLE_CSE_CX),
        "default_city": DEFAULT_CITY,
    }


def _sse(event: dict) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"


@app.get("/api/warmup")
async def api_warmup():
    """Pre-warm voice catalog and avoid cold-start delays before first user turn."""
    catalog = await get_voices_catalog()
    return {"success": True, "voices_loaded": len(catalog), "status": "warm"}


@app.post("/api/chat/stream")
def chat_stream(body: Msg):
    """Stream instant local commands or live Gemini SSE tokens for minimal latency."""
    def event_gen():
        try:
            if not body.page_context:
                local = try_local_command(
                    body.message,
                    default_city=body.city or "",
                    language=body.language or "auto",
                )
                if local is not None:
                    yield _sse({"type": "complete", "success": True, **local})
                    return

            links = None
            if not body.page_context and needs_web_search(body.message):
                links = search_web(body.message, max_results=5)
                yield _sse({"type": "links", "links": links})

            if not body.page_context:
                img_q = extract_visual_topic(body.message)
                if img_q:
                    yield _sse({"type": "image_query", "query": img_q})

            hist = [item.model_dump() for item in body.history] if body.history else None
            full = []
            for delta in stream_gemini(
                body.message.strip(),
                history=hist,
                language=body.language or "auto",
                page_context=body.page_context,
                search_context=links,
            ):
                full.append(delta)
                yield _sse({"type": "delta", "text": delta})

            yield _sse({"type": "done", "text": "".join(full), "action": "ai"})
        except GeminiError as e:
            yield _sse({"type": "error", "error": str(e)})
        except Exception:
            yield _sse({"type": "error", "error": "Something went wrong. Please try again."})

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


def _handle(body: Msg):
    try:
        hist = [item.model_dump() for item in body.history] if body.history else None
        result = process_command(
            body.message,
            history=hist,
            default_city=body.city or "",
            language=body.language or "auto",
            page_context=body.page_context,
        )
        return {"success": True, **result}
    except GeminiError as e:
        return JSONResponse({"success": False, "error": str(e)}, status_code=502)
    except Exception:
        return JSONResponse({"success": False, "error": "Something went wrong."}, status_code=500)


@app.post("/api/chat")
def chat(body: Msg):
    return _handle(body)


@app.post("/api/command")
def command(body: Msg):
    return _handle(body)


@app.get("/api/system")
def api_system():
    return {"success": True, **get_system_status()}


@app.get("/api/images")
def api_images(q: str, limit: int = 8):
    return search_images(q, max_results=max(1, min(10, limit)))


@app.get("/api/search")
def api_search(q: str):
    return {"success": True, "results": search_web(q, max_results=6)}


@app.get("/api/tts/voices")
async def api_tts_voices():
    catalog = await get_voices_catalog()
    return {"success": True, "voices": catalog}


@app.get("/api/tts/stream")
async def api_tts_stream(
    text: str,
    lang: str = "en",
    voice: str = "",
    gender: str = "Male",
    rate: float = 1.0,
    pitch: float = 1.0,
):
    """True low-latency streaming MP3 audio endpoint with accurate gender headers."""
    clean = (text or "").strip()[:2000]
    if not clean:
        return JSONResponse({"success": False, "error": "Empty text"}, status_code=400)
    chosen, gender_matched = await resolve_voice(lang=lang, voice_id=voice, gender=gender)
    return StreamingResponse(
        stream_speech(clean, lang=lang, voice=chosen, gender=gender, rate=rate, pitch=pitch),
        media_type="audio/mpeg",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
            "X-Voice-Used": chosen,
            "X-Voice-Gender-Matched": "true" if gender_matched else "false",
        },
    )


@app.post("/api/voice")
def voice():
    try:
        import speech_recognition as sr

        r = sr.Recognizer()
        with sr.Microphone() as src:
            r.adjust_for_ambient_noise(src, 0.5)
            audio = r.listen(src, timeout=6, phrase_time_limit=10)
        text = r.recognize_google(audio)
    except Exception:
        return JSONResponse({"success": False, "error": "Could not understand audio."}, status_code=422)
    try:
        res = process_command(text)
    except GeminiError as e:
        res = {"response": str(e), "action": "error"}
    return {"success": True, "text": text, **res}


@app.post("/api/tts/synthesize")
async def api_tts_synthesize(body: TtsReq):
    try:
        audio_bytes, chosen, gender_matched = await synthesize_speech(
            text=body.text,
            lang=body.lang,
            voice=body.voice,
            gender=body.gender or "Male",
            rate=body.rate,
            pitch=body.pitch,
        )
        if not audio_bytes:
            return JSONResponse({"success": False, "error": "Empty TTS output"}, status_code=502)
        return Response(
            content=audio_bytes,
            media_type="audio/mpeg",
            headers={
                "Cache-Control": "no-store",
                "X-Voice-Used": chosen,
                "X-Voice-Gender-Matched": "true" if gender_matched else "false",
            },
        )
    except Exception as e:
        return JSONResponse({"success": False, "error": str(e)}, status_code=502)


@app.post("/api/speak")
def speak(body: SpeakReq):
    def run():
        try:
            import pyttsx3

            e = pyttsx3.init()
            e.say(body.message)
            e.runAndWait()
        except Exception:
            pass

    threading.Thread(target=run, daemon=True).start()
    return {"success": True}


@app.get("/api/time")
def get_time():
    return {"success": True, "response": datetime.now().strftime("%I:%M %p")}


@app.get("/api/date")
def get_date():
    return {"success": True, "response": datetime.now().strftime("%A, %d %B %Y")}


@app.get("/api/weather")
def weather(city: str = ""):
    res = get_weather(city)
    return {"success": True, "response": res["text"], "weather": res["data"]}


@app.get("/api/notes")
def api_list_notes():
    return {"success": True, "notes": notes_service.list_notes()}


@app.post("/api/notes")
def api_create_note(body: NoteCreate):
    return {"success": True, "note": notes_service.add_note(body.content)}


@app.patch("/api/notes/{note_id}")
def api_update_note(note_id: int, body: NoteUpdate):
    note = notes_service.toggle_note(note_id, completed=body.completed)
    if not note:
        raise HTTPException(status_code=404, detail="Note not found")
    return {"success": True, "note": note}


@app.delete("/api/notes/{note_id}")
def api_delete_note(note_id: int):
    if not notes_service.delete_note(note_id):
        raise HTTPException(status_code=404, detail="Note not found")
    return {"success": True}


@app.delete("/api/notes")
def api_clear_notes():
    return {"success": True, "cleared": notes_service.clear_notes()}


@app.post("/api/stt")
async def api_stt(request: Request, lang: str = "en-IN"):
    """Server-side STT fallback for mobile/Firefox browsers (accepts raw WAV bytes)."""
    import io
    try:
        raw = await request.body()
        if not raw:
            return JSONResponse({"success": False, "error": "Empty audio recording."}, status_code=400)
        import speech_recognition as sr
        r = sr.Recognizer()
        with sr.AudioFile(io.BytesIO(raw)) as src:
            audio_data = r.record(src)
        text = r.recognize_google(audio_data, language=lang or "en-IN")
        return {"success": True, "text": text}
    except Exception:
        return JSONResponse(
            {"success": False, "error": "Could not transcribe audio. Please speak clearly and try again."},
            status_code=422,
        )


@app.get("/manifest.json")
def pwa_manifest():
    return FileResponse(FRONTEND / "manifest.json", media_type="application/manifest+json")


@app.get("/sw.js")
def pwa_sw():
    return FileResponse(
        FRONTEND / "sw.js",
        media_type="application/javascript",
        headers={"Service-Worker-Allowed": "/", "Cache-Control": "no-cache"},
    )


@app.get("/")
def index():
    return FileResponse(FRONTEND / "index.html")

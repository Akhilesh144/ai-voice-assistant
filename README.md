# JARVIS — AI Voice Assistant

A real-time, single-session **JARVIS** AI voice assistant powered by **FastAPI**, **Google Gemini**, **SQLite**, a neutral hardware-inspired UI, **English + Telugu** speech support, and a **Manifest V3 Chrome/Edge Browser Extension**.

## Key Features
- **Single Continuous Session** — No multi-chat clutter; maintains one continuous conversation context until the app/tab is closed.
- **Wake Word Standby (`"Hey Jarvis"`)** — Toggle Wake Word on to stay in passive standby. Ignores unrelated speech until you say **"Hey Jarvis"** (or `"హే జార్విస్"`).
- **Instant Stop Command (`"Stop"`)** — Say **"Stop"** (or `"ఆపు"` / `"స్టాప్"`) or press the **Stop** button / `Esc` to immediately stop speaking, cancel listening, abort in-flight Gemini requests, and return to standby.
- **Continuous Listening** — Clicking **Listen** keeps listening across short pauses and auto-submits once you finish speaking (configurable pause delay in Settings).
- **Echo Prevention** — Automatically pauses speech recognition while JARVIS is speaking, with a cooldown before resuming standby.
- **English + Telugu + Mixed (Tenglish)** — Quick `EN | తె | Auto` header switcher, Telugu speech recognition (`te-IN`), Gemini replies in Telugu script when spoken in Telugu, and automatic Telugu/English voice selection.
- **Neutral Professional UI** — Clean dark/light charcoal-and-slate interface (no purple or pink gradients) with clear states (**Standby**, **Listening**, **Thinking**, **Speaking**) and a real-time **Canvas Web Audio waveform**.
- **Website Access & Browser Control Extension (`extension/`)** — Real Manifest V3 extension allowing JARVIS to open websites, list open tabs, switch tabs, close tabs, reload, go back/forward, scroll, and read/summarize accessible webpage content.
- **Built-in Tools** — SQLite Notes, live Countdown Timers, safe AST Math Calculator, OpenWeatherMap Weather cards, Wikipedia summaries, jokes, coin flip, dice roll, password generator.

## Setup

### 1. Backend
```bash
cd backend
source .venv/bin/activate
cp .env.example .env   # add GEMINI_API_KEY and optional WEATHER_API_KEY
uvicorn app:app --reload
```
Open **http://localhost:8000** in Chrome or Edge.

### 2. Browser Extension (Optional, for Tab & Page Control)
1. Go to `chrome://extensions` (or `edge://extensions`).
2. Turn **Developer mode** ON.
3. Click **Load unpacked** and choose the `extension/` folder.
4. Refresh **http://localhost:8000** — the header pill will turn green (**Extension Ready**).

### Cloud Deployment
`PyAudio` is intentionally not installed by `backend/requirements.txt`: it needs native PortAudio libraries and a cloud server does not have access to your computer's microphone. The `/api/voice` endpoint therefore requires a local environment with PyAudio installed to work; browser-based microphone use should use the frontend's browser speech features instead.

## Security
- API keys are stored only in `backend/.env` (gitignored).
- Never commit `.env` or `backend/data/`.
# ai-voice-assistant

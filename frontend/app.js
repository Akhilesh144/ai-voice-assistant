(() => {
    const $ = id => document.getElementById(id);

    const SETTINGS_KEY = 'jarvis_settings_v10';
    const defaultSettings = {
        city: 'Hyderabad',
        lang: 'auto',
        voiceGender: 'Male',
        voice: '',
        silenceMs: 1500,
        rate: 1.05,
        pitch: 1.0,
        volume: 1.0,
        autoTts: true,
        sfx: true,
        use3D: true,
        autoImages: true,
    };

    let settings = { ...defaultSettings, ...safeParse(localStorage.getItem(SETTINGS_KEY), {}) };
    let voiceCatalog = {};
    let conversation = [];
    let state = 'idle'; // 'idle' | 'wake' | 'listening' | 'thinking' | 'speaking'
    let wakeArmed = false;

    // ==== Bulletproof Single-Instance Voice Engine State ====
    let recognition = null;
    let recGen = 0;           // increments on every start/stop; ignores stale callbacks!
    let recRestartTimer = null;
    let silenceTimer = null;
    let finalBuffer = '';
    let backoffMs = 240;
    let lastTranscriptShown = '';

    // Single managed microphone stream & analyser (zero leaks!)
    let micStream = null;
    let micCtx = null;
    let micAnalyser = null;
    let micFreqBuf = null;

    // Neural Streaming TTS playback pipeline (single shared AudioElement + Web Audio Analyser)
    let ttsQueue = [];
    let ttsActive = false;
    let ttsGen = 0;
    let currentSpokenText = '';
    let playbackCtx = null;
    let playbackAnalyser = null;
    let playbackGain = null;
    let playbackFreqBuf = null;
    let ttsAudio = null;
    let ttsMediaSrc = null;

    // Active AI stream abort
    let activeAbort = null;
    let activeTimers = [];

    // Browser extension bridge
    let extensionConnected = false;
    let extensionVersion = '';
    let extReqCounter = 0;
    const extPending = new Map();

    // 3D Core & Lightbox & Multimodal registries
    let jarvis3D = null;
    let chartInstances = [];
    const searchImageCache = new Map();
    let lbImages = [];
    let lbIndex = 0;
    let renderId = 0;

    // Platform & Capability Detection
    const UA = navigator.userAgent || '';
    const IS_ANDROID = /android/i.test(UA);
    const IS_IOS = /iphone|ipad|ipod/i.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const IS_MOBILE = IS_ANDROID || IS_IOS || /mobile/i.test(UA);
    const HAS_NATIVE_SR = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
    let audioUnlocked = false;
    let deferredInstallPrompt = null;
    let fallbackRecActive = false;
    let fallbackProcessor = null;
    let fallbackSamples = [];
    let fallbackTimer = null;

    // Mobile App Deep Links / Android Intents (used on mobile instead of desktop Chrome extension)
    const MOBILE_APPS = {
        gmail: { androidPkg: 'com.google.android.gm', iosScheme: 'googlegmail://', web: 'https://mail.google.com' },
        youtube: { androidPkg: 'com.google.android.youtube', iosScheme: 'youtube://', web: 'https://www.youtube.com' },
        'google maps': { androidPkg: 'com.google.android.apps.maps', iosScheme: 'comgooglemaps://', web: 'https://maps.google.com' },
        maps: { androidPkg: 'com.google.android.apps.maps', iosScheme: 'comgooglemaps://', web: 'https://maps.google.com' },
        'google drive': { androidPkg: 'com.google.android.apps.docs', iosScheme: 'googledrive://', web: 'https://drive.google.com' },
        drive: { androidPkg: 'com.google.android.apps.docs', iosScheme: 'googledrive://', web: 'https://drive.google.com' },
        whatsapp: { androidPkg: 'com.whatsapp', iosScheme: 'whatsapp://', web: 'https://web.whatsapp.com' },
        'whatsapp web': { androidPkg: 'com.whatsapp', iosScheme: 'whatsapp://', web: 'https://web.whatsapp.com' },
        instagram: { androidPkg: 'com.instagram.android', iosScheme: 'instagram://', web: 'https://www.instagram.com' },
        gemini: { androidPkg: 'com.google.android.apps.bard', iosScheme: 'https://gemini.google.com', web: 'https://gemini.google.com' },
        'google gemini': { androidPkg: 'com.google.android.apps.bard', iosScheme: 'https://gemini.google.com', web: 'https://gemini.google.com' },
        github: { androidPkg: 'com.github.android', iosScheme: 'https://github.com', web: 'https://github.com' },
        linkedin: { androidPkg: 'com.linkedin.android', iosScheme: 'linkedin://', web: 'https://www.linkedin.com' },
    };

    function unlockAudio() {
        if (audioUnlocked) return;
        audioUnlocked = true;
        try {
            ensurePlaybackGraph();
            if (playbackCtx && playbackCtx.state === 'suspended') playbackCtx.resume().catch(() => {});
            const silent = playbackCtx.createBuffer(1, 1, 22050);
            const src = playbackCtx.createBufferSource();
            src.buffer = silent;
            src.connect(playbackCtx.destination);
            src.start(0);
        } catch {}
    }

    function encodeWav(chunks, sampleRate) {
        let total = 0;
        for (const c of chunks) total += c.length;
        const buffer = new ArrayBuffer(44 + total * 2);
        const view = new DataView(buffer);
        const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
        writeStr(0, 'RIFF'); view.setUint32(4, 36 + total * 2, true); writeStr(8, 'WAVE');
        writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
        view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
        writeStr(36, 'data'); view.setUint32(40, total * 2, true);
        let offset = 44;
        for (const chunk of chunks) {
            for (let i = 0; i < chunk.length; i++, offset += 2) {
                const s = Math.max(-1, Math.min(1, chunk[i]));
                view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
            }
        }
        return new Blob([buffer], { type: 'audio/wav' });
    }

    async function stopServerSttCapture(send = true) {
        clearTimeout(fallbackTimer); fallbackTimer = null;
        if (!fallbackRecActive) return;
        fallbackRecActive = false;
        if (fallbackProcessor) { try { fallbackProcessor.disconnect(); } catch {} fallbackProcessor = null; }
        const samples = fallbackSamples;
        fallbackSamples = [];
        if (!send || !samples.length || !micCtx) { returnToStandby(); return; }
        setState('thinking', 'TRANSCRIBING…');
        try {
            const wav = encodeWav(samples, micCtx.sampleRate);
            const d = await (await fetch(`/api/stt?lang=${encodeURIComponent(getRecLang())}`, {
                method: 'POST',
                headers: { 'Content-Type': 'audio/wav' },
                body: wav,
            })).json();
            if (d.success && d.text) sendMessage(d.text);
            else { toast(d.error || 'Could not transcribe audio.', 'err'); returnToStandby(); }
        } catch {
            toast('Transcription failed. Check connection.', 'err');
            returnToStandby();
        }
    }

    async function startServerSttCapture() {
        const ok = await ensureMicStream();
        if (!ok || !micCtx || !micStream) {
            toast('Microphone access denied (HTTPS required on mobile).', 'err');
            setState('idle'); return;
        }
        fallbackSamples = [];
        fallbackRecActive = true;
        setState('listening', 'RECORDING… TAP MIC OR WAIT');
        playSfx('activate');
        const src = micCtx.createMediaStreamSource(micStream);
        fallbackProcessor = micCtx.createScriptProcessor(4096, 1, 1);
        fallbackProcessor.onaudioprocess = e => {
            if (fallbackRecActive) fallbackSamples.push(new Float32Array(e.inputBuffer.getChannelData(0)));
        };
        src.connect(fallbackProcessor);
        fallbackProcessor.connect(micCtx.destination);
        fallbackTimer = setTimeout(() => stopServerSttCapture(true), 8000);
    }

    function buildMobileLaunchInfo(act) {
        const webUrl = act.url || '';
        const key = (act.query || act.label || '').toLowerCase().trim();
        const app = MOBILE_APPS[key];
        if (IS_ANDROID && app?.androidPkg && webUrl) {
            const stripped = webUrl.replace(/^https?:\/\//, '');
            const intentUrl = `intent://${stripped}#Intent;scheme=https;package=${app.androidPkg};S.browser_fallback_url=${encodeURIComponent(webUrl)};end`;
            return { appUrl: intentUrl, webUrl, label: act.label || key || 'App' };
        }
        if (IS_IOS && app?.iosScheme) {
            return { appUrl: app.iosScheme, webUrl: app.web || webUrl, label: act.label || key || 'App' };
        }
        return { appUrl: webUrl, webUrl, label: act.label || 'Website' };
    }

    // Multilingual Wake & Stop Regexes
    const WAKE_RE = /\b(?:hey|hi|ok|okay|he|a|yo)\s*(?:jarvis|jarves|javis|jervis|jarvish|jarvas)\b|\bjarvis\b|హే\s*జార్విస్|ఓయ్\s*జార్విస్|జార్విస్|हे\s*जार्विस|जार्विस|ஹே\s*ஜார்விஸ்|ಹೇ\s*ಜಾರ್ವಿಸ್/i;
    const STOP_RE = /\b(?:stop|stop jarvis|cancel|quiet)\b|ఆపు|స్టాప్|ఆపండి|रुको|रुक जाओ|நிறுத்து|ನಿಲ್ಲಿಸಿ|നിർത്തൂ|থামো|थांब|روکو|arrête|detente|stopp|止めて|멈춰/i;

    const SCRIPT_LANGS = [
        [/[\u0C00-\u0C7F]/, 'te'], [/[\u0B80-\u0BFF]/, 'ta'], [/[\u0C80-\u0CFF]/, 'kn'],
        [/[\u0D00-\u0D7F]/, 'ml'], [/[\u0980-\u09FF]/, 'bn'], [/[\u0900-\u097F]/, 'hi'],
        [/[\u0600-\u06FF]/, 'ur'], [/[\u3040-\u30FF\u4E00-\u9FAF]/, 'ja'], [/[\uAC00-\uD7AF]/, 'ko'],
    ];

    function safeParse(s, fb) { try { return s ? JSON.parse(s) : fb; } catch { return fb; } }
    function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }
    function esc(s = '') { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
    function toast(msg, type = 'ok') {
        const el = document.createElement('div');
        el.className = `toast ${type}`; el.textContent = msg;
        $('toasts').appendChild(el);
        setTimeout(() => el.remove(), 2500);
    }

    // ==== Subtle Sound Effects ====
    function playSfx(kind = 'activate') {
        if (!settings.sfx) return;
        try {
            const ctx = playbackCtx || new (window.AudioContext || window.webkitAudioContext)();
            if (ctx.state === 'suspended') ctx.resume().catch(() => {});
            const now = ctx.currentTime;
            const tone = (f1, f2, dur, delay = 0, vol = 0.05) => {
                const o = ctx.createOscillator(), g = ctx.createGain();
                o.type = 'sine';
                o.frequency.setValueAtTime(f1, now + delay);
                o.frequency.exponentialRampToValueAtTime(f2, now + delay + dur);
                g.gain.setValueAtTime(vol, now + delay);
                g.gain.exponentialRampToValueAtTime(0.0008, now + delay + dur);
                o.connect(g); g.connect(ctx.destination);
                o.start(now + delay); o.stop(now + delay + dur);
            };
            if (kind === 'activate') tone(520, 880, 0.1);
            else if (kind === 'deactivate') tone(660, 340, 0.1);
            else if (kind === 'notify') { tone(660, 660, 0.08, 0); tone(880, 880, 0.1, 0.09); }
            else if (kind === 'done') { tone(587, 587, 0.08, 0); tone(880, 1046, 0.12, 0.09); }
        } catch {}
    }

    // ==== UI State Sync (HUD + Persistent Chat Listening Bar) ====
    function setLiveText(msg) {
        $('liveTranscript').textContent = msg;
        if ($('chatLiveTranscript')) $('chatLiveTranscript').textContent = msg;
        if ($('vpSub')) $('vpSub').textContent = (msg || '').slice(0, 32);
    }

    function setState(next, subtitle) {
        state = next;
        $('app').dataset.state = next;
        if (jarvis3D) jarvis3D.setState(next);

        const labels = {
            idle: 'STANDBY',
            wake: 'STANDBY',
            listening: 'LISTENING',
            thinking: 'THINKING',
            speaking: 'SPEAKING',
        };
        const label = labels[next] || 'STANDBY';
        $('stateLabel').textContent = label;
        $('vpTitle').textContent = next === 'idle' ? 'Voice Engine' : label;
        if ($('chatStateLabel')) $('chatStateLabel').textContent = label;
        const busy = next === 'listening' || next === 'thinking' || next === 'speaking';
        if ($('chatStopBtn')) $('chatStopBtn').classList.toggle('hidden', !busy);

        if (subtitle !== undefined) {
            setLiveText(subtitle);
        } else if (next === 'idle') {
            setLiveText('TAP TO WAKE · OR SAY "HEY JARVIS"');
        } else if (next === 'wake') {
            setLiveText('LISTENING FOR "HEY JARVIS"…');
        } else if (next === 'listening') {
            setLiveText('SPEAK NOW…');
        } else if (next === 'thinking') {
            setLiveText('PROCESSING…');
        } else if (next === 'speaking') {
            setLiveText('SPEAKING… (SAY "STOP" TO INTERRUPT)');
        }
    }

    function switchPanel(name) {
        document.querySelectorAll('.tb-tab').forEach(b => b.classList.toggle('active', b.dataset.panel === name));
        $('hudView').classList.toggle('hidden', name !== 'hud');
        $('chatView').classList.toggle('hidden', name !== 'chat');
        $('notesView').classList.toggle('hidden', name !== 'notes');
        if (name === 'notes') loadNotes();
    }

    // ==== Live Clock & Real System Metrics & Weather ====
    function updateClock() {
        const now = new Date();
        const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        const sec = String(now.getSeconds()).padStart(2, '0');
        $('clockHM').textContent = hm;
        $('clockSec').textContent = sec;
        const fullDate = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase();
        $('clockDate').textContent = fullDate;
        const shortDate = now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).toUpperCase();
        $('topClock').textContent = `${shortDate}  ${hm}:${sec}`;
    }

    function buildSegBar(id, pct) {
        const el = $(id);
        if (!el) return;
        const total = 22;
        if (!el.children.length) {
            for (let i = 0; i < total; i++) el.appendChild(document.createElement('i'));
        }
        const lit = Math.round((Math.max(0, Math.min(100, pct)) / 100) * total);
        for (let i = 0; i < total; i++) el.children[i].classList.toggle('on', i < lit);
    }

    async function pollSystem() {
        try {
            const d = await (await fetch('/api/system')).json();
            if (!d.success) return;
            $('sysCpuVal').textContent = `${d.cpu}%`;
            $('sysMemVal').textContent = `${d.memory}%`;
            $('sysTempBarVal').textContent = d.temp ? `${d.temp}°C` : '--';
            $('sysUptime').textContent = d.uptime;
            $('sysProcs').textContent = d.processes;
            $('sysTemp').textContent = d.temp ? `${d.temp} °C` : '--';
            buildSegBar('sysCpuBar', d.cpu);
            buildSegBar('sysMemBar', d.memory);
            buildSegBar('sysTempBar', d.temp ? Math.min(100, d.temp) : 0);
        } catch {}
    }

    async function refreshWeather() {
        try {
            const city = settings.city || 'Hyderabad';
            $('envCity').textContent = city;
            $('hudLoc').textContent = city.toUpperCase();
            const d = await (await fetch(`/api/weather?city=${encodeURIComponent(city)}`)).json();
            if (d.weather) {
                $('envCity').textContent = d.weather.city;
                $('envDesc').textContent = d.weather.description;
                $('envTemp').textContent = `${d.weather.temp}°`;
                $('envHum').textContent = `${d.weather.humidity}%`;
                $('envWind').textContent = `${d.weather.wind} m/s`;
                $('envBar').style.width = `${Math.min(100, d.weather.humidity)}%`;
            }
        } catch {}
    }

    // ==== Single Managed Mic Stream & Pre-Allocated Audio Buffers ====
    async function ensureMicStream() {
        if (micStream && micStream.active) return true;
        try {
            micStream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            });
            micCtx = new (window.AudioContext || window.webkitAudioContext)();
            micAnalyser = micCtx.createAnalyser();
            micAnalyser.fftSize = 128;
            micFreqBuf = new Uint8Array(micAnalyser.frequencyBinCount);
            micCtx.createMediaStreamSource(micStream).connect(micAnalyser);
            return true;
        } catch {
            return false;
        }
    }

    function getActiveFreqData() {
        if (state === 'speaking' && playbackAnalyser && playbackFreqBuf) {
            playbackAnalyser.getByteFrequencyData(playbackFreqBuf);
            return playbackFreqBuf;
        }
        if (state === 'listening' && micAnalyser && micFreqBuf) {
            micAnalyser.getByteFrequencyData(micFreqBuf);
            return micFreqBuf;
        }
        return null;
    }

    // Real-time audio-reactive waveform loop (HUD disc + Chat bar — REAL mic/TTS frequencies only!)
    function miniDiscLoop() {
        const freq = getActiveFreqData();
        const c = $('miniWave');
        if (c) {
            const ctx = c.getContext('2d');
            const w = c.width, h = c.height, cx = w / 2, cy = h / 2;
            ctx.clearRect(0, 0, w, h);
            ctx.strokeStyle = state === 'wake' ? '#10b981' : (state === 'thinking' ? '#f59e0b' : (state === 'speaking' ? '#10b981' : '#22d3ee'));
            ctx.lineWidth = 2;
            ctx.beginPath();
            const steps = 32;
            for (let i = 0; i <= steps; i++) {
                const a = (i / steps) * Math.PI * 2;
                const val = freq ? freq[i % freq.length] / 255 : 0;
                const r = 18 + val * 20;
                const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.closePath(); ctx.stroke();
        }

        // Synchronized real-time waveform inside Chat Live Bar
        const cw = $('chatWave');
        if (cw) {
            const ctx = cw.getContext('2d');
            const w = cw.width, h = cw.height, mid = h / 2, bars = 30, gap = w / bars;
            ctx.clearRect(0, 0, w, h);
            ctx.fillStyle = state === 'listening' ? '#22d3ee'
                : (state === 'speaking' ? '#10b981'
                    : (state === 'thinking' ? '#f59e0b'
                        : (state === 'wake' ? 'rgba(16,185,129,0.5)' : 'rgba(148,163,184,0.3)')));
            for (let i = 0; i < bars; i++) {
                let amp = 2;
                if (freq) {
                    const idx = Math.floor((i / bars) * freq.length);
                    amp = Math.max(2, (freq[idx] / 255) * (h * 0.9));
                }
                const bw = Math.max(2.5, gap * 0.45);
                ctx.beginPath();
                ctx.roundRect(i * gap + (gap - bw) / 2, mid - amp / 2, bw, amp, 2);
                ctx.fill();
            }
        }
        requestAnimationFrame(miniDiscLoop);
    }

    // ==== Language Detection & Echo Filter ====
    function detectShortLang(text) {
        for (const [re, code] of SCRIPT_LANGS) if (re.test(text)) return code;
        return settings.lang !== 'auto' ? settings.lang.split('-')[0] : 'en';
    }
    function getRecLang() {
        return settings.lang === 'auto' ? 'en-IN' : settings.lang;
    }
    function isLikelyEcho(transcript) {
        if (!currentSpokenText || (state !== 'speaking' && !ttsActive)) return false;
        const words = transcript.toLowerCase().split(/\s+/).filter(w => w.length > 2);
        if (!words.length) return false;
        const spoken = currentSpokenText.toLowerCase();
        return words.filter(w => spoken.includes(w)).length / words.length >= 0.55;
    }

    // ==== Bulletproof Continuous Speech Recognition Controller ====
    function killRecognition() {
        recGen++; // invalidates every callback from any previous instance!
        clearTimeout(recRestartTimer); recRestartTimer = null;
        clearTimeout(silenceTimer); silenceTimer = null;
        if (recognition) {
            const old = recognition;
            recognition = null;
            old.onstart = null; old.onresult = null; old.onerror = null; old.onend = null;
            try { old.abort(); } catch {}
        }
    }

    function scheduleRestart(fn, delayMs = 240) {
        clearTimeout(recRestartTimer);
        recRestartTimer = setTimeout(fn, delayMs);
    }

    function startWakeMode() {
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) { toast('Speech recognition requires Chrome or Edge.', 'err'); return; }
        if (!wakeArmed) return;

        killRecognition();
        const myGen = recGen;
        finalBuffer = '';
        ensureMicStream();

        let rolling = '';
        let rollTimer = null;

        const r = new SR();
        recognition = r;
        r.lang = getRecLang();
        r.continuous = true;
        r.interimResults = true;

        r.onstart = () => {
            if (myGen !== recGen) return;
            backoffMs = 240;
            if (state === 'wake') $('liveTranscript').textContent = 'LISTENING FOR "HEY JARVIS"…';
        };

        r.onresult = e => {
            if (myGen !== recGen) return;
            for (let i = e.resultIndex; i < e.results.length; i++) {
                const raw = e.results[i][0].transcript.trim();
                if (!raw) continue;

                // Instant Stop barge-in even during Speaking/Thinking!
                if (STOP_RE.test(raw)) {
                    interruptAndStop(true);
                    return;
                }

                if (state === 'wake' && !isLikelyEcho(raw)) {
                    rolling = (rolling + ' ' + raw).trim().slice(-120);
                    clearTimeout(rollTimer);
                    rollTimer = setTimeout(() => { rolling = ''; }, 3200);

                    const hit = WAKE_RE.test(raw) ? raw : (WAKE_RE.test(rolling) ? rolling : '');
                    if (hit) {
                        rolling = '';
                        clearTimeout(rollTimer);
                        playSfx('activate');
                        jarvis3D?.triggerPulse();
                        const cmd = hit.replace(WAKE_RE, '').replace(/^[,.\s]+/, '').trim();
                        if (e.results[i].isFinal && cmd.length > 2) {
                            killRecognition();
                            sendMessage(cmd);
                        } else {
                            startCommandListening(cmd);
                        }
                        return;
                    }
                    if (raw !== lastTranscriptShown) {
                        lastTranscriptShown = raw;
                        setLiveText(`HEARD: "${raw.toUpperCase()}"`);
                    }
                }
            }
        };

        r.onerror = e => {
            if (myGen !== recGen) return;
            if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
                toast('Microphone permission denied.', 'err');
                wakeArmed = false;
                updateWakeUi();
                setState('idle');
                return;
            }
            if (e.error === 'network' || e.error === 'audio-capture') {
                backoffMs = Math.min(2500, backoffMs * 1.5);
            }
        };

        r.onend = () => {
            clearTimeout(rollTimer);
            if (myGen !== recGen) return;
            recognition = null;
            if (wakeArmed && (state === 'wake' || state === 'speaking' || state === 'thinking')) {
                scheduleRestart(startWakeMode, backoffMs);
            }
        };

        try {
            r.start();
        } catch {
            if (myGen === recGen) scheduleRestart(startWakeMode, 350);
        }
    }

    function startCommandListening(seed = '') {
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) { toast('Speech recognition requires Chrome or Edge.', 'err'); return; }

        clearTtsQueue();
        killRecognition();
        const myGen = recGen;
        ensureMicStream();

        finalBuffer = seed;
        setState('listening', seed || 'SPEAK NOW…');
        playSfx('activate');

        const r = new SR();
        recognition = r;
        r.lang = getRecLang();
        r.continuous = true;
        r.interimResults = true;

        const armVad = () => {
            clearTimeout(silenceTimer);
            if (!finalBuffer.trim()) return;
            silenceTimer = setTimeout(() => {
                if (myGen !== recGen) return;
                const text = finalBuffer.trim();
                finalBuffer = '';
                killRecognition();
                if (!text) { returnToStandby(); return; }
                if (STOP_RE.test(text)) { interruptAndStop(true); return; }
                sendMessage(text);
            }, settings.silenceMs);
        };

        r.onstart = () => { if (myGen === recGen) backoffMs = 240; };

        r.onresult = e => {
            if (myGen !== recGen || state !== 'listening') return;
            let interim = '';
            for (let i = e.resultIndex; i < e.results.length; i++) {
                const chunk = e.results[i][0].transcript;
                if (STOP_RE.test(chunk.trim())) { interruptAndStop(true); return; }
                if (e.results[i].isFinal) finalBuffer = (finalBuffer + ' ' + chunk).trim();
                else interim += chunk;
            }
            const shown = (finalBuffer + ' ' + interim).trim();
            if (shown) {
                setLiveText(shown);
                armVad();
            }
        };

        r.onerror = e => {
            if (myGen !== recGen) return;
            if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
                toast('Microphone permission denied.', 'err');
                wakeArmed = false; updateWakeUi(); setState('idle');
            }
        };

        r.onend = () => {
            if (myGen !== recGen) return;
            recognition = null;
            if (state === 'listening') {
                if (finalBuffer.trim()) armVad();
                else returnToStandby();
            }
        };

        try {
            r.start();
        } catch {
            if (myGen === recGen) scheduleRestart(() => startCommandListening(seed), 300);
        }
    }

    function returnToStandby() {
        clearTimeout(silenceTimer);
        finalBuffer = '';
        if (wakeArmed) {
            setState('wake');
            scheduleRestart(startWakeMode, 220);
        } else {
            setState('idle');
        }
    }

    // Instant global Stop (cancels TTS, SSE stream, timers, recognition)
    function interruptAndStop(showMsg = true) {
        clearTtsQueue();
        if (activeAbort) { activeAbort.abort(); activeAbort = null; }
        killRecognition();
        finalBuffer = '';
        if (showMsg) { playSfx('deactivate'); toast('STOPPED'); }
        returnToStandby();
    }

    // ==== Neural TTS Queue (edge-tts -> Web Audio Analyser -> fallback) ====
    function cleanForSpeech(raw) {
        return raw
            .replace(/```[\s\S]*?```/g, ' ')
            .replace(/\$\$[\s\S]*?\$\$/g, ' ')
            .replace(/\$[^$]+\$/g, ' ')
            .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
            .replace(/[*#`~_|>]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function ensurePlaybackGraph() {
        if (!ttsAudio) {
            ttsAudio = new Audio();
            ttsAudio.crossOrigin = 'anonymous';
            ttsAudio.preload = 'auto';
        }
        if (!playbackCtx) {
            playbackCtx = new (window.AudioContext || window.webkitAudioContext)();
            playbackGain = playbackCtx.createGain();
            playbackAnalyser = playbackCtx.createAnalyser();
            playbackAnalyser.fftSize = 128;
            playbackFreqBuf = new Uint8Array(playbackAnalyser.frequencyBinCount);
            ttsMediaSrc = playbackCtx.createMediaElementSource(ttsAudio);
            ttsMediaSrc.connect(playbackGain);
            playbackGain.connect(playbackAnalyser);
            playbackAnalyser.connect(playbackCtx.destination);
        }
        if (playbackCtx.state === 'suspended') playbackCtx.resume().catch(() => {});
        playbackGain.gain.value = Number(settings.volume ?? 1.0);
    }

    function buildTtsUrl(text, shortLang) {
        const wantGender = settings.voiceGender || 'Male';
        const preferredVoice = (settings.voice && settings.voice.startsWith(shortLang + '-')) ? settings.voice : '';
        const params = new URLSearchParams({
            text,
            lang: shortLang,
            voice: preferredVoice,
            gender: wantGender,
            rate: String(Number(settings.rate) || 1.05),
            pitch: String(Number(settings.pitch) || 1.0),
        });
        return `/api/tts/stream?${params.toString()}`;
    }

    function createPrefetchItem(text, myTtsGen) {
        const shortLang = detectShortLang(text);
        const url = buildTtsUrl(text, shortLang);
        const ctrl = new AbortController();
        const item = { text, shortLang, url, ctrl, objectUrl: null, ready: null };
        // Start downloading audio immediately in parallel while earlier sentences play!
        item.ready = fetch(url, { signal: ctrl.signal })
            .then(async (res) => {
                if (!res.ok) return null;
                const blob = await res.blob();
                if (myTtsGen !== ttsGen || !blob.size) return null;
                item.objectUrl = URL.createObjectURL(blob);
                return item.objectUrl;
            })
            .catch(() => null);
        return item;
    }

    function clearTtsQueue() {
        ttsGen++;
        // Abort all in-flight prefetches and release blob URLs immediately!
        for (const item of ttsQueue) {
            try { item.ctrl?.abort(); } catch {}
            if (item.objectUrl) { try { URL.revokeObjectURL(item.objectUrl); } catch {} }
        }
        ttsQueue = [];
        ttsActive = false;
        currentSpokenText = '';
        if (ttsAudio) {
            try {
                ttsAudio.onplaying = ttsAudio.onended = ttsAudio.onerror = null;
                ttsAudio.pause();
                ttsAudio.removeAttribute('src');
                ttsAudio.load();
            } catch {}
        }
        if ('speechSynthesis' in window) speechSynthesis.cancel();
    }

    function enqueueSpeech(sentence, turnT0 = null) {
        if (!settings.autoTts) return;
        const clean = cleanForSpeech(sentence);
        if (!clean || clean.length < 2) return;
        const item = ttsActive
            ? createPrefetchItem(clean, ttsGen) // parallel prefetch while current chunk plays!
            : { text: clean, shortLang: detectShortLang(clean), url: buildTtsUrl(clean, detectShortLang(clean)), ctrl: null, objectUrl: null, ready: null, turnT0 };
        ttsQueue.push(item);
        if (!ttsActive) pumpTtsQueue();
    }

    function pickBrowserVoice(shortLang, wantGender) {
        if (!('speechSynthesis' in window)) return { voice: null, matchedGender: false };
        const voices = speechSynthesis.getVoices() || [];
        const langPool = voices.filter(v => v.lang.toLowerCase().startsWith(shortLang.toLowerCase()));
        if (!langPool.length) return { voice: null, matchedGender: false };

        const maleHints = /\b(male|man|boy|david|mark|daniel|george|ryan|andrew|prabhat|mohan|madhur|valluvar|gagan|midhun|bashkar|manohar|salman|henri|alvaro|conrad|keita|injoon|rishi|aaron|alex|fred|tom|thomas|lee)\b/i;
        const femaleHints = /\b(female|woman|girl|zira|susan|aria|sonia|neerja|shruti|swara|pallavi|sapna|sobhana|tanishaa|aarohi|gul|denise|elvira|katja|nanami|sunhi|samantha|karen|moira|veena|lekha|tessa|fiona|victoria)\b/i;

        const targetRe = wantGender === 'Male' ? maleHints : femaleHints;
        const oppositeRe = wantGender === 'Male' ? femaleHints : maleHints;

        const exact = langPool.find(v => targetRe.test(v.name));
        if (exact) return { voice: exact, matchedGender: true };

        const neutral = langPool.find(v => !oppositeRe.test(v.name));
        if (neutral) return { voice: neutral, matchedGender: false };

        return { voice: null, matchedGender: false };
    }

    async function playQueueItem(item, myTtsGen) {
        const { text, shortLang, url } = item;
        const wantGender = settings.voiceGender || 'Male';
        let srcUrl = url;

        if (item.ready) {
            const prefetched = await item.ready;
            if (myTtsGen !== ttsGen) return;
            if (prefetched) srcUrl = prefetched;
        }

        // 1. Streaming MP3 playback (instant first chunk OR pre-buffered blob = 0ms gap!)
        try {
            ensurePlaybackGraph();
            const isPrefetched = Boolean(item.objectUrl && srcUrl === item.objectUrl);

            const played = await new Promise((resolve) => {
                let settled = false;
                let started = false;
                const finish = ok => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(ttfbTimer);
                    if (ttsAudio) ttsAudio.onplaying = ttsAudio.onended = ttsAudio.onerror = null;
                    if (item.objectUrl) { try { URL.revokeObjectURL(item.objectUrl); } catch {} item.objectUrl = null; }
                    resolve(ok);
                };
                // Tight 1.8s TTFB budget for live stream so slow neural handshakes never stall audio
                const ttfbTimer = setTimeout(() => {
                    if (!started) {
                        try { ttsAudio.pause(); ttsAudio.removeAttribute('src'); ttsAudio.load(); } catch {}
                        finish(false);
                    }
                }, isPrefetched ? 3000 : 1800);

                ttsAudio.onplaying = () => {
                    started = true;
                    clearTimeout(ttfbTimer);
                    if (myTtsGen !== ttsGen) { finish(false); return; }
                    if (item.turnT0) {
                        console.debug(`[JARVIS latency] TTFA=${Math.round(performance.now() - item.turnT0)}ms`);
                    }
                    setState('speaking');
                    if (wakeArmed && !recognition) startWakeMode();
                };
                ttsAudio.onended = () => finish(true);
                ttsAudio.onerror = () => finish(false);
                ttsAudio.src = srcUrl;
                ttsAudio.play().catch(() => finish(false));
            });

            if (played || myTtsGen !== ttsGen) return;
        } catch {
            if (myTtsGen !== ttsGen) return;
        }

        // 2. Browser speechSynthesis fallback — NEVER silently pick opposite gender!
        if (!('speechSynthesis' in window) || myTtsGen !== ttsGen) return;
        const { voice: picked, matchedGender } = pickBrowserVoice(shortLang, wantGender);
        if (!picked) {
            toast(`No ${wantGender.toLowerCase()} browser voice available for ${shortLang.toUpperCase()}.`, 'err');
            return;
        }
        if (!matchedGender) {
            toast(`Using nearest browser voice (exact ${wantGender.toLowerCase()} voice unavailable offline).`, 'err');
        }
        await new Promise(resolve => {
            const u = new SpeechSynthesisUtterance(text);
            u.voice = picked;
            u.lang = picked.lang || (shortLang === 'en' ? 'en-IN' : shortLang);
            u.rate = Number(settings.rate) || 1.05;
            u.pitch = Number(settings.pitch) || 1.0;
            u.volume = Number(settings.volume ?? 1.0);
            u.onstart = () => {
                if (item.turnT0) {
                    console.debug(`[JARVIS latency] TTFA(fallback)=${Math.round(performance.now() - item.turnT0)}ms`);
                }
                setState('speaking');
                if (wakeArmed && !recognition) startWakeMode();
            };
            u.onend = u.onerror = () => resolve();
            speechSynthesis.speak(u);
        });
    }

    async function pumpTtsQueue() {
        if (ttsActive) return;
        ttsActive = true;
        const myTtsGen = ttsGen;
        while (ttsQueue.length && ttsActive && myTtsGen === ttsGen) {
            const item = ttsQueue.shift();
            currentSpokenText = item.text;
            await playQueueItem(item, myTtsGen);
        }
        if (myTtsGen !== ttsGen) return;
        ttsActive = false;
        currentSpokenText = '';
        if (state === 'speaking') returnToStandby();
    }

    // ==== Google Image Search Async Gallery + Lightbox ====
    async function attachImageGallery(parentEl, query) {
        if (!query) return;
        const cacheKey = query.toLowerCase();
        let data = searchImageCache.get(cacheKey);
        if (!data) {
            try {
                data = await (await fetch(`/api/images?q=${encodeURIComponent(query)}&limit=8`)).json();
                if (data?.ok) searchImageCache.set(cacheKey, data);
            } catch {
                return;
            }
        }
        if (!data?.ok || !data.images?.length) {
            if (data && data.configured === false) {
                const note = document.createElement('div');
                note.className = 'img-gallery-wrap';
                note.innerHTML = `<div class="img-gallery-label">GOOGLE IMAGES · ADD GOOGLE_CSE_API_KEY &amp; GOOGLE_CSE_CX TO backend/.env</div>`;
                parentEl.appendChild(note);
            }
            return;
        }

        const wrap = document.createElement('div');
        wrap.className = 'img-gallery-wrap';
        const label = document.createElement('div');
        label.className = 'img-gallery-label';
        label.textContent = `GOOGLE IMAGES · SAFESEARCH ON`;
        const carousel = document.createElement('div');
        carousel.className = 'img-carousel';

        const validImages = data.images;
        validImages.forEach((img, idx) => {
            const tile = document.createElement('div');
            tile.className = 'img-tile';
            const el = document.createElement('img');
            el.src = img.thumb || img.url;
            el.alt = img.title;
            el.loading = 'lazy';
            el.onerror = () => tile.remove(); // cleanly hide broken URLs!
            const meta = document.createElement('div');
            meta.className = 'img-tile-meta';
            meta.innerHTML = `<div class="img-tile-title">${esc(img.title)}</div><div class="img-tile-src">${esc(img.source || '')}</div>`;
            tile.append(el, meta);
            tile.onclick = () => openLightbox(validImages, idx);
            carousel.appendChild(tile);
        });

        wrap.append(label, carousel);
        parentEl.appendChild(wrap);
        $('messages').scrollTop = $('messages').scrollHeight;
    }

    function openLightbox(images, index) {
        lbImages = images;
        lbIndex = index;
        updateLightbox();
        $('lightbox').classList.remove('hidden');
    }

    function updateLightbox() {
        const img = lbImages[lbIndex];
        if (!img) return;
        $('lbImg').src = img.full_url || img.url;
        $('lbImg').alt = img.title || '';
        $('lbTitle').textContent = img.title || '';
        const src = $('lbSource');
        src.href = img.source_url || img.url;
        src.textContent = `Source: ${img.source || 'Open webpage'} ↗`;
    }

    // ==== Multimodal Markdown Renderer ====
    function parseTables(htmlText) {
        const lines = htmlText.split('\n'), out = [];
        let i = 0;
        while (i < lines.length) {
            if (lines[i].includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]+\|?\s*$/.test(lines[i + 1])) {
                const headers = lines[i].split('|').map(s => s.trim()).filter(Boolean);
                i += 2;
                const rows = [];
                while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
                    rows.push(lines[i].split('|').map(s => s.trim()).filter(Boolean));
                    i++;
                }
                let t = '<div class="md-table-wrap"><table class="md-table"><thead><tr>' + headers.map(h => `<th>${h}</th>`).join('') + '</tr></thead><tbody>';
                rows.forEach(r => { t += '<tr>' + r.map(c => `<td>${c}</td>`).join('') + '</tr>'; });
                out.push(t + '</tbody></table></div>');
            } else { out.push(lines[i]); i++; }
        }
        return out.join('\n');
    }

    function renderRichContent(container, text, streaming = false) {
        const blocks = [];
        const rawUnesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
        let work = esc(text).replace(/```([\w-]+)?\n([\s\S]*?)```/g, (_, lang, body) => {
            const idx = blocks.length;
            const l = (lang || 'text').toLowerCase();
            const raw = rawUnesc(body).trim();
            if (l === 'chart' && !streaming) blocks.push(`<div class="mm-card" data-chart="${encodeURIComponent(raw)}"></div>`);
            else if (l === 'mermaid' && !streaming) blocks.push(`<div class="mm-card"><div class="mermaid-wrap" data-mermaid="${encodeURIComponent(raw)}"></div></div>`);
            else if (l === 'quiz' && !streaming) blocks.push(`<div class="mm-card" data-quiz="${encodeURIComponent(raw)}"></div>`);
            else if (l === 'image') blocks.push('');
            else {
                blocks.push(`<div class="code-block"><div class="code-head"><span>${esc(l)}</span><button type="button" class="copy-code" data-code="${encodeURIComponent(raw)}">Copy</button></div><pre><code class="language-${esc(l)}">${body.trimEnd()}</code></pre></div>`);
            }
            return `\n@@BLK_${idx}@@\n`;
        });
        work = parseTables(work)
            .replace(/`([^`\n]+)`/g, '<code>$1</code>')
            .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
            .replace(/~~(.+?)~~/g, '<del>$1</del>')
            .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
            .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

        let html = '', inList = false;
        for (const line of work.split('\n')) {
            if (/^\s*[-*]\s+/.test(line)) {
                if (!inList) { html += '<ul>'; inList = true; }
                html += `<li>${line.replace(/^\s*[-*]\s+/, '')}</li>`;
            } else {
                if (inList) { html += '</ul>'; inList = false; }
                if (!line.trim()) continue;
                html += (/^@@BLK_\d+@@$/.test(line.trim()) || line.trim().startsWith('<div class="md-table-wrap">')) ? line : `<p>${line}</p>`;
            }
        }
        if (inList) html += '</ul>';
        container.innerHTML = html.replace(/@@BLK_(\d+)@@/g, (_, i) => blocks[Number(i)] || '');

        container.querySelectorAll('.copy-code').forEach(btn => {
            btn.onclick = () => {
                navigator.clipboard.writeText(decodeURIComponent(btn.dataset.code || ''));
                btn.textContent = 'Copied'; setTimeout(() => btn.textContent = 'Copy', 1400);
            };
        });
        if (streaming) return;

        if (window.hljs) container.querySelectorAll('pre code').forEach(el => { try { hljs.highlightElement(el); } catch {} });
        if (window.renderMathInElement) {
            try { renderMathInElement(container, { delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }], throwOnError: false }); } catch {}
        }
        container.querySelectorAll('[data-chart]').forEach(el => {
            if (!window.Chart) return;
            try {
                const cfg = JSON.parse(decodeURIComponent(el.dataset.chart));
                el.innerHTML = (cfg.title ? `<div class="mm-title">${esc(cfg.title)}</div>` : '') + '<div class="chart-wrap"><canvas></canvas></div>';
                const palette = ['#22d3ee', '#94a3b8', '#10b981', '#60a5fa', '#e2e8f0'];
                const datasets = (cfg.datasets || []).map((ds, i) => ({
                    label: ds.label || '', data: ds.data || [],
                    backgroundColor: (cfg.type === 'pie' || cfg.type === 'doughnut') ? palette : palette[i % palette.length],
                    borderColor: palette[i % palette.length], borderWidth: 2,
                }));
                chartInstances.push(new Chart(el.querySelector('canvas'), {
                    type: cfg.type || 'bar', data: { labels: cfg.labels || [], datasets },
                    options: {
                        responsive: true, maintainAspectRatio: false,
                        plugins: { legend: { labels: { color: '#cbd5e1' } } },
                        scales: (cfg.type === 'pie' || cfg.type === 'doughnut' || cfg.type === 'radar') ? {} : {
                            x: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(34,211,238,0.08)' } },
                            y: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(34,211,238,0.08)' } },
                        },
                    },
                }));
            } catch { el.textContent = 'Invalid chart data.'; }
        });
        if (window.mermaid) {
            try {
                mermaid.initialize({ startOnLoad: false, theme: 'dark' });
                container.querySelectorAll('[data-mermaid]').forEach(async el => {
                    try { const { svg } = await mermaid.render(`mmd_${++renderId}`, decodeURIComponent(el.dataset.mermaid)); el.innerHTML = svg; }
                    catch { el.textContent = 'Could not render diagram.'; }
                });
            } catch {}
        }
        container.querySelectorAll('[data-quiz]').forEach(el => {
            try {
                const quiz = JSON.parse(decodeURIComponent(el.dataset.quiz));
                let score = 0, answered = 0; const total = (quiz.questions || []).length;
                el.innerHTML = `<div class="mm-title">${esc(quiz.title || 'Interactive Quiz')}</div>`;
                const scoreEl = document.createElement('div'); scoreEl.className = 'quiz-score';
                (quiz.questions || []).forEach((q, qi) => {
                    const qd = document.createElement('div'); qd.className = 'quiz-q';
                    qd.innerHTML = `<div class="quiz-q-text">${qi + 1}. ${esc(q.q)}</div><div class="quiz-opts"></div><div class="quiz-explain"></div>`;
                    const opts = qd.querySelector('.quiz-opts'), exp = qd.querySelector('.quiz-explain');
                    (q.options || []).forEach((opt, oi) => {
                        const b = document.createElement('button'); b.className = 'quiz-opt'; b.textContent = opt;
                        b.onclick = () => {
                            if (b.disabled) return;
                            opts.querySelectorAll('button').forEach(x => x.disabled = true); answered++;
                            if (oi === q.answer) { b.classList.add('correct'); score++; playSfx('done'); }
                            else { b.classList.add('wrong'); opts.children[q.answer]?.classList.add('correct'); }
                            if (q.explain) exp.textContent = q.explain;
                            scoreEl.textContent = `Score: ${score}/${total}`;
                        };
                        opts.appendChild(b);
                    });
                    el.appendChild(qd);
                });
                el.appendChild(scoreEl);
            } catch { el.textContent = 'Invalid quiz format.'; }
        });
    }

    function appendMessageDOM(msg) {
        $('emptyMsg')?.remove();
        $('msgCountBadge').textContent = conversation.length;
        const wrap = document.createElement('div'); wrap.className = `msg ${msg.role}`;
        const bubble = document.createElement('div'); bubble.className = `bubble${msg.error ? ' error' : ''}`;
        const body = document.createElement('div');
        renderRichContent(body, msg.content || '', false);
        bubble.appendChild(body);
        if (msg.links?.length) {
            const g = document.createElement('div'); g.className = 'links-grid';
            msg.links.forEach(l => g.insertAdjacentHTML('beforeend', `<a class="link-card" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer"><strong>${esc(l.title)}</strong><span>${esc(l.snippet || '')}</span></a>`));
            bubble.appendChild(g);
        }
        const meta = document.createElement('div'); meta.className = 'msg-meta';
        meta.innerHTML = `<span>${new Date(msg.ts || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>`;
        if (msg.role === 'assistant' && !msg.error) {
            const sp = document.createElement('button'); sp.className = 'meta-btn'; sp.textContent = 'SPEAK';
            sp.onclick = () => { clearTtsQueue(); enqueueSpeech(msg.content); };
            meta.appendChild(sp);
        }
        wrap.append(bubble, meta);
        $('messages').appendChild(wrap);
        $('messages').scrollTop = $('messages').scrollHeight;
        return { wrap, bubble, body };
    }

    // ==== Main Fast SSE Send Pipeline ====
    async function sendMessage(rawText, pageContext = null) {
        const text = (rawText || '').trim();
        if (!text) return;
        if (STOP_RE.test(text)) { interruptAndStop(true); return; }

        switchPanel('chat');
        if (!pageContext) {
            const userMsg = { role: 'user', content: text, ts: Date.now() };
            conversation.push(userMsg);
            appendMessageDOM(userMsg);
        }

        const history = conversation.filter(m => !m.error).slice(-14).map(m => ({ role: m.role, content: m.content }));
        setState('thinking');
        clearTtsQueue();
        if (activeAbort) activeAbort.abort();
        activeAbort = new AbortController();

        if (wakeArmed && !recognition) startWakeMode();

        let streamMsg = null, domRef = null, accumulated = '', spokenIdx = 0, pendingLinks = null;
        const turnT0 = performance.now();
        let loggedTtft = false;

        try {
            const langCode = settings.lang === 'auto' ? 'auto' : settings.lang.split('-')[0];
            const res = await fetch('/api/chat/stream', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                signal: activeAbort.signal,
                body: JSON.stringify({ message: text, history, city: settings.city || 'Hyderabad', language: langCode, page_context: pageContext }),
            });
            if (!res.ok || !res.body) throw new Error('Stream failed');

            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buf = '';

            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                const parts = buf.split('\n\n');
                buf = parts.pop() || '';

                for (const chunk of parts) {
                    if (!chunk.startsWith('data:')) continue;
                    const ev = JSON.parse(chunk.slice(5).trim());

                    if (ev.type === 'links') {
                        pendingLinks = ev.links;
                    } else if (ev.type === 'image_query' && settings.autoImages) {
                        if (!streamMsg) {
                            streamMsg = { role: 'assistant', content: '', ts: Date.now() };
                            domRef = appendMessageDOM(streamMsg);
                        }
                        // Fire async image search — NEVER blocks voice response!
                        attachImageGallery(domRef.bubble, ev.query);
                    } else if (ev.type === 'delta') {
                        if (!loggedTtft) {
                            loggedTtft = true;
                            console.debug(`[JARVIS latency] TTFT=${Math.round(performance.now() - turnT0)}ms`);
                        }
                        if (!streamMsg) {
                            streamMsg = { role: 'assistant', content: '', ts: Date.now() };
                            domRef = appendMessageDOM(streamMsg);
                        }
                        accumulated += ev.text;
                        streamMsg.content = accumulated;
                        renderRichContent(domRef.body, accumulated, true);
                        $('messages').scrollTop = $('messages').scrollHeight;

                        const insideFence = (accumulated.match(/```/g) || []).length % 2 === 1;
                        if (!insideFence) {
                            const slice = accumulated.slice(spokenIdx);
                            // Start speaking on the first natural phrase (>= 18 chars) — no waiting for full reply!
                            const boundaryRe = spokenIdx === 0 && slice.length >= 18
                                ? /[.!?।,;:]\s/
                                : /[.!?।]\s/;
                            const m = slice.match(boundaryRe);
                            if (m) {
                                const end = spokenIdx + m.index + 1;
                                enqueueSpeech(accumulated.slice(spokenIdx, end), spokenIdx === 0 ? turnT0 : null);
                                spokenIdx = end;
                            }
                        }
                    } else if (ev.type === 'done') {
                        activeAbort = null;
                        if (streamMsg) {
                            streamMsg.content = accumulated;
                            streamMsg.links = pendingLinks;
                            conversation.push(streamMsg);
                            $('msgCountBadge').textContent = conversation.length;
                            renderRichContent(domRef.body, accumulated, false);
                            if (pendingLinks?.length) {
                                const g = document.createElement('div'); g.className = 'links-grid';
                                pendingLinks.forEach(l => g.insertAdjacentHTML('beforeend', `<a class="link-card" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer"><strong>${esc(l.title)}</strong><span>${esc(l.snippet || '')}</span></a>`));
                                domRef.bubble.appendChild(g);
                            }
                        }
                        const tail = accumulated.slice(spokenIdx).trim();
                        if (tail) enqueueSpeech(tail);
                        if (!ttsActive && !ttsQueue.length) returnToStandby();
                    } else if (ev.type === 'complete') {
                        activeAbort = null;
                        await handleLocalResult(ev);
                    } else if (ev.type === 'error') {
                        activeAbort = null;
                        const errMsg = { role: 'assistant', content: ev.error || 'Error occurred.', error: true, ts: Date.now() };
                        conversation.push(errMsg); appendMessageDOM(errMsg);
                        returnToStandby();
                    }
                }
            }
        } catch (err) {
            activeAbort = null;
            if (err.name === 'AbortError') return;
            const errMsg = { role: 'assistant', content: 'Unable to reach J.A.R.V.I.S. server.', error: true, ts: Date.now() };
            conversation.push(errMsg); appendMessageDOM(errMsg);
            returnToStandby();
        }
    }

    async function handleLocalResult(data) {
        if (data.voice_preference) {
            const vp = data.voice_preference;
            if (vp.gender) settings.voiceGender = vp.gender;
            if (vp.lang) settings.lang = vp.lang;
            settings.voice = ''; // clear explicit voice so gender+lang resolves cleanly
            saveSettings();
            if ($('setGender')) $('setGender').value = settings.voiceGender;
            if ($('langSelect')) $('langSelect').value = settings.lang;
            populateVoiceSelect();
            toast(`VOICE: ${settings.voiceGender.toUpperCase()} (${(settings.lang || 'auto').toUpperCase()})`);
            playSfx('done');
        }
        if (data.image_query) {
            const msg = { role: 'assistant', content: data.response, ts: Date.now() };
            conversation.push(msg);
            const dom = appendMessageDOM(msg);
            attachImageGallery(dom.bubble, data.image_query);
            enqueueSpeech(data.response);
            if (!ttsActive && !ttsQueue.length) returnToStandby();
            return;
        }
        if (data.browser_action) {
            const act = data.browser_action;
            // On mobile devices, NEVER call desktop Chrome extension APIs!
            if (IS_MOBILE) {
                if (act.type === 'open_or_switch' || act.type === 'open_url') {
                    const info = buildMobileLaunchInfo(act);
                    const reply = `Tap below to open ${info.label} on your device:`;
                    const m = { role: 'assistant', content: reply, ts: Date.now() };
                    conversation.push(m);
                    const dom = appendMessageDOM(m);
                    const card = document.createElement('div');
                    card.className = 'app-launch-card';
                    if (info.appUrl && info.appUrl !== info.webUrl) {
                        card.insertAdjacentHTML('beforeend', `<a class="app-launch-btn" href="${esc(info.appUrl)}" rel="noopener">Open ${esc(info.label)} App ↗</a>`);
                    }
                    if (info.webUrl) {
                        card.insertAdjacentHTML('beforeend', `<a class="app-launch-btn secondary" href="${esc(info.webUrl)}" target="_blank" rel="noopener noreferrer">Open in Browser ↗</a>`);
                    }
                    dom.bubble.appendChild(card);
                    enqueueSpeech(reply);
                    returnToStandby();
                    return;
                }
                const mobileMsg = 'Tab switching and page control require the desktop Chrome extension. On mobile, use "Open [app name]" for deep links.';
                const m = { role: 'assistant', content: mobileMsg, ts: Date.now() };
                conversation.push(m); appendMessageDOM(m); enqueueSpeech(mobileMsg); returnToStandby();
                return;
            }
            if (data.confirm_required) {
                const ok = await askConfirm(`${data.response}\n\nProceed?`);
                if (!ok) {
                    const c = { role: 'assistant', content: 'Cancelled.', ts: Date.now() };
                    conversation.push(c); appendMessageDOM(c); returnToStandby(); return;
                }
            }
            const extRes = await runExtensionAction(act);
            if (extRes?.notInstalled) {
                if ((act.type === 'open_url' || act.type === 'open_or_switch') && act.url) {
                    window.open(act.url, '_blank', 'noopener');
                    const m = { role: 'assistant', content: data.response, links: data.links, ts: Date.now() };
                    conversation.push(m); appendMessageDOM(m); enqueueSpeech(data.response);
                } else {
                    const msg = 'Install the Browser Extension (bottom-right hex button) for tab & page control.';
                    const m = { role: 'assistant', content: msg, ts: Date.now() };
                    conversation.push(m); appendMessageDOM(m); enqueueSpeech(msg);
                }
                return;
            }
            if (!extRes?.ok) {
                // If an outdated extension (v1.x) rejects open_or_switch, tell the user clearly AND don't falsely claim success!
                const errText = (extRes?.error || '').includes('Unsupported browser action: open_or_switch')
                    ? 'Your Chrome extension is outdated. Open chrome://extensions, click Reload on "JARVIS Browser Control Bridge" (v2.1.0), then refresh this page.'
                    : (extRes?.error || 'Browser action failed.');
                const m = { role: 'assistant', content: errText, error: true, ts: Date.now() };
                conversation.push(m); appendMessageDOM(m); enqueueSpeech(errText); returnToStandby(); return;
            }
            if (act.type === 'read_page') {
                if (act.summarize) { await sendMessage(`Summarize "${extRes.title}" concisely.`, extRes.text); return; }
                const snip = extRes.text.slice(0, 700);
                const m = { role: 'assistant', content: `**${extRes.title}**\n\n${snip}`, ts: Date.now() };
                conversation.push(m); appendMessageDOM(m); enqueueSpeech(snip.slice(0, 320)); return;
            }
            playSfx('done');
            const m = { role: 'assistant', content: extRes.message || data.response, links: data.links, ts: Date.now() };
            conversation.push(m); appendMessageDOM(m); enqueueSpeech(m.content); return;
        }

        const msg = { role: 'assistant', content: data.response, links: data.links, ts: Date.now() };
        conversation.push(msg); appendMessageDOM(msg);
        if (data.timer) startTimer(data.timer.seconds, data.timer.label);
        if (data.action === 'note') { loadNotes(); playSfx('done'); }
        enqueueSpeech(data.response);
        if (!ttsActive && !ttsQueue.length) returnToStandby();
    }

    // ==== Extension Bridge & Confirm ====
    window.addEventListener('message', ev => {
        if (ev.source !== window) return;
        const m = ev.data;
        if (!m || m.source !== 'JARVIS_EXTENSION') return;
        if (m.type === 'READY' || m.type === 'PONG') {
            extensionConnected = true;
            extensionVersion = m.version || '1.0.0';
            $('extDot').classList.add('connected');
            const outdated = extensionVersion.startsWith('1.');
            $('envTask').textContent = outdated ? `Extension v${extensionVersion} (RELOAD)` : `Extension v${extensionVersion}`;
            $('extModalStatus').textContent = outdated
                ? `Extension v${extensionVersion} is outdated. Open chrome://extensions and click Reload to update to v2.1.0.`
                : `Browser Extension v${extensionVersion} connected.`;
        } else if (m.type === 'ACTION_RESULT' && extPending.has(m.id)) {
            const { resolve } = extPending.get(m.id);
            extPending.delete(m.id); resolve(m.result);
        }
    });

    function runExtensionAction(action) {
        return new Promise(resolve => {
            if (!extensionConnected) { resolve({ ok: false, notInstalled: true }); return; }
            const id = ++extReqCounter;
            const timer = setTimeout(() => { extPending.delete(id); resolve({ ok: false, error: 'Extension timeout.' }); }, 6000);
            extPending.set(id, { resolve: r => { clearTimeout(timer); resolve(r); } });
            window.postMessage({ source: 'JARVIS_APP', type: 'ACTION', id, action }, window.location.origin);
        });
    }

    function askConfirm(message) {
        return new Promise(resolve => {
            $('confirmText').textContent = message;
            $('confirmModal').classList.remove('hidden');
            const done = ok => {
                $('confirmModal').classList.add('hidden');
                $('confirmOk').onclick = $('confirmCancel').onclick = $('closeConfirmBtn').onclick = null;
                resolve(ok);
            };
            $('confirmOk').onclick = () => done(true);
            $('confirmCancel').onclick = () => done(false);
            $('closeConfirmBtn').onclick = () => done(false);
        });
    }

    // ==== Timers & Notes ====
    function startTimer(seconds, label) {
        const id = Date.now() + Math.random();
        const t = { id, remaining: seconds, label };
        t.interval = setInterval(() => {
            t.remaining--;
            if (t.remaining <= 0) {
                clearInterval(t.interval);
                activeTimers = activeTimers.filter(x => x.id !== id);
                $('envTimer').textContent = '';
                playSfx('notify'); toast(`TIMER DONE: ${label}`);
                enqueueSpeech(`Your ${label} timer is finished.`);
            } else {
                $('envTimer').textContent = `⏱ ${Math.floor(t.remaining / 60)}:${String(t.remaining % 60).padStart(2, '0')}`;
            }
        }, 1000);
        activeTimers.push(t);
    }

    async function loadNotes() {
        try {
            const d = await (await fetch('/api/notes')).json();
            const list = d.notes || [];
            $('notesBadge').textContent = list.filter(n => !n.completed).length;
            const el = $('notesList'); el.innerHTML = '';
            list.forEach(n => {
                const row = document.createElement('div'); row.className = `note-item${n.completed ? ' done' : ''}`;
                const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = n.completed;
                cb.onchange = async () => { await fetch(`/api/notes/${n.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ completed: cb.checked }) }); loadNotes(); };
                const info = document.createElement('div'); info.className = 'note-content';
                info.innerHTML = `<div class="note-text">${esc(n.content)}</div><div class="note-time">#${n.id} · ${n.created_at.replace('T', ' ')}</div>`;
                const del = document.createElement('button'); del.className = 'hud-sm-btn'; del.textContent = 'Delete';
                del.onclick = async () => { await fetch(`/api/notes/${n.id}`, { method: 'DELETE' }); loadNotes(); };
                row.append(cb, info, del); el.appendChild(row);
            });
        } catch {}
    }

    async function loadVoiceCatalog() {
        try {
            voiceCatalog = (await (await fetch('/api/tts/voices')).json()).voices || {};
            populateVoiceSelect();
        } catch {}
    }

    function populateVoiceSelect() {
        const sel = $('setVoice');
        sel.innerHTML = `<option value="">Auto (${settings.voiceGender || 'Male'} · match language)</option>`;
        const short = settings.lang === 'auto' ? '' : settings.lang.split('-')[0];
        const entries = short && voiceCatalog[short] ? [[short, voiceCatalog[short]]] : Object.entries(voiceCatalog);
        entries.forEach(([code, list]) => {
            list.forEach(v => {
                const o = document.createElement('option');
                o.value = v.id; o.textContent = `${v.name} · ${v.gender} (${code.toUpperCase()})`;
                if (v.id === settings.voice) o.selected = true;
                sel.appendChild(o);
            });
        });
    }

    function updateWakeUi() {
        $('wakeBtn').setAttribute('aria-pressed', String(wakeArmed));
        $('wakeBtn').textContent = wakeArmed ? 'WAKE ON' : 'WAKE';
    }

    function toggleWake() {
        wakeArmed = !wakeArmed;
        updateWakeUi();
        if (wakeArmed) {
            setState('wake');
            playSfx('activate');
            startWakeMode();
            toast('WAKE WORD ACTIVE');
        } else {
            killRecognition();
            playSfx('deactivate');
            setState('idle');
            toast('WAKE WORD OFF');
        }
    }

    function toggleListen() {
        unlockAudio();
        if (fallbackRecActive) { stopServerSttCapture(true); return; }
        if (state === 'listening') { interruptAndStop(true); return; }
        if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
            toast('Microphone requires HTTPS on mobile devices.', 'err');
            return;
        }
        if (HAS_NATIVE_SR) startCommandListening();
        else startServerSttCapture();
    }

    function init() {
        updateClock(); setInterval(updateClock, 1000);
        pollSystem(); setInterval(pollSystem, 3000);
        refreshWeather(); setInterval(refreshWeather, 300000);
        $('envTask').textContent = 'Extension: not detected';

        $('langSelect').value = settings.lang;
        if ($('setGender')) $('setGender').value = settings.voiceGender || 'Male';
        $('setCity').value = settings.city;
        $('setSilence').value = settings.silenceMs / 1000;
        $('silenceVal').textContent = (settings.silenceMs / 1000).toFixed(1);
        $('setRate').value = settings.rate; $('rateVal').textContent = Number(settings.rate).toFixed(2);
        $('setPitch').value = settings.pitch; $('pitchVal').textContent = Number(settings.pitch).toFixed(1);
        $('setVol').value = settings.volume; $('volVal').textContent = Math.round(Number(settings.volume) * 100);
        $('setAutoTts').checked = settings.autoTts;
        $('setSfx').checked = settings.sfx;
        $('set3dCore').checked = settings.use3D;
        $('setAutoImg').checked = settings.autoImages;

        const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        if (window.JarvisCore3D) {
            jarvis3D = new window.JarvisCore3D($('core3d'), $('coreFallback'), {
                use3D: settings.use3D && !reducedMotion,
                freqProvider: getActiveFreqData,
            });
        }
        miniDiscLoop();

        document.querySelectorAll('.tb-tab').forEach(b => b.onclick = () => switchPanel(b.dataset.panel));
        $('langSelect').onchange = e => {
            settings.lang = e.target.value; saveSettings(); populateVoiceSelect();
            if (wakeArmed && state === 'wake') startWakeMode();
        };

        const coreArea = $('coreClickArea');
        coreArea.onclick = toggleListen;
        coreArea.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleListen(); } };
        $('listenBtn').onclick = toggleListen;
        $('dockMicBtn').onclick = toggleListen;
        $('wakeBtn').onclick = toggleWake;
        $('stopBtn').onclick = () => interruptAndStop(true);
        if ($('chatStopBtn')) $('chatStopBtn').onclick = () => interruptAndStop(true);
        updateWakeUi();

        $('sendBtn').onclick = () => { unlockAudio(); const v = $('inputBox').value; $('inputBox').value = ''; $('inputBox').style.height = 'auto'; sendMessage(v); };
        $('inputBox').oninput = () => { $('inputBox').style.height = 'auto'; $('inputBox').style.height = Math.min($('inputBox').scrollHeight, 90) + 'px'; };
        $('inputBox').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('sendBtn').click(); } };

        $('clearSessionBtn').onclick = () => {
            chartInstances.forEach(c => c.destroy()); chartInstances = [];
            conversation = []; $('msgCountBadge').textContent = '0';
            $('messages').innerHTML = '<div class="empty-msg" id="emptyMsg">Ask anything, request images, charts, diagrams, code, or control your browser.</div>';
        };
        $('exportBtn').onclick = () => {
            if (!conversation.length) return;
            const md = '# J.A.R.V.I.S. Session\n\n' + conversation.map(m => `**${m.role === 'user' ? 'You' : 'J.A.R.V.I.S.'}:**\n${m.content}\n`).join('\n');
            const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
            a.download = 'jarvis-session.md'; a.click(); URL.revokeObjectURL(a.href);
        };

        $('noteForm').onsubmit = async e => {
            e.preventDefault();
            const content = $('noteInput').value.trim(); if (!content) return;
            await fetch('/api/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content }) });
            $('noteInput').value = ''; loadNotes(); playSfx('done');
        };
        $('clearNotesBtn').onclick = async () => { await fetch('/api/notes', { method: 'DELETE' }); loadNotes(); };

        // Lightbox controls
        $('lbClose').onclick = () => $('lightbox').classList.add('hidden');
        $('lbPrev').onclick = () => { lbIndex = (lbIndex - 1 + lbImages.length) % lbImages.length; updateLightbox(); };
        $('lbNext').onclick = () => { lbIndex = (lbIndex + 1) % lbImages.length; updateLightbox(); };
        $('lightbox').onclick = e => { if (e.target === $('lightbox')) $('lightbox').classList.add('hidden'); };

        // Modals
        $('extBtn').onclick = () => $('extModal').classList.remove('hidden');
        $('closeExtBtn').onclick = () => $('extModal').classList.add('hidden');
        $('extModal').onclick = e => { if (e.target === $('extModal')) $('extModal').classList.add('hidden'); };
        $('settingsBtn').onclick = () => { populateVoiceSelect(); $('settingsModal').classList.remove('hidden'); };
        $('closeSettingsBtn').onclick = () => $('settingsModal').classList.add('hidden');
        $('settingsModal').onclick = e => { if (e.target === $('settingsModal')) $('settingsModal').classList.add('hidden'); };

        if ($('setGender')) {
            $('setGender').onchange = e => {
                settings.voiceGender = e.target.value;
                settings.voice = '';
                saveSettings();
                populateVoiceSelect();
                toast(`VOICE GENDER: ${settings.voiceGender.toUpperCase()}`);
            };
        }
        $('setVoice').onchange = e => { settings.voice = e.target.value; saveSettings(); };
        $('setCity').onchange = e => { settings.city = e.target.value.trim() || 'Hyderabad'; saveSettings(); refreshWeather(); };
        $('setSilence').oninput = e => { settings.silenceMs = Math.round(Number(e.target.value) * 1000); $('silenceVal').textContent = Number(e.target.value).toFixed(1); saveSettings(); };
        $('setRate').oninput = e => { settings.rate = Number(e.target.value); $('rateVal').textContent = settings.rate.toFixed(2); saveSettings(); };
        $('setPitch').oninput = e => { settings.pitch = Number(e.target.value); $('pitchVal').textContent = settings.pitch.toFixed(1); saveSettings(); };
        $('setVol').oninput = e => { settings.volume = Number(e.target.value); $('volVal').textContent = Math.round(settings.volume * 100); if (playbackGain) playbackGain.gain.value = settings.volume; saveSettings(); };
        $('setAutoTts').onchange = e => { settings.autoTts = e.target.checked; saveSettings(); if (!settings.autoTts) clearTtsQueue(); };
        $('setSfx').onchange = e => { settings.sfx = e.target.checked; saveSettings(); };
        $('set3dCore').onchange = e => { settings.use3D = e.target.checked; saveSettings(); jarvis3D?.setMode(settings.use3D); };
        $('setAutoImg').onchange = e => { settings.autoImages = e.target.checked; saveSettings(); };
        $('previewVoiceBtn').onclick = () => { clearTtsQueue(); enqueueSpeech('J.A.R.V.I.S. online. All systems operational.'); };

        document.addEventListener('keydown', e => {
            if (e.key === 'Escape') {
                $('lightbox').classList.add('hidden');
                $('settingsModal').classList.add('hidden');
                $('extModal').classList.add('hidden');
                if (state === 'listening' || state === 'thinking' || state === 'speaking') interruptAndStop(true);
            } else if (!$('lightbox').classList.contains('hidden')) {
                if (e.key === 'ArrowRight') $('lbNext').click();
                if (e.key === 'ArrowLeft') $('lbPrev').click();
            }
        });

        // Register PWA Service Worker & Install Prompt
        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.register('/sw.js').catch(() => {});
        }
        window.addEventListener('beforeinstallprompt', e => {
            e.preventDefault();
            deferredInstallPrompt = e;
            $('installBtn')?.classList.remove('hidden');
        });
        if ($('installBtn')) {
            $('installBtn').onclick = async () => {
                if (!deferredInstallPrompt) return;
                deferredInstallPrompt.prompt();
                await deferredInstallPrompt.userChoice;
                deferredInstallPrompt = null;
                $('installBtn').classList.add('hidden');
            };
        }

        // Online / Offline indicator
        const syncOnline = () => $('offlineBanner')?.classList.toggle('hidden', navigator.onLine);
        window.addEventListener('online', syncOnline);
        window.addEventListener('offline', syncOnline);
        syncOnline();

        // Hide desktop extension button hint on mobile
        if (IS_MOBILE && $('envTask')) $('envTask').textContent = 'Mobile Deep-Links: READY';

        window.postMessage({ source: 'JARVIS_APP', type: 'PING', id: 0 }, window.location.origin);
        fetch('/api/warmup').catch(() => {});
        loadNotes();
        loadVoiceCatalog();
    }

    init();
})();

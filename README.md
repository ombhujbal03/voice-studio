# Voice Studio

A free, keyless, open-source neural text-to-speech web application for generating studio-quality voiceovers and synchronized captions—with no API keys, credit cards, logins, or watermarks.

## Overview

Voice Studio combines online and offline neural TTS engines in a responsive dark-mode studio UI:

- **Edge TTS (`edge-tts`)** — 300+ online Microsoft Neural voices across dozens of languages (including Multilingual voices for mixed-language/Hinglish scripts), adjustable speed and pitch, plus word/sentence-level `.srt` subtitle export.
- **Kokoro ONNX (`kokoro-onnx`)** — Fast offline synthesis for expressive English (US/UK) and Hindi (`hi-IN`) voices.
- **Piper TTS (`piper-tts`)** — Offline ONNX plugin slot auto-discovering `.onnx` + `.onnx.json` voice models in `backend/models/piper/` (including Hindi speakers `Rohan`, `Priyamvada`, and `Pratham`).

### Key Features

- Script editor with live character/word count and estimated audio duration (`~150 wpm`, scaled by playback rate)
- Dynamic voice picker with quick language chips (including **Multilingual**), full locale dropdown, **Gender** filter, **Engine** filter (`All`, `Edge`, `Kokoro`, `Piper`), and instant search
- **Speed (Rate)** (`-30%` to `+40%`) and **Pitch** (`-15Hz` to `+15Hz`) sliders
- **Compare Voices** mode to audition the first sentence across up to 4 selected voices side-by-side before generating the full track
- Stale-audio indicator when script or voice tuning changes after synthesis
- Built-in `<audio controls>` preview with **Download MP3 / WAV** and **Download SRT** (for Edge voices)

## Tech Stack

- **Backend:** Python 3.12, FastAPI, Uvicorn, `edge-tts`, `kokoro-onnx`, `piper-tts`, Pydantic, NumPy
- **Frontend:** React, TypeScript, Vite, Tailwind CSS, Lucide React

## Local Setup

### 1. Backend (Terminal 1)

Create a Python 3.12 virtual environment and install dependencies:

```powershell
py -3.12 -m venv backend/.venv
backend\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
```

*(macOS / Linux: `python3.12 -m venv backend/.venv && backend/.venv/bin/python -m pip install -r backend/requirements.txt`)*

Download the optional offline **Kokoro ONNX** and **Piper Hindi ONNX** models into `backend/models/`:

```powershell
backend\.venv\Scripts\python.exe backend/download_models.py
```

*(You can also pass `--kokoro-only` or `--piper-only`. Edge TTS works immediately even without downloading offline models.)*

Start the FastAPI server:

```powershell
backend\.venv\Scripts\python.exe -m uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000
```

### 2. Frontend (Terminal 2)

Install dependencies and start the Vite dev server:

```powershell
npm install
npm run dev
```

*(On Windows PowerShell if `npm.ps1` is blocked by execution policy, use `npm.cmd install` and `npm.cmd run dev`.)*

Open `http://localhost:5173` in your browser. Vite proxies `/api/*` requests to `http://localhost:8000` by default.

## API Endpoints

- `GET /api/health` — Returns service status and active provider readiness (`edge`, `kokoro`, `piper`)
- `GET /api/voices` — Lists merged voices with optional `?lang=`, `?gender=`, and `?provider=` query filters
- `POST /api/tts` — Synthesizes speech (`{ text, voice, provider, rate, pitch }`) as `audio/mpeg` (Edge) or `audio/wav` (Kokoro/Piper)
- `POST /api/srt` — Generates downloadable `.srt` subtitle timings via `edge_tts.SubMaker` (Edge voices only)

## Deployment (`VITE_API_URL`)

In local development, the frontend calls relative `/api/*` paths through Vite's proxy. When deploying the frontend (e.g., Vercel, Netlify, Cloudflare Pages) separately from the FastAPI backend (e.g., Render, Railway, Fly.io), set `VITE_API_URL` at build time to your backend base URL without a trailing slash:

```env
VITE_API_URL=https://your-voice-studio-api.example.com
```

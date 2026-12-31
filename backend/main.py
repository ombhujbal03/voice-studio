import asyncio
import inspect
import io
import json
import re
import wave
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, Literal, Optional

import aiohttp
import edge_tts
from edge_tts.exceptions import EdgeTTSException, NoAudioReceived, UnexpectedResponse
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field, field_validator

try:
    import numpy as np
except ImportError:
    np = None

try:
    from kokoro_onnx import Kokoro
except ImportError:
    Kokoro = None

try:
    from piper.voice import PiperVoice
except ImportError:
    try:
        from piper import PiperVoice
    except ImportError:
        PiperVoice = None

try:
    from piper.config import SynthesisConfig
except ImportError:
    try:
        from piper import SynthesisConfig
    except ImportError:
        SynthesisConfig = None

Provider = Literal["edge", "kokoro", "piper"]

app = FastAPI(title="Voice Studio API", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition"],
)

BASE_DIR = Path(__file__).resolve().parent
MODELS_DIR = BASE_DIR / "models"
KOKORO_MODEL_PATH = MODELS_DIR / "kokoro-v1.0.onnx"
KOKORO_VOICES_PATH = MODELS_DIR / "voices-v1.0.bin"
PIPER_MODELS_DIR = MODELS_DIR / "piper"

RATE_PATTERN = re.compile(r"^[+-]?\d+%$")
PITCH_PATTERN = re.compile(r"^[+-]?\d+Hz$")
EDGE_VOICE_CACHE: set[str] = set()

_KOKORO_INSTANCE: Any = None
_PIPER_CACHE: dict[str, Any] = {}

KOKORO_VOICE_CATALOG: dict[str, tuple[str, str, str, str]] = {
    "af_heart": ("Heart", "en-US", "English (United States)", "Female"),
    "af_bella": ("Bella", "en-US", "English (United States)", "Female"),
    "af_sarah": ("Sarah", "en-US", "English (United States)", "Female"),
    "af_sky": ("Sky", "en-US", "English (United States)", "Female"),
    "af_nicole": ("Nicole", "en-US", "English (United States)", "Female"),
    "af_nova": ("Nova", "en-US", "English (United States)", "Female"),
    "af_alloy": ("Alloy", "en-US", "English (United States)", "Female"),
    "af_aoede": ("Aoede", "en-US", "English (United States)", "Female"),
    "af_jessica": ("Jessica", "en-US", "English (United States)", "Female"),
    "af_kore": ("Kore", "en-US", "English (United States)", "Female"),
    "af_river": ("River", "en-US", "English (United States)", "Female"),
    "am_adam": ("Adam", "en-US", "English (United States)", "Male"),
    "am_michael": ("Michael", "en-US", "English (United States)", "Male"),
    "am_echo": ("Echo", "en-US", "English (United States)", "Male"),
    "am_eric": ("Eric", "en-US", "English (United States)", "Male"),
    "am_fenrir": ("Fenrir", "en-US", "English (United States)", "Male"),
    "am_liam": ("Liam", "en-US", "English (United States)", "Male"),
    "am_onyx": ("Onyx", "en-US", "English (United States)", "Male"),
    "am_puck": ("Puck", "en-US", "English (United States)", "Male"),
    "am_santa": ("Santa", "en-US", "English (United States)", "Male"),
    "bf_emma": ("Emma", "en-GB", "English (United Kingdom)", "Female"),
    "bf_alice": ("Alice", "en-GB", "English (United Kingdom)", "Female"),
    "bf_isabella": ("Isabella", "en-GB", "English (United Kingdom)", "Female"),
    "bf_lily": ("Lily", "en-GB", "English (United Kingdom)", "Female"),
    "bm_george": ("George", "en-GB", "English (United Kingdom)", "Male"),
    "bm_daniel": ("Daniel", "en-GB", "English (United Kingdom)", "Male"),
    "bm_fable": ("Fable", "en-GB", "English (United Kingdom)", "Male"),
    "bm_lewis": ("Lewis", "en-GB", "English (United Kingdom)", "Male"),
    "hf_alpha": ("Alpha", "hi-IN", "Hindi (India)", "Female"),
    "hf_beta": ("Beta", "hi-IN", "Hindi (India)", "Female"),
    "hm_omega": ("Omega", "hi-IN", "Hindi (India)", "Male"),
    "hm_psi": ("Psi", "hi-IN", "Hindi (India)", "Male"),
}

PIPER_SPEAKER_GENDERS: dict[str, str] = {
    "rohan": "Male",
    "pratham": "Male",
    "priyamvada": "Female",
}

KOKORO_LANG_MAP: dict[str, str] = {
    "en-US": "en-us",
    "en-GB": "en-gb",
    "hi-IN": "hi",
    "es-ES": "es",
    "fr-FR": "fr-fr",
    "it-IT": "it",
    "ja-JP": "ja",
    "pt-BR": "pt-br",
    "zh-CN": "cmn",
}

KOKORO_PREFIX_LOCALES: dict[str, tuple[str, str]] = {
    "a": ("en-US", "English (United States)"),
    "b": ("en-GB", "English (United Kingdom)"),
    "e": ("es-ES", "Spanish (Spain)"),
    "f": ("fr-FR", "French (France)"),
    "h": ("hi-IN", "Hindi (India)"),
    "i": ("it-IT", "Italian (Italy)"),
    "j": ("ja-JP", "Japanese (Japan)"),
    "p": ("pt-BR", "Portuguese (Brazil)"),
    "z": ("zh-CN", "Chinese (Mandarin)"),
}


class TTSRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=20000)
    voice: str = Field(..., min_length=1)
    rate: str = "+0%"
    pitch: str = "+0Hz"
    provider: Provider = "edge"

    @field_validator("text")
    @classmethod
    def validate_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Text must not be empty.")
        return cleaned

    @field_validator("voice")
    @classmethod
    def validate_voice(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Voice ID must not be empty.")
        return cleaned

    @field_validator("rate")
    @classmethod
    def validate_rate(cls, value: str) -> str:
        cleaned = value.strip()
        if not RATE_PATTERN.match(cleaned):
            raise ValueError("Rate must be formatted like '+0%', '-20%', or '+30%'.")
        if not cleaned.startswith(("+", "-")):
            cleaned = f"+{cleaned}"
        return cleaned

    @field_validator("pitch")
    @classmethod
    def validate_pitch(cls, value: str) -> str:
        cleaned = value.strip()
        if not PITCH_PATTERN.match(cleaned):
            raise ValueError("Pitch must be formatted like '+0Hz', '-10Hz', or '+15Hz'.")
        if not cleaned.startswith(("+", "-")):
            cleaned = f"+{cleaned}"
        return cleaned


class VoiceOption(BaseModel):
    id: str
    label: str
    locale: str
    gender: str
    name: str
    provider: Provider = "edge"


def parse_rate_to_speed(rate: str) -> float:
    percent = int(rate.rstrip("%"))
    return max(0.5, min(2.0, 1.0 + percent / 100.0))


def format_voice_name(short_name: str) -> str:
    parts = short_name.split("-", 2)
    raw = parts[2] if len(parts) == 3 else short_name
    if raw.endswith("Neural"):
        raw = raw[:-6]
    spaced = re.sub(r"(?<!^)(?=[A-Z])", " ", raw)
    return spaced.strip() or short_name


def format_edge_voice_entry(raw_voice: dict) -> VoiceOption:
    short_name = raw_voice["ShortName"]
    locale = raw_voice["Locale"]
    gender = raw_voice["Gender"]
    locale_name = raw_voice.get("LocaleName") or locale
    name = format_voice_name(short_name)
    label = f"{name} — {locale_name} ({gender})"
    return VoiceOption(
        id=short_name,
        label=label,
        locale=locale,
        gender=gender,
        name=name,
        provider="edge",
    )


def get_kokoro_engine() -> Any:
    global _KOKORO_INSTANCE
    if _KOKORO_INSTANCE is not None:
        return _KOKORO_INSTANCE
    if Kokoro is None or np is None:
        return None
    if not (KOKORO_MODEL_PATH.is_file() and KOKORO_VOICES_PATH.is_file()):
        return None
    _KOKORO_INSTANCE = Kokoro(str(KOKORO_MODEL_PATH), str(KOKORO_VOICES_PATH))
    return _KOKORO_INSTANCE


def format_kokoro_voice_entry(voice_id: str) -> VoiceOption:
    if voice_id in KOKORO_VOICE_CATALOG:
        name, locale, locale_name, gender = KOKORO_VOICE_CATALOG[voice_id]
    else:
        prefix = voice_id[0].lower() if voice_id else "a"
        gender_char = voice_id[1].lower() if len(voice_id) > 1 else "f"
        locale, locale_name = KOKORO_PREFIX_LOCALES.get(
            prefix, ("en-US", "English (United States)")
        )
        gender = "Male" if gender_char == "m" else "Female"
        raw_name = voice_id.split("_", 1)[1] if "_" in voice_id else voice_id
        name = raw_name.replace("_", " ").title()
    return VoiceOption(
        id=voice_id,
        label=f"{name} — {locale_name} ({gender})",
        locale=locale,
        gender=gender,
        name=name,
        provider="kokoro",
    )


def list_kokoro_voices() -> list[VoiceOption]:
    engine = get_kokoro_engine()
    if engine is None:
        return []
    if hasattr(engine, "get_voices"):
        voice_ids = list(engine.get_voices())
    else:
        voice_ids = list(KOKORO_VOICE_CATALOG.keys())
    return [format_kokoro_voice_entry(voice_id) for voice_id in voice_ids]


def discover_piper_models() -> dict[str, tuple[Path, VoiceOption]]:
    discovered: dict[str, tuple[Path, VoiceOption]] = {}
    if not PIPER_MODELS_DIR.is_dir():
        return discovered

    for onnx_path in sorted(PIPER_MODELS_DIR.glob("*.onnx")):
        config_path = Path(f"{onnx_path}.json")
        if not config_path.is_file():
            continue

        voice_id = onnx_path.stem
        locale = "en-US"
        locale_name = "English (United States)"
        gender = "Neutral"
        display_name = voice_id.replace("_", " ").replace("-", " ").title()

        try:
            config_data = json.loads(config_path.read_text(encoding="utf-8"))
            lang_info = config_data.get("language") or {}
            raw_code = lang_info.get("code") or ""
            if raw_code:
                locale = raw_code.replace("_", "-")
            lang_en = lang_info.get("name_english") or ""
            country_en = lang_info.get("country_english") or ""
            if lang_en and country_en:
                locale_name = f"{lang_en} ({country_en})"
            elif lang_en:
                locale_name = lang_en
            else:
                locale_name = locale

            dataset = config_data.get("dataset") or ""
            parts = voice_id.split("-")
            if len(parts) >= 2:
                speaker_key = (dataset or parts[1]).strip().lower()
                speaker_name = (dataset or parts[1]).replace("_", " ").title()
                quality = parts[2].title() if len(parts) >= 3 else ""
                display_name = f"{speaker_name} ({quality})".strip() if quality else speaker_name
                raw_gender = config_data.get("gender")
                if isinstance(raw_gender, str) and raw_gender.strip():
                    gender = raw_gender.strip().title()
                elif speaker_key in PIPER_SPEAKER_GENDERS:
                    gender = PIPER_SPEAKER_GENDERS[speaker_key]
        except (OSError, ValueError, TypeError):
            pass

        option = VoiceOption(
            id=voice_id,
            label=f"{display_name} — {locale_name} ({gender})",
            locale=locale,
            gender=gender,
            name=display_name,
            provider="piper",
        )
        discovered[voice_id] = (onnx_path, option)

    return discovered


def list_piper_voices() -> list[VoiceOption]:
    if PiperVoice is None:
        return []
    return [entry[1] for entry in discover_piper_models().values()]


async def fetch_edge_voices() -> list[dict]:
    try:
        voices = await edge_tts.list_voices()
    except (aiohttp.ClientError, TimeoutError, EdgeTTSException) as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Unable to fetch voices from speech service: {exc}",
        ) from exc

    EDGE_VOICE_CACHE.clear()
    for voice in voices:
        short_name = voice.get("ShortName")
        if short_name:
            EDGE_VOICE_CACHE.add(short_name)
    return voices


async def ensure_valid_edge_voice(voice_id: str) -> None:
    if not EDGE_VOICE_CACHE:
        await fetch_edge_voices()
    if voice_id not in EDGE_VOICE_CACHE:
        await fetch_edge_voices()
        if voice_id not in EDGE_VOICE_CACHE:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid voice ID '{voice_id}'. Select a supported neural voice.",
            )


def encode_float_pcm_to_wav(samples: Any, sample_rate: int) -> bytes:
    clipped = np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0)
    pcm_int16 = (clipped * 32767.0).astype(np.int16)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(int(sample_rate))
        wav_file.writeframes(pcm_int16.tobytes())
    return buffer.getvalue()


def synthesize_kokoro_wav(text: str, voice_id: str, rate: str) -> bytes:
    engine = get_kokoro_engine()
    if engine is None:
        raise HTTPException(
            status_code=503,
            detail="Kokoro engine is unavailable. Install kokoro-onnx and run backend/download_models.py.",
        )

    available = set(engine.get_voices()) if hasattr(engine, "get_voices") else set(KOKORO_VOICE_CATALOG.keys())
    if voice_id not in available:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid Kokoro voice ID '{voice_id}'.",
        )

    speed = parse_rate_to_speed(rate)
    voice_meta = format_kokoro_voice_entry(voice_id)
    kokoro_lang = KOKORO_LANG_MAP.get(voice_meta.locale, "en-us")

    try:
        samples, sample_rate = engine.create(
            text,
            voice=voice_id,
            speed=speed,
            lang=kokoro_lang,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Kokoro synthesis failed: {exc}") from exc

    if samples is None or len(samples) == 0:
        raise HTTPException(status_code=422, detail="Kokoro produced no audio for the given text.")

    return encode_float_pcm_to_wav(samples, int(sample_rate))


def synthesize_piper_wav(text: str, voice_id: str, rate: str) -> bytes:
    if PiperVoice is None:
        raise HTTPException(
            status_code=503,
            detail="Piper engine is unavailable. Install piper-tts to enable Piper voices.",
        )

    models = discover_piper_models()
    if voice_id not in models:
        raise HTTPException(
            status_code=400,
            detail=f"Piper voice model '{voice_id}' was not found in backend/models/piper/.",
        )

    onnx_path, _ = models[voice_id]
    voice_instance = _PIPER_CACHE.get(voice_id)
    if voice_instance is None:
        voice_instance = PiperVoice.load(str(onnx_path))
        _PIPER_CACHE[voice_id] = voice_instance

    speed = parse_rate_to_speed(rate)
    length_scale = 1.0 / speed
    buffer = io.BytesIO()

    try:
        with wave.open(buffer, "wb") as wav_file:
            params = inspect.signature(voice_instance.synthesize_wav).parameters
            if SynthesisConfig is not None and "syn_config" in params:
                syn_config = SynthesisConfig(length_scale=length_scale)
                voice_instance.synthesize_wav(text, wav_file, syn_config=syn_config)
            elif "length_scale" in params:
                voice_instance.synthesize_wav(text, wav_file, length_scale=length_scale)
            else:
                voice_instance.synthesize_wav(text, wav_file)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Piper synthesis failed: {exc}") from exc

    wav_bytes = buffer.getvalue()
    if len(wav_bytes) <= 44:
        raise HTTPException(status_code=422, detail="Piper produced no audio for the given text.")
    return wav_bytes


def handle_edge_tts_exception(exc: Exception) -> HTTPException:
    if isinstance(exc, UnexpectedResponse):
        message = str(exc)
        if "429" in message or "rate" in message.lower():
            return HTTPException(
                status_code=429,
                detail="Speech service rate limit reached. Please wait a moment and try again.",
            )
        return HTTPException(
            status_code=502,
            detail=f"Speech service returned an unexpected response: {message}",
        )
    if isinstance(exc, NoAudioReceived):
        return HTTPException(
            status_code=422,
            detail="No audio was generated for the provided text and voice. Try adjusting the text or selecting another voice.",
        )
    if isinstance(exc, ValueError):
        return HTTPException(status_code=400, detail=str(exc))
    if isinstance(exc, (aiohttp.ClientError, TimeoutError, EdgeTTSException)):
        return HTTPException(
            status_code=502,
            detail=f"Speech synthesis connection error: {exc}",
        )
    return HTTPException(status_code=500, detail=f"Speech synthesis failed: {exc}")


@app.get("/api/health")
async def health_check() -> dict[str, Any]:
    return {
        "status": "ok",
        "providers": {
            "edge": True,
            "kokoro": get_kokoro_engine() is not None,
            "piper": len(list_piper_voices()) > 0,
        },
    }


@app.get("/api/voices", response_model=list[VoiceOption])
async def get_voices(
    lang: Optional[str] = Query(default=None),
    gender: Optional[str] = Query(default=None),
    provider: Optional[Provider] = Query(default=None),
) -> list[VoiceOption]:
    merged: list[VoiceOption] = []

    if provider in (None, "edge"):
        raw_edge_voices = await fetch_edge_voices()
        for raw_voice in raw_edge_voices:
            merged.append(format_edge_voice_entry(raw_voice))

    if provider in (None, "kokoro"):
        merged.extend(list_kokoro_voices())

    if provider in (None, "piper"):
        merged.extend(list_piper_voices())

    lang_filter = lang.strip().lower() if lang else None
    gender_filter = gender.strip().lower() if gender else None

    results: list[VoiceOption] = []
    for option in merged:
        if lang_filter:
            if lang_filter == "multilingual":
                if "multilingual" not in option.id.lower():
                    continue
            elif not option.locale.lower().startswith(lang_filter):
                continue
        if gender_filter and option.gender.lower() != gender_filter:
            continue
        results.append(option)

    results.sort(key=lambda item: (item.locale.lower(), item.name.lower(), item.provider))
    return results


@app.post("/api/tts")
async def synthesize_tts(payload: TTSRequest) -> Response:
    if payload.provider == "kokoro":
        wav_bytes = await asyncio.to_thread(
            synthesize_kokoro_wav,
            payload.text,
            payload.voice,
            payload.rate,
        )
        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={
                "Content-Disposition": 'inline; filename="voiceover.wav"',
                "Cache-Control": "no-store",
            },
        )

    if payload.provider == "piper":
        wav_bytes = await asyncio.to_thread(
            synthesize_piper_wav,
            payload.text,
            payload.voice,
            payload.rate,
        )
        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={
                "Content-Disposition": 'inline; filename="voiceover.wav"',
                "Cache-Control": "no-store",
            },
        )

    await ensure_valid_edge_voice(payload.voice)

    communicate = edge_tts.Communicate(
        text=payload.text,
        voice=payload.voice,
        rate=payload.rate,
        pitch=payload.pitch,
    )
    stream = communicate.stream()

    first_audio_chunk: Optional[bytes] = None
    try:
        async for chunk in stream:
            if chunk["type"] == "audio" and chunk.get("data"):
                first_audio_chunk = chunk["data"]
                break
    except Exception as exc:
        raise handle_edge_tts_exception(exc) from exc

    if first_audio_chunk is None:
        raise HTTPException(
            status_code=422,
            detail="No audio was produced for the given input.",
        )

    async def audio_generator() -> AsyncIterator[bytes]:
        yield first_audio_chunk
        async for chunk in stream:
            if chunk["type"] == "audio" and chunk.get("data"):
                yield chunk["data"]

    return StreamingResponse(
        audio_generator(),
        media_type="audio/mpeg",
        headers={
            "Content-Disposition": 'inline; filename="voiceover.mp3"',
            "Cache-Control": "no-store",
        },
    )


@app.post("/api/srt")
async def synthesize_srt(payload: TTSRequest) -> Response:
    if payload.provider != "edge":
        raise HTTPException(
            status_code=400,
            detail="SRT subtitle export is only supported for Edge neural voices.",
        )

    await ensure_valid_edge_voice(payload.voice)

    communicate = edge_tts.Communicate(
        text=payload.text,
        voice=payload.voice,
        rate=payload.rate,
        pitch=payload.pitch,
    )
    submaker = edge_tts.SubMaker()
    has_audio = False

    try:
        async for chunk in communicate.stream():
            chunk_type = chunk["type"]
            if chunk_type == "audio" and chunk.get("data"):
                has_audio = True
            elif chunk_type in ("WordBoundary", "SentenceBoundary"):
                submaker.feed(chunk)
    except Exception as exc:
        raise handle_edge_tts_exception(exc) from exc

    srt_content = submaker.get_srt()
    if not has_audio or not srt_content.strip():
        raise HTTPException(
            status_code=422,
            detail="Unable to generate subtitles for the provided text and voice.",
        )

    return Response(
        content=srt_content,
        media_type="application/x-subrip; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="voiceover.srt"',
            "Cache-Control": "no-store",
        },
    )

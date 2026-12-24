"""Gemini API client setup, usage tracking, and Cloud TTS helpers."""

import os
from pathlib import Path
from typing import Any

from dotenv import dotenv_values, load_dotenv
from fastapi import HTTPException
from google import genai

from backend.prompts import TTS_MODEL

load_dotenv()
ROOT_DIR = Path(__file__).resolve().parent.parent


def load_api_key() -> str:
    """Resolve Gemini API key from environment variables or local .env file."""
    for name in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "gemini_api_key", "google_api_key"):
        val = os.getenv(name)
        if val:
            return val.strip().strip('"').strip("'")

    env_path = ROOT_DIR / ".env"
    if env_path.exists():
        for k, v in dotenv_values(env_path).items():
            if k.strip().strip('"').strip("'").upper() in {"GEMINI_API_KEY", "GOOGLE_API_KEY"} and v:
                return v.strip().strip('"').strip("'")

    raise HTTPException(status_code=500, detail="Server is missing GEMINI_API_KEY.")


def get_client(api_version: str | None = None) -> genai.Client:
    """Create a Gemini client, optionally targeting v1beta (required for TTS)."""
    api_key = load_api_key()
    if api_version:
        return genai.Client(api_key=api_key, http_options={"api_version": api_version})
    return genai.Client(api_key=api_key)


def extract_usage(interaction: Any, fallback_in: int, fallback_out: int) -> dict[str, int]:
    """Extract token counts safely with fallback estimates."""
    usage = getattr(interaction, "usage", None) or getattr(interaction, "usage_metadata", None)
    if usage is None:
        return {"input_tokens": fallback_in, "output_tokens": fallback_out}
    in_tok = getattr(usage, "input_tokens", None) or getattr(usage, "prompt_token_count", None) or fallback_in
    out_tok = getattr(usage, "output_tokens", None) or getattr(usage, "candidates_token_count", None) or fallback_out
    return {"input_tokens": int(in_tok), "output_tokens": int(out_tok)}


def synthesize_gemini_speech(reply_text: str) -> tuple[str | None, str | None]:
    """Generate spoken WAV audio via Gemini Cloud TTS (v1beta)."""
    if not reply_text:
        return None, None
    try:
        tts_client = get_client(api_version="v1beta")
        tts_interaction = tts_client.interactions.create(
            model=TTS_MODEL,
            input=reply_text,
            response_modalities=["audio"],
            generation_config={"speech_config": [{"voice": "achernar", "language": "en-US"}]},
        )
        out_audio = getattr(tts_interaction, "output_audio", None)
        if out_audio and getattr(out_audio, "data", None):
            return out_audio.data, getattr(out_audio, "mime_type", None) or "audio/wav"
    except Exception as exc:
        print(f"Gemini TTS warning: {exc}")
    return None, None

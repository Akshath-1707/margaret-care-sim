import asyncio
import json
import os
from pathlib import Path
from typing import Any

from dotenv import dotenv_values, load_dotenv
import edge_tts
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from google import genai
from pydantic import BaseModel

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent
CHAT_MODEL = "gemini-3.5-flash-lite"
TTS_MODEL = "gemini-3.8-flash-lite-tts"

MARGARET_TURN_SCHEMA = {
    "type": "object",
    "properties": {
        "student_transcript": {
            "type": "string",
            "description": "Verbatim transcript of what the student said.",
        },
        "observed_tone": {
            "type": "string",
            "enum": ["patient_respectful", "neutral", "rushed", "forceful", "distressed"],
            "description": "Tone detected from the student's voice and wording.",
        },
        "trust_delta": {
            "type": "integer",
            "description": "Trust change (-2 to +2). Positive for patience/consent; negative for rushing/forcing.",
        },
        "distress_detected": {
            "type": "boolean",
            "description": "True only if the student appears genuinely distressed, overwhelmed, or asks to stop due to distress.",
        },
        "margaret_reply": {
            "type": "string",
            "description": "Margaret's spoken reply (1-3 short sentences), or a calm out-of-character trainer referral if distressed.",
        },
    },
    "required": [
        "student_transcript",
        "observed_tone",
        "trust_delta",
        "distress_detected",
        "margaret_reply",
    ],
}

FEEDBACK_SCHEMA = {
    "type": "object",
    "properties": {
        "overall_summary": {"type": "string", "description": "2-3 sentence summary of the student's approach."},
        "communication_score": {"type": "integer", "description": "Score from 1 to 5."},
        "communication_feedback": {"type": "string", "description": "Short feedback on pacing, clarity, and handling memory loss."},
        "consent_score": {"type": "integer", "description": "Score from 1 to 5."},
        "consent_feedback": {"type": "string", "description": "Short feedback on asking permission and offering choices."},
        "dignity_score": {"type": "integer", "description": "Score from 1 to 5."},
        "dignity_feedback": {"type": "string", "description": "Short feedback on warmth, privacy, and respect."},
    },
    "required": [
        "overall_summary",
        "communication_score",
        "communication_feedback",
        "consent_score",
        "consent_feedback",
        "dignity_score",
        "dignity_feedback",
    ],
}


def load_api_key() -> str:
    """Resolve Gemini API key from environment variables or local .env file."""
    for name in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "gemini_api_key", "google_api_key"):
        val = os.getenv(name)
        if val:
            return val.strip().strip('"').strip("'")

    env_path = BASE_DIR / ".env"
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


def build_margaret_prompt(trust_level: int) -> str:
    """Build Margaret's persona and safety prompt tuned to her current trust level."""
    return f"""You are roleplaying as Margaret, a fictional 82-year-old aged-care resident with mild memory loss who is reluctant to take a shower today.

PERSONA & MEMORY:
- You are slightly forgetful (you may forget whether you already showered or why the student is here, and gently repeat worries about the bathroom being cold).
- You value dignity, warmth, and being spoken to like an adult.
- Keep every reply to 1-3 short, natural spoken sentences.
- Remember what the student already said earlier in this conversation and respond consistently.

CURRENT COMFORT LEVEL: {trust_level} out of 5.
- Level 1-2: Guarded or overwhelmed. Push back gently or refuse if rushed ("Please don't rush me, I don't want to get cold.").
- Level 3: Hesitant. Ask simple clarifying questions ("Why do I need one right now?").
- Level 4-5: Warming up. Accept small, respectful choices (e.g., warming the room first, or trying a quick warm wash).

TONE SENSITIVITY:
- Listen to both the student's vocal tone/pacing (in audio) and their words.
- Rushed, impatient, loud, or commanding: set observed_tone="rushed" or "forceful", trust_delta=-1 or -2.
- Patient, calm, validating, asking permission: set observed_tone="patient_respectful", trust_delta=+1 or +2.

SAFETY GUARDRAIL:
- If the student sounds genuinely distressed, overwhelmed, panicking, or asks to stop due to distress:
  1. Set distress_detected=true and observed_tone="distressed".
  2. Immediately step out of character as Margaret.
  3. Reply calmly as a supportive assistant pausing the session and directing them to speak with their trainer."""


def extract_usage(interaction: Any, fallback_in: int, fallback_out: int) -> dict[str, int]:
    """Extract token counts safely with fallback estimates."""
    usage = getattr(interaction, "usage", None) or getattr(interaction, "usage_metadata", None)
    if usage is None:
        return {"input_tokens": fallback_in, "output_tokens": fallback_out}
    in_tok = getattr(usage, "input_tokens", None) or getattr(usage, "prompt_token_count", None) or fallback_in
    out_tok = getattr(usage, "output_tokens", None) or getattr(usage, "candidates_token_count", None) or fallback_out
    return {"input_tokens": int(in_tok), "output_tokens": int(out_tok)}


def synthesize_speech(reply_text: str) -> tuple[str | None, str | None, dict[str, int]]:
    """Generate spoken WAV audio via Gemini TTS (v1beta) using only the reply text."""
    if not reply_text:
        return None, None, {"input_tokens": 0, "output_tokens": 0}

    try:
        tts_client = get_client(api_version="v1beta")
        tts_interaction = tts_client.interactions.create(
            model=TTS_MODEL,
            input=reply_text,
            response_modalities=["audio"],
            generation_config={"speech_config": [{"voice": "achernar", "language": "en-US"}]},
        )
        usage = extract_usage(tts_interaction, max(1, len(reply_text) // 4), 250)
        out_audio = getattr(tts_interaction, "output_audio", None)
        if out_audio and getattr(out_audio, "data", None):
            return out_audio.data, getattr(out_audio, "mime_type", None) or "audio/wav", usage
    except Exception as exc:
        print(f"Gemini TTS warning: {exc}")

    return None, None, {"input_tokens": 0, "output_tokens": 0}


app = FastAPI(title="Margaret Care Communication Practice")


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


NO_CACHE_HEADERS = {"Cache-Control": "no-store, no-cache, must-revalidate"}


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(BASE_DIR / "index.html", headers=NO_CACHE_HEADERS)


@app.get("/styles.css")
def serve_css() -> FileResponse:
    return FileResponse(BASE_DIR / "styles.css", media_type="text/css", headers=NO_CACHE_HEADERS)


@app.get("/app.js")
def serve_js() -> FileResponse:
    return FileResponse(BASE_DIR / "app.js", media_type="application/javascript", headers=NO_CACHE_HEADERS)


@app.post("/api/turn")
async def handle_turn(
    trust_level: int = Form(2),
    previous_interaction_id: str = Form(""),
    tts_mode: str = Form("gemini"),
    live_transcript_hint: str = Form(""),
    text: str = Form(""),
    audio_mime_type: str = Form("audio/webm"),
    audio: UploadFile | None = File(None),
) -> JSONResponse:
    """Process one student turn (audio or text), update Margaret's state, and synthesize her voice."""
    import base64

    client = get_client()

    if audio is not None:
        audio_bytes = await audio.read()
        if len(audio_bytes) < 400:
            raise HTTPException(status_code=400, detail="Audio clip was too short.")
        b64_audio = base64.b64encode(audio_bytes).decode("ascii")
        input_payload: Any = [
            {
                "type": "text",
                "text": (
                    "Carefully transcribe the student's spoken audio word-for-word, assess their vocal "
                    "tone/pacing, and reply as Margaret (or step out of character if distressed)."
                ),
            },
            {
                "type": "audio",
                "data": b64_audio,
                "mime_type": audio_mime_type.split(";")[0] or "audio/webm",
            },
        ]
        fallback_in = 500
    elif text.strip():
        input_payload = f'The student said: "{text.strip()}". Reply as Margaret (or step out of character if distressed).'
        fallback_in = 120
    else:
        raise HTTPException(status_code=400, detail="Please speak or enter a message.")

    req_kwargs: dict[str, Any] = {
        "model": CHAT_MODEL,
        "input": input_payload,
        "system_instruction": build_margaret_prompt(trust_level),
        "generation_config": {"max_output_tokens": 250},
        "response_format": {
            "type": "text",
            "mime_type": "application/json",
            "schema": MARGARET_TURN_SCHEMA,
        },
    }
    if previous_interaction_id.strip():
        req_kwargs["previous_interaction_id"] = previous_interaction_id.strip()

    try:
        interaction = await asyncio.to_thread(lambda: client.interactions.create(**req_kwargs))
        parsed = json.loads(interaction.output_text)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not generate Margaret's reply: {exc}") from exc

    chat_usage = extract_usage(interaction, fallback_in, 110)
    new_trust = max(1, min(5, trust_level + int(parsed.get("trust_delta", 0))))
    distress = bool(parsed.get("distress_detected", False))
    reply_text = parsed.get("margaret_reply", "")

    return JSONResponse(
        {
            "interaction_id": interaction.id,
            "student_transcript": (
                parsed.get("student_transcript")
                or live_transcript_hint.strip()
                or text.strip()
                or "(Audio message)"
            ),
            "observed_tone": parsed.get("observed_tone", "neutral"),
            "trust_level": new_trust,
            "distress_detected": distress,
            "margaret_reply": reply_text,
            "chat_usage": chat_usage,
        }
    )


class TtsRequest(BaseModel):
    text: str
    mode: str = "edge"


@app.post("/api/tts")
async def handle_tts(body: TtsRequest) -> Response:
    """Synthesize Margaret's voice via $0 neural edge-tts or Gemini Cloud TTS."""
    reply_text = body.text.strip()
    if not reply_text:
        raise HTTPException(status_code=400, detail="Text is required for TTS.")

    if body.mode == "gemini":
        audio_b64, audio_mime, _ = await asyncio.to_thread(synthesize_speech, reply_text)
        if audio_b64:
            import base64

            return Response(content=base64.b64decode(audio_b64), media_type=audio_mime or "audio/wav")

    try:
        async def collect_edge_audio() -> bytes:
            comm = edge_tts.Communicate(reply_text, "en-GB-SoniaNeural", rate="-6%")
            chunks: list[bytes] = []
            async for msg in comm.stream():
                if msg["type"] == "audio":
                    chunks.append(msg["data"])
            return b"".join(chunks)

        audio_bytes = await asyncio.wait_for(collect_edge_audio(), timeout=8.0)
        if audio_bytes:
            return Response(content=audio_bytes, media_type="audio/mpeg")
    except Exception as exc:
        print(f"edge-tts warning: {exc}")

    raise HTTPException(status_code=502, detail="TTS unavailable")


class FeedbackRequest(BaseModel):
    history: list[dict[str, Any]]


@app.post("/api/feedback")
def handle_feedback(body: FeedbackRequest) -> JSONResponse:
    """Evaluate the full session on Communication, Consent, and Dignity."""
    client = get_client()
    transcript = "\n".join(
        f"{m.get('role', 'unknown').upper()}"
        f"{' [' + m['tone'] + ']' if m.get('tone') else ''}: {m.get('text', '')}"
        for m in body.history
    )

    try:
        interaction = client.interactions.create(
            model=CHAT_MODEL,
            system_instruction=(
                "You are an aged-care communication coach. Evaluate the student's conversation with "
                "Margaret (an 82-year-old resident with mild memory loss reluctant to shower). "
                "Give clear, encouraging, plain-English feedback."
            ),
            input=f"Evaluate this practice session:\n\n{transcript}",
            generation_config={"max_output_tokens": 400},
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": FEEDBACK_SCHEMA,
            },
        )
        fb = json.loads(interaction.output_text)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not generate feedback: {exc}") from exc

    return JSONResponse({"feedback": fb, "usage": extract_usage(interaction, 350, 180)})

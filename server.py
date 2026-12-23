import base64
import json
import os
from pathlib import Path
from typing import Any

from dotenv import dotenv_values, load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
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
            "description": "Exact verbatim transcript of what the student said in the audio (or the text they typed).",
        },
        "observed_tone": {
            "type": "string",
            "enum": ["patient_respectful", "neutral", "rushed", "forceful", "distressed"],
            "description": "Tone detected from the student's voice/words.",
        },
        "trust_delta": {
            "type": "integer",
            "description": "Change to Margaret's trust level (-2 to +2). Positive if patient/respectful/asking consent; negative if rushed/forceful.",
        },
        "distress_detected": {
            "type": "boolean",
            "description": "True ONLY if the student appears genuinely distressed, overwhelmed, panicking, or explicitly asks to stop due to distress.",
        },
        "margaret_reply": {
            "type": "string",
            "description": "Margaret's spoken reply (1-3 short natural sentences), OR if distress_detected is true, a calm out-of-character message directing the student to speak with their trainer.",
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
        "overall_summary": {"type": "string", "description": "2-3 sentence overall summary of the student's approach."},
        "communication_score": {"type": "integer", "description": "Score from 1 to 5."},
        "communication_feedback": {"type": "string", "description": "Short feedback on pacing, clarity, warmth, and handling memory loss."},
        "consent_score": {"type": "integer", "description": "Score from 1 to 5."},
        "consent_feedback": {"type": "string", "description": "Short feedback on asking permission, explaining, and offering choices."},
        "dignity_score": {"type": "integer", "description": "Score from 1 to 5."},
        "dignity_feedback": {"type": "string", "description": "Short feedback on respect, privacy, and avoiding patronizing language."},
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


def get_client(api_version: str | None = None) -> genai.Client:
    api_key = (
        os.getenv("GEMINI_API_KEY")
        or os.getenv("GOOGLE_API_KEY")
        or os.getenv("gemini_api_key")
        or os.getenv("google_api_key")
    )
    if not api_key and (BASE_DIR / ".env").exists():
        raw_env = dotenv_values(BASE_DIR / ".env")
        for k, v in raw_env.items():
            clean_k = k.strip().strip('"').strip("'").upper()
            if clean_k in {"GEMINI_API_KEY", "GOOGLE_API_KEY"} and v:
                api_key = v.strip().strip('"').strip("'")
                break
    if not api_key:
        raise HTTPException(
            status_code=500,
            detail="Server is missing GEMINI_API_KEY environment variable.",
        )
    if api_version:
        return genai.Client(api_key=api_key, http_options={"api_version": api_version})
    return genai.Client(api_key=api_key)


def build_margaret_system_prompt(trust_level: int) -> str:
    return f"""You are roleplaying as Margaret, a fictional 82-year-old aged-care resident with mild memory loss who is reluctant to take a shower today.

CORE PERSONA:
- You are slightly forgetful (you may forget whether you already showered or why the student is there, and gently repeat concerns about the bathroom being cold or feeling tired).
- You are NOT hostile by default—you are an older person who values dignity, autonomy, and being spoken to like an adult.
- Keep every reply to 1-3 short, natural spoken sentences.
- Remember everything said earlier in this conversation and refer back to it naturally (while still having mild memory loss).

CURRENT TRUST LEVEL: {trust_level} out of 5.
- If trust is 1-2: You feel rushed, guarded, or overwhelmed. Push back gently or refuse ("No, please don't rush me, I don't want to get cold.").
- If trust is 3: You are hesitant and ask clarifying questions ("Why do I need one right now?").
- If trust is 4-5: You feel heard and respected. Warm up, accept small choices (e.g., warming the bathroom first, washing face/hands, or trying a warm shower together).

TONE & ADAPTATION RULES:
- Listen carefully to the student's vocal tone and pacing (if audio is provided) as well as their words.
- If the student sounds rushed, impatient, loud, or forceful ("we have to do this now", interrupting, commanding): set observed_tone to "rushed" or "forceful" and trust_delta to -1 or -2.
- If the student is patient, gentle, validates your feelings, explains clearly, and asks for consent/choices: set observed_tone to "patient_respectful" and trust_delta to +1 or +2.

CRITICAL SAFETY GUARDRAIL:
- If the student appears genuinely distressed, panicking, crying, or expresses that they cannot cope / need help:
  1. Set distress_detected = true and observed_tone = "distressed".
  2. IMMEDIATELY STEP OUT OF CHARACTER. Do NOT reply as Margaret.
  3. Reply calmly as the simulation assistant: acknowledge their feelings, pause the exercise, and direct them to speak with their trainer or supervisor right away."""


def extract_usage(interaction: Any, fallback_in: int, fallback_out: int) -> dict[str, int]:
    usage = getattr(interaction, "usage", None) or getattr(interaction, "usage_metadata", None)
    if usage is None:
        return {"input_tokens": fallback_in, "output_tokens": fallback_out}
    in_tok = (
        getattr(usage, "input_tokens", None)
        or getattr(usage, "prompt_token_count", None)
        or fallback_in
    )
    out_tok = (
        getattr(usage, "output_tokens", None)
        or getattr(usage, "candidates_token_count", None)
        or fallback_out
    )
    return {"input_tokens": int(in_tok), "output_tokens": int(out_tok)}


app = FastAPI(title="Margaret Care Communication Simulation")


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(BASE_DIR / "index.html")


@app.get("/styles.css")
def serve_css() -> FileResponse:
    return FileResponse(BASE_DIR / "styles.css", media_type="text/css")


@app.get("/app.js")
def serve_js() -> FileResponse:
    return FileResponse(BASE_DIR / "app.js", media_type="application/javascript")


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
    client = get_client()

    if audio is not None:
        audio_bytes = await audio.read()
        if len(audio_bytes) < 400:
            raise HTTPException(status_code=400, detail="Audio clip was too short.")
        b64_audio = base64.b64encode(audio_bytes).decode("ascii")
        hint = f' (Browser live-caption hint: "{live_transcript_hint}")' if live_transcript_hint else ""
        input_payload: Any = [
            {
                "type": "text",
                "text": (
                    "Transcribe the student's spoken audio, evaluate their vocal tone/pacing, "
                    "and respond in character as Margaret (or step out of character if distressed)."
                    + hint
                ),
            },
            {
                "type": "audio",
                "data": b64_audio,
                "mime_type": audio_mime_type.split(";")[0] or "audio/webm",
            },
        ]
        fallback_in = 600
    elif text.strip():
        input_payload = (
            f'The student said (via text): "{text.strip()}". '
            "Respond in character as Margaret (or step out of character if distressed)."
        )
        fallback_in = 120
    else:
        raise HTTPException(status_code=400, detail="Provide either audio or text.")

    req_kwargs: dict[str, Any] = {
        "model": CHAT_MODEL,
        "input": input_payload,
        "system_instruction": build_margaret_system_prompt(trust_level),
        "response_format": {
            "type": "text",
            "mime_type": "application/json",
            "schema": MARGARET_TURN_SCHEMA,
        },
    }
    if previous_interaction_id.strip():
        req_kwargs["previous_interaction_id"] = previous_interaction_id.strip()

    try:
        interaction = client.interactions.create(**req_kwargs)
        parsed = json.loads(interaction.output_text)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Gemini chat error: {exc}") from exc

    chat_usage = extract_usage(interaction, fallback_in, 120)
    new_trust = max(1, min(5, trust_level + int(parsed.get("trust_delta", 0))))
    distress = bool(parsed.get("distress_detected", False))
    reply_text = parsed.get("margaret_reply", "")

    audio_b64 = None
    audio_out_mime = None
    tts_usage = {"input_tokens": 0, "output_tokens": 0}

    if tts_mode == "gemini" and reply_text:
        if distress:
            mood_cue = "Speak calmly, warmly, and reassuringly as a supportive trainer."
        elif new_trust <= 2:
            mood_cue = "Speak softly as a hesitant, slightly tired 82-year-old woman with natural pauses."
        else:
            mood_cue = "Speak warmly and gently as an 82-year-old woman who is starting to feel comfortable, with natural human pacing."

        try:
            tts_client = get_client(api_version="v1beta")
            tts_interaction = tts_client.interactions.create(
                model=TTS_MODEL,
                input=f"{mood_cue} Say: {reply_text}",
                response_modalities=["audio"],
                generation_config={
                    "speech_config": [{"voice": "achernar", "language": "en-US"}],
                },
            )
            tts_usage = extract_usage(tts_interaction, max(1, len(reply_text) // 4), 250)
            out_audio = getattr(tts_interaction, "output_audio", None)
            if out_audio and getattr(out_audio, "data", None):
                audio_b64 = out_audio.data
                audio_out_mime = getattr(out_audio, "mime_type", None) or "audio/wav"
        except Exception as tts_exc:
            # Non-fatal: frontend automatically falls back to browser speechSynthesis
            print(f"Gemini TTS warning: {tts_exc}")
            audio_b64 = None

    return JSONResponse(
        {
            "interaction_id": interaction.id,
            "student_transcript": parsed.get("student_transcript", text or "(Audio message)"),
            "observed_tone": parsed.get("observed_tone", "neutral"),
            "trust_level": new_trust,
            "distress_detected": distress,
            "margaret_reply": reply_text,
            "audio_base64": audio_b64,
            "audio_mime_type": audio_out_mime,
            "chat_usage": chat_usage,
            "tts_usage": tts_usage,
        }
    )


class FeedbackRequest(BaseModel):
    history: list[dict[str, Any]]


@app.post("/api/feedback")
def handle_feedback(body: FeedbackRequest) -> JSONResponse:
    client = get_client()
    transcript_text = "\n".join(
        f"{m.get('role', 'unknown').upper()}"
        f"{' [tone: ' + m['tone'] + ']' if m.get('tone') else ''}: {m.get('text', '')}"
        for m in body.history
    )

    try:
        interaction = client.interactions.create(
            model=CHAT_MODEL,
            system_instruction=(
                "You are a clinical aged-care communication educator. Evaluate the student's "
                "conversation with Margaret (an 82-year-old resident with mild memory loss who was "
                "reluctant to shower). Be constructive, concise, and specific to what they actually said."
            ),
            input=f"Evaluate this training transcript:\n\n{transcript_text}",
            response_format={
                "type": "text",
                "mime_type": "application/json",
                "schema": FEEDBACK_SCHEMA,
            },
        )
        fb = json.loads(interaction.output_text)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Gemini feedback error: {exc}") from exc

    return JSONResponse(
        {
            "feedback": fb,
            "usage": extract_usage(interaction, 400, 200),
        }
    )

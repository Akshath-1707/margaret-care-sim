"""Slim FastAPI server for Margaret Care Communication Practice."""

import asyncio
import base64
import json
from pathlib import Path
from typing import Any

import edge_tts
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend.gemini_service import extract_usage, get_client, synthesize_gemini_speech
from backend.prompts import (
    CHAT_MODEL,
    FEEDBACK_SCHEMA,
    FEEDBACK_SYSTEM_PROMPT,
    MARGARET_TURN_SCHEMA,
    build_margaret_prompt,
)

ROOT_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT_DIR / "frontend"
NO_CACHE = {"Cache-Control": "no-store, no-cache, must-revalidate"}

app = FastAPI(title="Margaret Care Communication Practice")
app.mount("/js", StaticFiles(directory=FRONTEND_DIR / "js"), name="js")


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(FRONTEND_DIR / "index.html", headers=NO_CACHE)


@app.get("/styles.css")
def serve_css() -> FileResponse:
    return FileResponse(FRONTEND_DIR / "styles.css", media_type="text/css", headers=NO_CACHE)


@app.post("/api/turn")
async def handle_turn(
    trust_level: int = Form(2),
    previous_interaction_id: str = Form(""),
    live_transcript_hint: str = Form(""),
    text: str = Form(""),
    audio_mime_type: str = Form("audio/webm"),
    audio: UploadFile | None = File(None),
) -> JSONResponse:
    """Process one student turn (audio or text) and return Margaret's reply."""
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
        input_payload = (
            f'The student said: "{text.strip()}". '
            "Reply as Margaret (or step out of character if distressed)."
        )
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

    new_trust = max(1, min(5, trust_level + int(parsed.get("trust_delta", 0))))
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
            "distress_detected": bool(parsed.get("distress_detected", False)),
            "margaret_reply": parsed.get("margaret_reply", ""),
            "chat_usage": extract_usage(interaction, fallback_in, 110),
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
        audio_b64, audio_mime = await asyncio.to_thread(synthesize_gemini_speech, reply_text)
        if audio_b64:
            return Response(content=base64.b64decode(audio_b64), media_type=audio_mime or "audio/wav")

    try:
        async def collect_edge_audio() -> bytes:
            comm = edge_tts.Communicate(reply_text, "en-GB-SoniaNeural", rate="-6%")
            chunks = [msg["data"] async for msg in comm.stream() if msg["type"] == "audio"]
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
async def handle_feedback(body: FeedbackRequest) -> JSONResponse:
    """Evaluate the full session on Communication, Consent, and Dignity."""
    client = get_client()
    transcript = "\n".join(
        f"{m.get('role', 'unknown').upper()}"
        f"{' [' + m['tone'] + ']' if m.get('tone') else ''}: {m.get('text', '')}"
        for m in body.history
    )

    try:
        interaction = await asyncio.to_thread(
            lambda: client.interactions.create(
                model=CHAT_MODEL,
                system_instruction=FEEDBACK_SYSTEM_PROMPT,
                input=f"Evaluate this practice session:\n\n{transcript}",
                generation_config={"max_output_tokens": 400},
                response_format={
                    "type": "text",
                    "mime_type": "application/json",
                    "schema": FEEDBACK_SCHEMA,
                },
            )
        )
        fb = json.loads(interaction.output_text)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Could not generate feedback: {exc}") from exc

    return JSONResponse({"feedback": fb, "usage": extract_usage(interaction, 350, 180)})

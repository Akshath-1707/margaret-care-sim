"""Prompts, model names, and JSON response schemas for Margaret."""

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

FEEDBACK_SYSTEM_PROMPT = (
    "You are an aged-care communication coach. Evaluate the student's conversation with "
    "Margaret (an 82-year-old resident with mild memory loss reluctant to shower). "
    "Give clear, encouraging, plain-English feedback."
)


def build_margaret_prompt(trust_level: int) -> str:
    """Build Margaret's persona and safety prompt tuned to her current comfort level."""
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

# Margaret — Aged Care Communication Simulation

A lightweight web prototype where healthcare/aged-care students practice speaking with **Margaret**, a fictional 82-year-old resident with mild memory loss who is reluctant to take a shower.

## Features
- **Zero Client-Side Key Setup:** Powered by a FastAPI backend ([server.py](file:///c:/Users/AS1707/Desktop/gemini%20education/server.py)) that reads `GEMINI_API_KEY` securely from `.env` (local) or Render environment variables.
- **Voice-in & Voice-out + Live Typing:** Push-to-talk microphone capture (`MediaRecorder`) with real-time Wispr-style live transcription (`SpeechRecognition`), multimodal audio tone analysis (`gemini-3.5-flash-lite`), and natural spoken replies (`gemini-3.8-flash-lite-tts`) with synced word reveal.
- **In-Character Memory & Tone Adaptation:** Stateful multi-turn `previous_interaction_id` tracking + live **Trust (1–5)** meter.
- **Safety Guardrail:** Automatically steps out of character if the student appears genuinely distressed, pausing the simulation and directing them to a trainer.
- **End-of-Session Feedback:** Evaluates **Communication**, **Consent**, and **Dignity** and logs token/cost usage.

## Project Structure
- `backend/` — FastAPI server (`server.py`), Gemini helpers (`gemini_service.py`), prompts/schemas (`prompts.py`)
- `frontend/` — Web UI (`index.html`, `styles.css`, and `js/` ES modules)
- `docs/` — One-page design note (`Margaret_Design_Note.docx`)

## Local Testing
```bash
pip install -r requirements.txt
# Add GEMINI_API_KEY=... to .env
uvicorn backend.server:app --host 0.0.0.0 --port 8765
```
Open `http://localhost:8765`.

## Deploy on Render
1. Create a new **Web Service** on [Render](https://render.com) connected to this GitHub repository (auto-configured via `render.yaml`).
2. Add `GEMINI_API_KEY` in **Environment Variables**.
3. Deploy and open your `*.onrender.com` URL on desktop or mobile!

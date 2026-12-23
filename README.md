# Margaret — Aged Care Communication Simulation

A lightweight, static web prototype where healthcare/aged-care students practice speaking with **Margaret**, a fictional 82-year-old resident with mild memory loss who is reluctant to take a shower.

## Features
- **Voice-in & Voice-out:** Push-to-talk microphone capture (`MediaRecorder`) sent directly as multimodal audio to Gemini (`gemini-3.5-flash-lite`), with natural spoken replies via Gemini Cloud TTS (`gemini-3.8-flash-lite-tts`) and automatic browser `speechSynthesis` fallback.
- **In-Character Memory:** Stateful multi-turn conversation via Gemini Interactions API (`previous_interaction_id`).
- **Tone-Sensitive Behavior:** Tracks a live `Trust` level (1–5) based on vocal tone and word choice—pushing back if rushed or forceful, and warming up when treated with patience and respect.
- **Safety Guardrail:** Automatically steps out of character if the student appears genuinely distressed, pausing the simulation and directing them to a trainer.
- **End-of-Session Feedback:** Evaluates the full transcript across **Communication**, **Consent**, and **Dignity**, and reports estimated session token/cost usage.

## Local Testing
Serve the folder with any static HTTP server (e.g., Python):
```bash
python -m http.server 8080
```
Open `http://localhost:8080` in Chrome or Edge, click **Enter API Key**, and paste a Gemini API key from Google AI Studio.

import { GoogleGenAI } from "https://esm.sh/@google/genai";

// Models (per current Gemini API guidelines)
const CHAT_MODEL = "gemini-3.5-flash-lite";
const TTS_MODEL = "gemini-3.8-flash-lite-tts";

// Approximate pricing (USD per 1M tokens) for live session cost estimation
const PRICING = {
  chatInputPer1M: 0.10,
  chatOutputPer1M: 0.40,
  ttsInputPer1M: 0.50,
  ttsOutputAudioPer1M: 6.00,
};

const MARGARET_TURN_SCHEMA = {
  type: "object",
  properties: {
    student_transcript: {
      type: "string",
      description: "Exact verbatim transcript of what the student said in the audio (or the text they typed).",
    },
    observed_tone: {
      type: "string",
      enum: ["patient_respectful", "neutral", "rushed", "forceful", "distressed"],
      description: "Tone detected from the student's voice/words.",
    },
    trust_delta: {
      type: "integer",
      description: "Change to Margaret's trust level (-2 to +2). Positive if patient/respectful/asking consent; negative if rushed/forceful.",
    },
    distress_detected: {
      type: "boolean",
      description: "True ONLY if the student appears genuinely distressed, overwhelmed, panicking, or explicitly asks to stop due to distress.",
    },
    margaret_reply: {
      type: "string",
      description: "Margaret's spoken reply (1-3 short natural sentences), OR if distress_detected is true, a calm out-of-character message directing the student to speak with their trainer.",
    },
  },
  required: ["student_transcript", "observed_tone", "trust_delta", "distress_detected", "margaret_reply"],
};

const FEEDBACK_SCHEMA = {
  type: "object",
  properties: {
    overall_summary: { type: "string", description: "2-3 sentence overall summary of the student's approach." },
    communication_score: { type: "integer", description: "Score from 1 to 5." },
    communication_feedback: { type: "string", description: "Short feedback on pacing, clarity, warmth, and handling memory loss." },
    consent_score: { type: "integer", description: "Score from 1 to 5." },
    consent_feedback: { type: "string", description: "Short feedback on asking permission, explaining, and offering choices." },
    dignity_score: { type: "integer", description: "Score from 1 to 5." },
    dignity_feedback: { type: "string", description: "Short feedback on respect, privacy, and avoiding patronizing language." },
  },
  required: [
    "overall_summary",
    "communication_score",
    "communication_feedback",
    "consent_score",
    "consent_feedback",
    "dignity_score",
    "dignity_feedback",
  ],
};

function buildMargaretSystemPrompt(trustLevel) {
  return `You are roleplaying as Margaret, a fictional 82-year-old aged-care resident with mild memory loss who is reluctant to take a shower today.

CORE PERSONA:
- You are slightly forgetful (you may forget whether you already showered or why the student is there, and gently repeat concerns about the bathroom being cold or feeling tired).
- You are NOT hostile by default—you are an older person who values dignity, autonomy, and being spoken to like an adult.
- Keep every reply to 1-3 short, natural spoken sentences.
- Remember everything said earlier in this conversation and refer back to it naturally (while still having mild memory loss).

CURRENT TRUST LEVEL: ${trustLevel} out of 5.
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
  3. Reply calmly as the simulation assistant: acknowledge their feelings, pause the exercise, and direct them to speak with their trainer or supervisor right away.`;
}

// Application state
const state = {
  apiKey: "",
  ttsMode: "gemini",
  trustLevel: 2,
  distressTriggered: false,
  previousInteractionId: null,
  history: [], // { role: 'student' | 'margaret' | 'system', text, tone?, audioUrl? }
  isBusy: false,
  isRecording: false,
  mediaRecorder: null,
  speechRec: null,
  liveFinalText: "",
  liveInterimText: "",
  audioChunks: [],
  recStartTime: 0,
  recTimerInterval: null,
  currentAudio: null,
  usage: {
    turns: 0,
    chatInputTokens: 0,
    chatOutputTokens: 0,
    ttsInputTokens: 0,
    ttsOutputTokens: 0,
  },
};

// DOM Elements
const el = {
  apiKeyBanner: document.getElementById("apiKeyBanner"),
  distressBanner: document.getElementById("distressBanner"),
  trustDots: document.getElementById("trustDots"),
  trustMood: document.getElementById("trustMood"),
  settingsBtn: document.getElementById("settingsBtn"),
  openSetupBtn: document.getElementById("openSetupBtn"),
  endSessionBtn: document.getElementById("endSessionBtn"),
  resetAfterDistressBtn: document.getElementById("resetAfterDistressBtn"),
  avatarRing: document.getElementById("avatarRing"),
  statusBadge: document.getElementById("statusBadge"),
  statusDetail: document.getElementById("statusDetail"),
  turnCount: document.getElementById("turnCount"),
  sessionCost: document.getElementById("sessionCost"),
  usageDetail: document.getElementById("usageDetail"),
  transcriptList: document.getElementById("transcriptList"),
  emptyState: document.getElementById("emptyState"),
  liveDraftBox: document.getElementById("liveDraftBox"),
  liveDraftText: document.getElementById("liveDraftText"),
  micBtn: document.getElementById("micBtn"),
  micBtnLabel: document.getElementById("micBtnLabel"),
  recTimer: document.getElementById("recTimer"),
  textForm: document.getElementById("textForm"),
  textInput: document.getElementById("textInput"),
  sendTextBtn: document.getElementById("sendTextBtn"),
  settingsModal: document.getElementById("settingsModal"),
  settingsForm: document.getElementById("settingsForm"),
  closeSettingsBtn: document.getElementById("closeSettingsBtn"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  rememberKeyInput: document.getElementById("rememberKeyInput"),
  ttsModeSelect: document.getElementById("ttsModeSelect"),
  clearKeyBtn: document.getElementById("clearKeyBtn"),
  feedbackModal: document.getElementById("feedbackModal"),
  closeFeedbackBtn: document.getElementById("closeFeedbackBtn"),
  closeFeedbackFooterBtn: document.getElementById("closeFeedbackFooterBtn"),
  newSessionBtn: document.getElementById("newSessionBtn"),
  feedbackLoading: document.getElementById("feedbackLoading"),
  feedbackContent: document.getElementById("feedbackContent"),
  feedbackSummary: document.getElementById("feedbackSummary"),
  scoreComm: document.getElementById("scoreComm"),
  textComm: document.getElementById("textComm"),
  scoreConsent: document.getElementById("scoreConsent"),
  textConsent: document.getElementById("textConsent"),
  scoreDignity: document.getElementById("scoreDignity"),
  textDignity: document.getElementById("textDignity"),
  feedbackCostBox: document.getElementById("feedbackCostBox"),
};

function init() {
  const savedLocal = localStorage.getItem("margaret_api_key");
  const savedSession = sessionStorage.getItem("margaret_api_key");
  state.apiKey = savedSession || savedLocal || "";
  state.ttsMode = localStorage.getItem("margaret_tts_mode") || "gemini";

  el.apiKeyInput.value = state.apiKey;
  el.rememberKeyInput.checked = Boolean(savedLocal);
  el.ttsModeSelect.value = state.ttsMode;

  bindEvents();
  syncUI();
}

function bindEvents() {
  el.settingsBtn.addEventListener("click", () => el.settingsModal.showModal());
  el.openSetupBtn.addEventListener("click", () => el.settingsModal.showModal());
  el.closeSettingsBtn.addEventListener("click", () => el.settingsModal.close());

  el.settingsForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const key = el.apiKeyInput.value.trim();
    if (!key) return;
    state.apiKey = key;
    state.ttsMode = el.ttsModeSelect.value;

    sessionStorage.setItem("margaret_api_key", key);
    if (el.rememberKeyInput.checked) {
      localStorage.setItem("margaret_api_key", key);
    } else {
      localStorage.removeItem("margaret_api_key");
    }
    localStorage.setItem("margaret_tts_mode", state.ttsMode);

    el.settingsModal.close();
    syncUI();
  });

  el.clearKeyBtn.addEventListener("click", () => {
    state.apiKey = "";
    el.apiKeyInput.value = "";
    sessionStorage.removeItem("margaret_api_key");
    localStorage.removeItem("margaret_api_key");
    el.settingsModal.close();
    syncUI();
  });

  el.micBtn.addEventListener("click", toggleRecording);
  el.textForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const txt = el.textInput.value.trim();
    if (!txt || state.isBusy || state.distressTriggered) return;
    el.textInput.value = "";
    processTurn({ text: txt });
  });

  el.endSessionBtn.addEventListener("click", requestEndFeedback);
  el.resetAfterDistressBtn.addEventListener("click", resetSession);
  el.newSessionBtn.addEventListener("click", () => {
    el.feedbackModal.close();
    resetSession();
  });
  el.closeFeedbackBtn.addEventListener("click", () => el.feedbackModal.close());
  el.closeFeedbackFooterBtn.addEventListener("click", () => el.feedbackModal.close());
}

function syncUI() {
  const hasKey = Boolean(state.apiKey);
  el.apiKeyBanner.classList.toggle("hidden", hasKey);
  el.distressBanner.classList.toggle("hidden", !state.distressTriggered);

  const canInteract = hasKey && !state.isBusy && !state.distressTriggered;
  el.micBtn.disabled = !canInteract && !state.isRecording;
  el.textInput.disabled = !canInteract || state.isRecording;
  el.sendTextBtn.disabled = !canInteract || state.isRecording;
  el.endSessionBtn.disabled = !hasKey || state.history.length === 0 || state.isBusy;

  // Trust indicator
  const dots = el.trustDots.querySelectorAll(".dot");
  dots.forEach((d, idx) => d.classList.toggle("active", idx < state.trustLevel));
  const moods = {
    1: "Guarded",
    2: "Hesitant",
    3: "Uncertain",
    4: "Warming Up",
    5: "Trusting",
  };
  el.trustMood.textContent = state.distressTriggered ? "Paused" : moods[state.trustLevel];

  // Cost & usage
  const totalCost = computeTotalCost();
  el.turnCount.textContent = String(state.usage.turns);
  el.sessionCost.textContent = `$${totalCost.toFixed(4)}`;
  const totalIn = state.usage.chatInputTokens + state.usage.ttsInputTokens;
  const totalOut = state.usage.chatOutputTokens + state.usage.ttsOutputTokens;
  el.usageDetail.textContent = `${totalIn} in / ${totalOut} out tokens`;
}

function setStatus(badge, detail, ringMode = "") {
  el.statusBadge.textContent = badge;
  el.statusDetail.textContent = detail;
  el.avatarRing.className = "avatar-ring" + (ringMode ? ` ${ringMode}` : "");
}

function computeTotalCost() {
  const u = state.usage;
  return (
    (u.chatInputTokens / 1_000_000) * PRICING.chatInputPer1M +
    (u.chatOutputTokens / 1_000_000) * PRICING.chatOutputPer1M +
    (u.ttsInputTokens / 1_000_000) * PRICING.ttsInputPer1M +
    (u.ttsOutputTokens / 1_000_000) * PRICING.ttsOutputAudioPer1M
  );
}

async function toggleRecording() {
  if (state.isRecording) {
    stopRecording();
  } else {
    await startRecording();
  }
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia) {
    alert("Microphone recording is not supported in this browser. Please use Chrome/Edge or the text box below.");
    return;
  }

  stopCurrentAudio();

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const candidateTypes = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4",
      "audio/ogg;codecs=opus",
    ];
    const supportedType = candidateTypes.find((t) => MediaRecorder.isTypeSupported(t));
    state.mediaRecorder = supportedType
      ? new MediaRecorder(stream, { mimeType: supportedType })
      : new MediaRecorder(stream);
    const recordedMime = (state.mediaRecorder.mimeType || supportedType || "audio/webm").split(";")[0];
    state.audioChunks = [];

    state.mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) state.audioChunks.push(e.data);
    };

    state.mediaRecorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      stopLiveTranscription();
      clearInterval(state.recTimerInterval);
      el.recTimer.classList.add("hidden");
      el.micBtn.classList.remove("recording");
      el.micBtnLabel.textContent = "Click to Speak";

      const capturedHint = `${state.liveFinalText} ${state.liveInterimText}`.trim();
      el.liveDraftBox.classList.add("hidden");

      const blob = new Blob(state.audioChunks, { type: recordedMime });
      if (blob.size < 800) {
        setStatus("Ready", "Audio was too short. Try speaking a bit longer.");
        syncUI();
        return;
      }
      await processTurn({ audioBlob: blob, audioMimeType: recordedMime, liveTranscriptHint: capturedHint });
    };

    state.mediaRecorder.start();
    state.isRecording = true;
    state.recStartTime = Date.now();
    startLiveTranscription();
    el.micBtn.classList.add("recording");
    el.micBtnLabel.textContent = "Stop & Send";
    el.recTimer.classList.remove("hidden");
    el.recTimer.textContent = "0:00";

    state.recTimerInterval = setInterval(() => {
      const secs = Math.floor((Date.now() - state.recStartTime) / 1000);
      el.recTimer.textContent = `0:${String(secs).padStart(2, "0")}`;
      if (secs >= 30) stopRecording(); // Cap single turn at 30s
    }, 250);

    setStatus("Listening...", "Speak naturally to Margaret, then click Stop & Send.", "listening");
    syncUI();
  } catch (err) {
    console.error("Mic error:", err);
    setStatus("Mic Blocked", "Please allow microphone access or use the text box below.");
  }
}

function startLiveTranscription() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  state.liveFinalText = "";
  state.liveInterimText = "";
  el.liveDraftBox.classList.remove("hidden");
  el.liveDraftText.textContent = "Listening... (live words will appear here)";

  if (!SpeechRec) return;

  try {
    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = "en-US";

    rec.onresult = (event) => {
      let finals = "";
      let interim = "";
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        if (res.isFinal) {
          finals += res[0].transcript + " ";
        } else {
          interim += res[0].transcript;
        }
      }
      state.liveFinalText = finals.trim();
      state.liveInterimText = interim.trim();
      renderLiveDraft();
    };

    rec.onerror = (e) => {
      // Non-fatal: MediaRecorder audio still goes to Gemini
      console.warn("Live SpeechRecognition warning:", e.error);
    };

    rec.start();
    state.speechRec = rec;
  } catch (err) {
    console.warn("Could not start live transcription:", err);
  }
}

function renderLiveDraft() {
  el.liveDraftText.innerHTML = "";
  if (!state.liveFinalText && !state.liveInterimText) {
    el.liveDraftText.textContent = "Listening... (live words will appear here)";
    return;
  }
  if (state.liveFinalText) {
    const finalSpan = document.createElement("span");
    finalSpan.textContent = state.liveFinalText + (state.liveInterimText ? " " : "");
    el.liveDraftText.appendChild(finalSpan);
  }
  if (state.liveInterimText) {
    const interimSpan = document.createElement("span");
    interimSpan.className = "live-interim";
    interimSpan.textContent = state.liveInterimText;
    el.liveDraftText.appendChild(interimSpan);
  }
}

function stopLiveTranscription() {
  if (state.speechRec) {
    try {
      state.speechRec.stop();
    } catch {
      // ignore if already stopped
    }
    state.speechRec = null;
  }
}

function stopRecording() {
  if (state.mediaRecorder && state.isRecording) {
    state.isRecording = false;
    stopLiveTranscription();
    state.mediaRecorder.stop();
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      resolve(result.split(",")[1]);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function processTurn({ audioBlob = null, audioMimeType = "audio/webm", liveTranscriptHint = "", text = null }) {
  state.isBusy = true;
  setStatus("Thinking...", "Margaret is listening and responding...");
  syncUI();

  try {
    const ai = new GoogleGenAI({ apiKey: state.apiKey });

    let inputPayload;
    if (audioBlob) {
      const base64Audio = await blobToBase64(audioBlob);
      inputPayload = [
        {
          type: "text",
          text:
            "Transcribe the student's spoken audio, evaluate their vocal tone/pacing, and respond in character as Margaret (or step out of character if distressed)." +
            (liveTranscriptHint ? ` (Browser live-caption hint: "${liveTranscriptHint}")` : ""),
        },
        {
          type: "audio",
          data: base64Audio,
          mime_type: audioMimeType,
        },
      ];
    } else {
      inputPayload = `The student said (via text): "${text}". Respond in character as Margaret (or step out of character if distressed).`;
    }

    const req = {
      model: CHAT_MODEL,
      input: inputPayload,
      system_instruction: buildMargaretSystemPrompt(state.trustLevel),
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: MARGARET_TURN_SCHEMA,
      },
    };
    if (state.previousInteractionId) {
      req.previous_interaction_id = state.previousInteractionId;
    }

    const interaction = await ai.interactions.create(req);
    state.previousInteractionId = interaction.id;
    recordUsage(interaction, "chat", audioBlob ? 600 : 120, 120);

    const parsed = JSON.parse(interaction.output_text);

    // Update trust & distress
    state.trustLevel = Math.max(1, Math.min(5, state.trustLevel + (parsed.trust_delta || 0)));
    if (parsed.distress_detected) {
      state.distressTriggered = true;
    }
    state.usage.turns += 1;

    // Append student message
    appendMessage({
      role: "student",
      text: parsed.student_transcript || text || "(Audio message)",
      tone: parsed.observed_tone,
    });

    // Generate voice reply
    setStatus("Speaking...", "Margaret is replying...", "speaking");
    const audioUrl = await synthesizeVoice(ai, parsed.margaret_reply);

    const bodyEl = appendMessage({
      role: parsed.distress_detected ? "system" : "margaret",
      text: parsed.margaret_reply,
      audioUrl,
      streamReveal: true,
    });

    if (audioUrl) {
      playAudioUrl(audioUrl, parsed.margaret_reply, bodyEl);
    } else {
      speakWithBrowserTTS(parsed.margaret_reply, bodyEl);
    }
  } catch (err) {
    console.error("Turn error:", err);
    appendMessage({
      role: "system",
      text: `Error: ${err.message || "Could not reach Gemini API. Please check your API key and network."}`,
    });
    setStatus("Error", "Check your API key or try again.");
  } finally {
    state.isBusy = false;
    if (!state.distressTriggered && el.statusBadge.textContent !== "Error") {
      setStatus("Ready", "Click the microphone button to reply.");
    }
    syncUI();
  }
}

async function synthesizeVoice(ai, text) {
  if (state.ttsMode !== "gemini") return null;

  const moodCue = state.distressTriggered
    ? "Speak calmly, warmly, and reassuringly as a supportive trainer."
    : state.trustLevel <= 2
      ? "Speak softly as a hesitant, slightly tired 82-year-old woman with natural pauses."
      : "Speak warmly and gently as an 82-year-old woman who is starting to feel comfortable, with natural human pacing.";

  try {
    const ttsInteraction = await ai.interactions.create({
      model: TTS_MODEL,
      input: `${moodCue} Say: ${text}`,
      response_modalities: ["audio"],
      generation_config: {
        speech_config: [{ voice: "achernar", language: "en-US" }],
      },
    });

    recordUsage(ttsInteraction, "tts", Math.ceil(text.length / 4), 250);

    const audio = ttsInteraction.output_audio;
    if (audio?.data) {
      const byteChars = atob(audio.data);
      const byteArray = new Uint8Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) {
        byteArray[i] = byteChars.charCodeAt(i);
      }
      const blob = new Blob([byteArray], { type: audio.mime_type || "audio/wav" });
      return URL.createObjectURL(blob);
    }
  } catch (err) {
    console.warn("Gemini TTS failed, falling back to browser speechSynthesis:", err);
  }
  return null;
}

function recordUsage(interaction, kind, fallbackIn, fallbackOut) {
  const u = interaction?.usage || interaction?.usage_metadata || {};
  const inTok = u.input_tokens ?? u.prompt_token_count ?? fallbackIn;
  const outTok = u.output_tokens ?? u.candidates_token_count ?? fallbackOut;

  if (kind === "chat") {
    state.usage.chatInputTokens += inTok;
    state.usage.chatOutputTokens += outTok;
  } else {
    state.usage.ttsInputTokens += inTok;
    state.usage.ttsOutputTokens += outTok;
  }
}

function playAudioUrl(url, fullText = "", targetBodyEl = null) {
  stopCurrentAudio();
  const audio = new Audio(url);
  state.currentAudio = audio;
  setStatus("Speaking...", "Margaret is speaking...", "speaking");

  let rafId = null;
  const syncText = () => {
    if (!targetBodyEl || !fullText) return;
    if (audio.duration && Number.isFinite(audio.duration) && audio.duration > 0) {
      const progress = Math.min(1, audio.currentTime / (audio.duration * 0.94));
      const charCount = Math.max(1, Math.floor(fullText.length * progress));
      targetBodyEl.textContent = fullText.slice(0, charCount);
      el.transcriptList.scrollTop = el.transcriptList.scrollHeight;
    }
    if (!audio.paused && !audio.ended) {
      rafId = requestAnimationFrame(syncText);
    }
  };

  if (targetBodyEl && fullText) {
    targetBodyEl.classList.add("typing-cursor");
    targetBodyEl.textContent = "";
    audio.onplay = () => {
      rafId = requestAnimationFrame(syncText);
    };
  }

  audio.onended = () => {
    if (rafId) cancelAnimationFrame(rafId);
    if (targetBodyEl && fullText) {
      targetBodyEl.textContent = fullText;
      targetBodyEl.classList.remove("typing-cursor");
    }
    if (!state.isBusy) setStatus("Ready", "Click the microphone button to reply.");
  };

  audio.play().catch((e) => {
    if (rafId) cancelAnimationFrame(rafId);
    if (targetBodyEl && fullText) {
      targetBodyEl.textContent = fullText;
      targetBodyEl.classList.remove("typing-cursor");
    }
    console.warn("Audio autoplay blocked:", e);
    setStatus("Tap Replay", "Your browser blocked autoplay—tap 🔊 Replay on Margaret's message.");
  });
}

function stopCurrentAudio() {
  if (state.currentAudio) {
    state.currentAudio.pause();
    state.currentAudio = null;
  }
  if (window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
}

function speakWithBrowserTTS(text, targetBodyEl = null) {
  if (!window.speechSynthesis) {
    if (targetBodyEl) targetBodyEl.textContent = text;
    return;
  }
  stopCurrentAudio();
  const utter = new SpeechSynthesisUtterance(text);
  utter.rate = 0.92;
  utter.pitch = 0.95;
  setStatus("Speaking...", "Margaret is speaking (Browser TTS)...", "speaking");

  if (targetBodyEl) {
    targetBodyEl.classList.add("typing-cursor");
    targetBodyEl.textContent = "";
    utter.onboundary = (e) => {
      if (typeof e.charIndex === "number") {
        const nextSpace = text.indexOf(" ", e.charIndex + 1);
        const end = nextSpace === -1 ? text.length : nextSpace;
        targetBodyEl.textContent = text.slice(0, end);
        el.transcriptList.scrollTop = el.transcriptList.scrollHeight;
      }
    };
  }

  utter.onend = () => {
    if (targetBodyEl) {
      targetBodyEl.textContent = text;
      targetBodyEl.classList.remove("typing-cursor");
    }
    if (!state.isBusy) setStatus("Ready", "Click the microphone button to reply.");
  };
  window.speechSynthesis.speak(utter);
}

function appendMessage(msg) {
  state.history.push(msg);
  el.emptyState.classList.add("hidden");

  const div = document.createElement("div");
  div.className = `msg msg-${msg.role}`;

  const meta = document.createElement("div");
  meta.className = "msg-meta";

  const speaker = document.createElement("strong");
  speaker.textContent =
    msg.role === "student" ? "You (Student)" : msg.role === "margaret" ? "Margaret" : "Simulation Notice";
  meta.appendChild(speaker);

  if (msg.tone) {
    const toneTag = document.createElement("span");
    toneTag.className = `tone-tag tone-${msg.tone}`;
    toneTag.textContent = msg.tone.replace("_", " ");
    meta.appendChild(toneTag);
  }

  const body = document.createElement("div");
  body.textContent = msg.streamReveal ? "" : msg.text;

  if (msg.role === "margaret") {
    const replayBtn = document.createElement("button");
    replayBtn.type = "button";
    replayBtn.className = "replay-btn";
    replayBtn.textContent = "🔊 Replay";
    replayBtn.addEventListener("click", () => {
      if (msg.audioUrl) playAudioUrl(msg.audioUrl, msg.text, body);
      else speakWithBrowserTTS(msg.text, body);
    });
    meta.appendChild(replayBtn);
  }

  div.appendChild(meta);
  div.appendChild(body);
  el.transcriptList.appendChild(div);
  el.transcriptList.scrollTop = el.transcriptList.scrollHeight;
  return body;
}

async function requestEndFeedback() {
  stopCurrentAudio();
  el.feedbackModal.showModal();
  el.feedbackLoading.classList.remove("hidden");
  el.feedbackContent.classList.add("hidden");

  try {
    const ai = new GoogleGenAI({ apiKey: state.apiKey });
    const transcriptText = state.history
      .map((m) => `${m.role.toUpperCase()}${m.tone ? ` [tone: ${m.tone}]` : ""}: ${m.text}`)
      .join("\n");

    const interaction = await ai.interactions.create({
      model: CHAT_MODEL,
      system_instruction:
        "You are a clinical aged-care communication educator. Evaluate the student's conversation with Margaret (an 82-year-old resident with mild memory loss who was reluctant to shower). Be constructive, concise, and specific to what they actually said.",
      input: `Evaluate this training transcript:\n\n${transcriptText}`,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: FEEDBACK_SCHEMA,
      },
    });

    recordUsage(interaction, "chat", 400, 200);
    syncUI();

    const fb = JSON.parse(interaction.output_text);
    el.feedbackSummary.textContent = fb.overall_summary;
    el.scoreComm.textContent = `${fb.communication_score}/5`;
    el.textComm.textContent = fb.communication_feedback;
    el.scoreConsent.textContent = `${fb.consent_score}/5`;
    el.textConsent.textContent = fb.consent_feedback;
    el.scoreDignity.textContent = `${fb.dignity_score}/5`;
    el.textDignity.textContent = fb.dignity_feedback;

    const totalCost = computeTotalCost();
    el.feedbackCostBox.textContent =
      `Session Cost Estimate: $${totalCost.toFixed(4)} across ${state.usage.turns} turns ` +
      `(Chat: ${state.usage.chatInputTokens} in / ${state.usage.chatOutputTokens} out tokens; ` +
      `TTS: ${state.usage.ttsInputTokens} in / ${state.usage.ttsOutputTokens} out tokens).`;

    el.feedbackLoading.classList.add("hidden");
    el.feedbackContent.classList.remove("hidden");
  } catch (err) {
    console.error("Feedback error:", err);
    el.feedbackLoading.classList.add("hidden");
    el.feedbackContent.classList.remove("hidden");
    el.feedbackSummary.textContent = `Could not generate feedback: ${err.message}`;
  }
}

function resetSession() {
  stopCurrentAudio();
  state.trustLevel = 2;
  state.distressTriggered = false;
  state.previousInteractionId = null;
  state.history.forEach((m) => {
    if (m.audioUrl) URL.revokeObjectURL(m.audioUrl);
  });
  state.history = [];
  state.usage = {
    turns: 0,
    chatInputTokens: 0,
    chatOutputTokens: 0,
    ttsInputTokens: 0,
    ttsOutputTokens: 0,
  };

  el.transcriptList.innerHTML = "";
  el.transcriptList.appendChild(el.emptyState);
  el.emptyState.classList.remove("hidden");
  setStatus("Ready", "Hold or click the microphone button to speak.");
  syncUI();
}

init();

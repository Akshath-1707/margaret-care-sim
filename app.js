// Approximate pricing (USD per 1M tokens) for live session cost estimation
const PRICING = {
  chatInputPer1M: 0.10,
  chatOutputPer1M: 0.40,
  ttsInputPer1M: 0.50,
  ttsOutputAudioPer1M: 6.00,
};

// Application state (API key lives securely on the server via .env / Render env vars)
const state = {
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
  playerAudio: new Audio(),
  audioUnlocked: false,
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
  distressBanner: document.getElementById("distressBanner"),
  trustDots: document.getElementById("trustDots"),
  trustMood: document.getElementById("trustMood"),
  ttsModeSelect: document.getElementById("ttsModeSelect"),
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
  state.ttsMode = localStorage.getItem("margaret_tts_mode") || "gemini";
  el.ttsModeSelect.value = state.ttsMode;
  bindEvents();
  syncUI();
}

function bindEvents() {
  el.ttsModeSelect.addEventListener("change", () => {
    state.ttsMode = el.ttsModeSelect.value;
    localStorage.setItem("margaret_tts_mode", state.ttsMode);
  });

  el.micBtn.addEventListener("click", () => {
    unlockAudio();
    toggleRecording();
  });
  el.textForm.addEventListener("submit", (e) => {
    e.preventDefault();
    unlockAudio();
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
  el.distressBanner.classList.toggle("hidden", !state.distressTriggered);

  const canInteract = !state.isBusy && !state.distressTriggered;
  el.micBtn.disabled = !canInteract && !state.isRecording;
  el.textInput.disabled = !canInteract;
  el.textInput.readOnly = state.isRecording;
  el.textInput.classList.toggle("recording-input", state.isRecording);
  el.sendTextBtn.disabled = !canInteract || state.isRecording;
  el.endSessionBtn.disabled = state.history.length === 0 || state.isBusy;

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

function unlockAudio() {
  if (state.audioUnlocked) return;
  try {
    // Silent 1-frame WAV unlock so async audio playback after fetch works on Chrome/Safari/mobile
    state.playerAudio.src =
      "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
    const p = state.playerAudio.play();
    if (p && p.then) {
      p.then(() => {
        state.playerAudio.pause();
        state.audioUnlocked = true;
      }).catch(() => {});
    }
  } catch {
    // ignore
  }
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
    alert("Microphone recording is not supported in this browser. Please use Chrome/Safari or the text box below.");
    return;
  }

  stopCurrentAudio();
  // Start live speech-to-text immediately in the user-gesture handler
  startLiveTranscription();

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
      el.textInput.value = "";
      el.textInput.placeholder =
        "Or type a message as a fallback (e.g. 'Good morning Margaret, how are you feeling today?')";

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
    el.micBtn.classList.add("recording");
    el.micBtnLabel.textContent = "Stop & Send";
    el.recTimer.classList.remove("hidden");
    el.recTimer.textContent = "0:00";

    state.recTimerInterval = setInterval(() => {
      const secs = Math.floor((Date.now() - state.recStartTime) / 1000);
      el.recTimer.textContent = `0:${String(secs).padStart(2, "0")}`;
      if (secs >= 30) stopRecording();
    }, 250);

    setStatus("Listening...", "Speak naturally to Margaret, then click Stop & Send.", "listening");
    syncUI();
  } catch (err) {
    console.error("Mic error:", err);
    stopLiveTranscription();
    el.liveDraftBox.classList.add("hidden");
    setStatus("Mic Blocked", "Please allow microphone access or use the text box below.");
  }
}

function startLiveTranscription() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  state.liveFinalText = "";
  state.liveInterimText = "";
  el.liveDraftBox.classList.remove("hidden");
  el.liveDraftText.textContent = "Listening... (live words will appear here)";
  el.textInput.value = "";
  el.textInput.placeholder = "Listening... your words will appear here as you speak";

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
      console.warn("Live SpeechRecognition warning:", e.error);
    };

    rec.start();
    state.speechRec = rec;
  } catch (err) {
    console.warn("Could not start live transcription:", err);
  }
}

function renderLiveDraft() {
  const combined = `${state.liveFinalText} ${state.liveInterimText}`.trim();
  el.textInput.value = combined;
  el.textInput.scrollLeft = el.textInput.scrollWidth;

  el.liveDraftText.innerHTML = "";
  if (!combined) {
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

async function processTurn({ audioBlob = null, audioMimeType = "audio/webm", liveTranscriptHint = "", text = null }) {
  state.isBusy = true;
  setStatus("Thinking...", "Margaret is listening and responding...");
  syncUI();

  try {
    const form = new FormData();
    form.append("trust_level", String(state.trustLevel));
    form.append("previous_interaction_id", state.previousInteractionId || "");
    form.append("tts_mode", state.ttsMode);
    form.append("live_transcript_hint", liveTranscriptHint);
    form.append("audio_mime_type", audioMimeType);
    if (audioBlob) {
      form.append("audio", audioBlob, "turn.webm");
    } else if (text) {
      form.append("text", text);
    }

    const res = await fetch("/api/turn", { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || `Server error (${res.status})`);
    }

    state.previousInteractionId = data.interaction_id;
    state.trustLevel = data.trust_level;
    if (data.distress_detected) {
      state.distressTriggered = true;
    }
    state.usage.turns += 1;
    state.usage.chatInputTokens += data.chat_usage?.input_tokens || 0;
    state.usage.chatOutputTokens += data.chat_usage?.output_tokens || 0;
    state.usage.ttsInputTokens += data.tts_usage?.input_tokens || 0;
    state.usage.ttsOutputTokens += data.tts_usage?.output_tokens || 0;

    appendMessage({
      role: "student",
      text: data.student_transcript || text || "(Audio message)",
      tone: data.observed_tone,
    });

    let audioUrl = null;
    if (data.audio_base64) {
      const byteChars = atob(data.audio_base64);
      const byteArray = new Uint8Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) {
        byteArray[i] = byteChars.charCodeAt(i);
      }
      const blob = new Blob([byteArray], { type: data.audio_mime_type || "audio/wav" });
      audioUrl = URL.createObjectURL(blob);
    }

    const bodyEl = appendMessage({
      role: data.distress_detected ? "system" : "margaret",
      text: data.margaret_reply,
      audioUrl,
      streamReveal: true,
    });

    if (audioUrl) {
      playAudioUrl(audioUrl, data.margaret_reply, bodyEl);
    } else {
      speakWithBrowserTTS(data.margaret_reply, bodyEl);
    }
  } catch (err) {
    console.error("Turn error:", err);
    appendMessage({
      role: "system",
      text: `Error: ${err.message || "Could not reach server."}`,
    });
    setStatus("Error", "Please try again.");
  } finally {
    state.isBusy = false;
    if (!state.distressTriggered && el.statusBadge.textContent !== "Error") {
      setStatus("Ready", "Click the microphone button to reply.");
    }
    syncUI();
  }
}

function playAudioUrl(url, fullText = "", targetBodyEl = null) {
  stopCurrentAudio();
  const audio = state.playerAudio;
  audio.src = url;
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
  } else {
    audio.onplay = null;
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
  if (state.playerAudio && !state.playerAudio.paused) {
    state.playerAudio.pause();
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
    const res = await fetch("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        history: state.history.map((m) => ({ role: m.role, text: m.text, tone: m.tone })),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || `Server error (${res.status})`);
    }

    state.usage.chatInputTokens += data.usage?.input_tokens || 0;
    state.usage.chatOutputTokens += data.usage?.output_tokens || 0;
    syncUI();

    const fb = data.feedback;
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

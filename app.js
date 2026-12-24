// Estimated API rates (USD per 1M tokens) for transparent cost tracking
const PRICING = {
  chatInputPer1M: 0.10,
  chatOutputPer1M: 0.40,
  ttsInputPer1M: 0.50,
  ttsOutputAudioPer1M: 6.00,
};

const TONE_LABELS = {
  patient_respectful: "Patient & Respectful",
  neutral: "Neutral",
  rushed: "Rushed",
  forceful: "Forceful",
  distressed: "Distressed",
};

const COMFORT_MOODS = {
  1: "Guarded",
  2: "Hesitant",
  3: "Uncertain",
  4: "Warming Up",
  5: "Comfortable",
};

const state = {
  ttsMode: "edge",
  trustLevel: 2,
  distressTriggered: false,
  previousInteractionId: null,
  history: [],
  isBusy: false,
  isRecording: false,
  mediaRecorder: null,
  speechRec: null,
  liveFinalText: "",
  liveInterimText: "",
  liveStudentBubble: null,
  audioChunks: [],
  recStartTime: 0,
  recTimerInterval: null,
  audioCtx: null,
  activeSource: null,
  usage: {
    turns: 0,
    chatInputTokens: 0,
    chatOutputTokens: 0,
    ttsInputTokens: 0,
    ttsOutputTokens: 0,
  },
};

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
  state.ttsMode = localStorage.getItem("margaret_tts_mode") || "edge";
  if (!["edge", "browser", "gemini"].includes(state.ttsMode)) {
    state.ttsMode = "edge";
  }
  el.ttsModeSelect.value = state.ttsMode;
  if (window.speechSynthesis) {
    window.speechSynthesis.getVoices();
  }
  bindEvents();
  syncUI();
}

function bindEvents() {
  el.ttsModeSelect.addEventListener("change", () => {
    state.ttsMode = el.ttsModeSelect.value;
    localStorage.setItem("margaret_tts_mode", state.ttsMode);
  });

  el.micBtn.addEventListener("click", () => {
    unlockWebAudio();
    toggleRecording();
  });

  el.textForm.addEventListener("submit", (e) => {
    e.preventDefault();
    unlockWebAudio();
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

function unlockWebAudio() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  if (!state.audioCtx) {
    state.audioCtx = new AudioCtx();
  }
  if (state.audioCtx.state === "suspended") {
    state.audioCtx.resume().catch(() => {});
  }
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
  el.trustDots.setAttribute("aria-label", `Comfort level ${state.trustLevel} of 5`);
  el.trustMood.textContent = state.distressTriggered ? "Paused" : COMFORT_MOODS[state.trustLevel];

  const totalCost = computeTotalCost();
  el.turnCount.textContent = String(state.usage.turns);
  el.sessionCost.textContent = `$${totalCost.toFixed(4)}`;
  el.usageDetail.textContent =
    state.usage.turns === 0
      ? "Low-cost mode active"
      : `~${(totalCost * 100).toFixed(2)}¢ this session`;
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
    alert("Microphone recording is not supported in this browser. Please use Chrome/Safari or type below.");
    return;
  }

  stopCurrentAudio();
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
      el.textInput.value = "";
      el.textInput.placeholder =
        "Or type a message as a fallback (e.g. 'Good morning Margaret, how are you feeling today?')";

      const blob = new Blob(state.audioChunks, { type: recordedMime });
      if (blob.size < 800) {
        if (state.liveStudentBubble) {
          state.liveStudentBubble.div.remove();
          state.liveStudentBubble = null;
        }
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
    if (state.liveStudentBubble) {
      state.liveStudentBubble.div.remove();
      state.liveStudentBubble = null;
    }
    setStatus("Mic Blocked", "Please allow microphone access or type in the box below.");
  }
}

function createLiveStudentBubble() {
  el.emptyState.classList.add("hidden");
  const div = document.createElement("div");
  div.className = "msg msg-student msg-live";

  const meta = document.createElement("div");
  meta.className = "msg-meta";
  const speaker = document.createElement("strong");
  speaker.textContent = "You (Student)";
  const badge = document.createElement("span");
  badge.className = "tone-tag";
  badge.textContent = "Listening...";
  meta.appendChild(speaker);
  meta.appendChild(badge);

  const body = document.createElement("div");
  body.className = "typing-cursor";
  body.textContent = "Listening...";

  div.appendChild(meta);
  div.appendChild(body);
  el.transcriptList.appendChild(div);
  el.transcriptList.scrollTop = el.transcriptList.scrollHeight;
  return { div, badge, body };
}

function startLiveTranscription() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  state.liveFinalText = "";
  state.liveInterimText = "";
  state.liveStudentBubble = createLiveStudentBubble();
  el.textInput.value = "";
  el.textInput.placeholder = "Listening... your words appear in chat as you speak";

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

    rec.onerror = (e) => console.warn("Live speech recognition warning:", e.error);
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

  if (!state.liveStudentBubble) return;
  const { body } = state.liveStudentBubble;
  body.innerHTML = "";
  if (!combined) {
    body.textContent = "Listening...";
    return;
  }
  if (state.liveFinalText) {
    const finalSpan = document.createElement("span");
    finalSpan.textContent = state.liveFinalText + (state.liveInterimText ? " " : "");
    body.appendChild(finalSpan);
  }
  if (state.liveInterimText) {
    const interimSpan = document.createElement("span");
    interimSpan.className = "live-interim";
    interimSpan.textContent = state.liveInterimText;
    body.appendChild(interimSpan);
  }
  el.transcriptList.scrollTop = el.transcriptList.scrollHeight;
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
  state.isRecording = false;
  stopLiveTranscription();
  if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") {
    try {
      state.mediaRecorder.stop();
    } catch {
      syncUI();
    }
  } else {
    clearInterval(state.recTimerInterval);
    el.recTimer.classList.add("hidden");
    el.micBtn.classList.remove("recording");
    el.micBtnLabel.textContent = "Click to Speak";
    syncUI();
  }
}

function createMargaretThinkingBubble() {
  el.emptyState.classList.add("hidden");
  const div = document.createElement("div");
  div.className = "msg msg-margaret";

  const meta = document.createElement("div");
  meta.className = "msg-meta";
  const speaker = document.createElement("strong");
  speaker.textContent = "Margaret";
  meta.appendChild(speaker);

  const body = document.createElement("div");
  body.className = "snap-typing-row";
  const avatar = document.createElement("span");
  avatar.className = "snap-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = "👵";

  const dots = document.createElement("span");
  dots.className = "typing-dots";
  dots.setAttribute("aria-label", "Margaret is thinking");
  dots.innerHTML = "<span></span><span></span><span></span>";

  body.appendChild(avatar);
  body.appendChild(dots);
  div.appendChild(meta);
  div.appendChild(body);
  el.transcriptList.appendChild(div);
  el.transcriptList.scrollTop = el.transcriptList.scrollHeight;
  return { div, meta, body };
}

async function processTurn({ audioBlob = null, audioMimeType = "audio/webm", liveTranscriptHint = "", text = null }) {
  state.isBusy = true;
  setStatus("Thinking...", "Margaret is listening...");
  syncUI();

  // Finalize or create student bubble immediately, then show Margaret's Snapchat-style thinking bubble
  let studentBubble = state.liveStudentBubble;
  state.liveStudentBubble = null;
  if (studentBubble) {
    studentBubble.div.classList.remove("msg-live");
    studentBubble.body.classList.remove("typing-cursor");
    studentBubble.badge.textContent = "Sent";
    if (!liveTranscriptHint) studentBubble.body.textContent = "(Audio message)";
  } else if (text) {
    appendMessage({ role: "student", text, tone: null });
  }

  const thinkingBubble = createMargaretThinkingBubble();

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

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    const res = await fetch("/api/turn", { method: "POST", body: form, signal: controller.signal });
    clearTimeout(timer);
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

    const studentMsg = {
      role: "student",
      text: data.student_transcript || text || "(Audio message)",
      tone: data.observed_tone,
    };
    if (studentBubble) {
      studentBubble.body.textContent = studentMsg.text;
      studentBubble.badge.className = `tone-tag tone-${studentMsg.tone}`;
      studentBubble.badge.textContent = TONE_LABELS[studentMsg.tone] || studentMsg.tone;
      state.history.push(studentMsg);
    } else {
      // Update the just-appended text message with its detected tone badge
      const lastStudent = el.transcriptList.querySelectorAll(".msg-student");
      const lastEl = lastStudent[lastStudent.length - 1];
      if (lastEl && studentMsg.tone) {
        const metaEl = lastEl.querySelector(".msg-meta");
        const toneTag = document.createElement("span");
        toneTag.className = `tone-tag tone-${studentMsg.tone}`;
        toneTag.textContent = TONE_LABELS[studentMsg.tone] || studentMsg.tone;
        metaEl.appendChild(toneTag);
      }
      state.history[state.history.length - 1].tone = studentMsg.tone;
    }

    const msgObj = {
      role: data.distress_detected ? "system" : "margaret",
      text: data.margaret_reply,
      audioBytes: null,
      audioMime: "audio/mpeg",
    };
    state.history.push(msgObj);

    // Transform Margaret's thinking bubble into her reply bubble
    if (data.distress_detected) {
      thinkingBubble.div.className = "msg msg-system";
      thinkingBubble.meta.querySelector("strong").textContent = "Simulation Notice";
    } else {
      const replayBtn = document.createElement("button");
      replayBtn.type = "button";
      replayBtn.className = "replay-btn";
      replayBtn.textContent = "🔊 Replay";
      replayBtn.addEventListener("click", () => {
        unlockWebAudio();
        if (msgObj.audioBytes) playAudioBytes(msgObj.audioBytes, msgObj.audioMime, msgObj.text, thinkingBubble.body);
        else speakWithBrowserTTS(msgObj.text, thinkingBubble.body);
      });
      thinkingBubble.meta.appendChild(replayBtn);
    }

    thinkingBubble.body.className = "typing-cursor";
    thinkingBubble.body.textContent = "…";

    // Unlock controls immediately so the student can reply right away
    state.isBusy = false;
    syncUI();

    if (state.ttsMode === "browser") {
      speakWithBrowserTTS(data.margaret_reply, thinkingBubble.body);
    } else {
      playNaturalVoiceAsync(msgObj, thinkingBubble.body);
    }
  } catch (err) {
    console.error("Turn error:", err);
    thinkingBubble.div.className = "msg msg-system";
    thinkingBubble.meta.querySelector("strong").textContent = "Simulation Notice";
    thinkingBubble.body.className = "";
    thinkingBubble.body.textContent = `Error: ${err.message || "Could not reach server."}`;
    setStatus("Error", "Please try again.");
  } finally {
    state.isBusy = false;
    if (!state.distressTriggered && el.statusBadge.textContent !== "Error") {
      setStatus("Ready", "Click the microphone button to reply.");
    }
    syncUI();
  }
}

async function playNaturalVoiceAsync(msgObj, bodyEl) {
  setStatus("Speaking...", "Margaret is preparing her voice...", "speaking");
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const ttsRes = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: msgObj.text, mode: state.ttsMode }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!ttsRes.ok) throw new Error("TTS failed");
    const buf = await ttsRes.arrayBuffer();
    msgObj.audioBytes = new Uint8Array(buf);
    msgObj.audioMime = ttsRes.headers.get("content-type") || "audio/mpeg";
    if (state.ttsMode === "gemini") {
      state.usage.ttsInputTokens += Math.max(1, Math.ceil(msgObj.text.length / 4));
      state.usage.ttsOutputTokens += 250;
      syncUI();
    }
    await playAudioBytes(msgObj.audioBytes, msgObj.audioMime, msgObj.text, bodyEl);
  } catch (ttsErr) {
    console.warn("Neural TTS fallback to browser voice:", ttsErr);
    speakWithBrowserTTS(msgObj.text, bodyEl);
  }
}

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function playAudioBytes(bytes, mimeType, fullText, targetBodyEl) {
  stopCurrentAudio();
  unlockWebAudio();
  setStatus("Speaking...", "Margaret is speaking...", "speaking");

  // Prefer Web Audio API (most reliable across Chrome/Safari/mobile once unlocked)
  if (state.audioCtx) {
    try {
      if (state.audioCtx.state === "suspended") {
        await state.audioCtx.resume();
      }
      const bufferCopy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const audioBuffer = await state.audioCtx.decodeAudioData(bufferCopy);
      const source = state.audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(state.audioCtx.destination);
      state.activeSource = source;

      const startTime = state.audioCtx.currentTime;
      const duration = Math.max(0.4, audioBuffer.duration);
      let rafId = null;

      if (targetBodyEl && fullText) {
        targetBodyEl.classList.add("typing-cursor");
        targetBodyEl.textContent = "";
        const syncText = () => {
          if (state.activeSource !== source) return;
          const elapsed = state.audioCtx.currentTime - startTime;
          const progress = Math.min(1, elapsed / (duration * 0.94));
          targetBodyEl.textContent = fullText.slice(0, Math.max(1, Math.floor(fullText.length * progress)));
          el.transcriptList.scrollTop = el.transcriptList.scrollHeight;
          if (progress < 1) rafId = requestAnimationFrame(syncText);
        };
        rafId = requestAnimationFrame(syncText);
      }

      source.onended = () => {
        if (rafId) cancelAnimationFrame(rafId);
        if (state.activeSource === source) state.activeSource = null;
        if (targetBodyEl && fullText) {
          targetBodyEl.textContent = fullText;
          targetBodyEl.classList.remove("typing-cursor");
        }
        if (!state.isBusy) setStatus("Ready", "Click the microphone button to reply.");
      };

      source.start(0);
      return;
    } catch (err) {
      console.warn("Web Audio playback failed, trying HTMLAudio fallback:", err);
    }
  }

  // Fallback to standard HTMLAudioElement
  const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const audio = new Audio(blobUrl);
  audio.onended = () => {
    URL.revokeObjectURL(blobUrl);
    if (targetBodyEl && fullText) {
      targetBodyEl.textContent = fullText;
      targetBodyEl.classList.remove("typing-cursor");
    }
    if (!state.isBusy) setStatus("Ready", "Click the microphone button to reply.");
  };
  audio.play().catch(() => {
    if (targetBodyEl && fullText) {
      targetBodyEl.textContent = fullText;
      targetBodyEl.classList.remove("typing-cursor");
    }
    setStatus("Tap Replay", "Tap 🔊 Replay on Margaret's message to hear her voice.");
  });
}

function stopCurrentAudio() {
  if (state.activeSource) {
    try {
      state.activeSource.stop();
    } catch {
      // ignore
    }
    state.activeSource = null;
  }
  if (window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
}

function pickWarmFemaleVoice() {
  if (!window.speechSynthesis) return null;
  const voices = window.speechSynthesis.getVoices();
  const preferred = [
    "Google UK English Female",
    "Microsoft Sonia",
    "Microsoft Libby",
    "Microsoft Hazel",
    "Microsoft Zira",
    "Samantha",
    "Karen",
    "Victoria",
  ];
  for (const name of preferred) {
    const match = voices.find((v) => v.name.includes(name));
    if (match) return match;
  }
  return voices.find((v) => v.lang.startsWith("en")) || null;
}

function speakWithBrowserTTS(text, targetBodyEl = null) {
  if (!window.speechSynthesis) {
    if (targetBodyEl) targetBodyEl.textContent = text;
    return;
  }
  stopCurrentAudio();
  const utter = new SpeechSynthesisUtterance(text);
  const voice = pickWarmFemaleVoice();
  if (voice) utter.voice = voice;
  utter.rate = 0.90;
  utter.pitch = 0.96;
  setStatus("Speaking...", "Margaret is speaking...", "speaking");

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
    toneTag.textContent = TONE_LABELS[msg.tone] || msg.tone;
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
      unlockWebAudio();
      if (msg.audioBytes) playAudioBytes(msg.audioBytes, msg.audioMime, msg.text, body);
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
      `Estimated Session Cost: $${totalCost.toFixed(4)} across ${state.usage.turns} ` +
      `${state.usage.turns === 1 ? "reply" : "replies"}.`;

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

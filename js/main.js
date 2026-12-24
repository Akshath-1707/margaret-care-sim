/** Main application coordinator for Margaret Care Communication Practice. */

import { fetchFeedback, fetchTtsAudio, sendTurn } from "./api.js";
import {
  playAudioBytes,
  speakWithBrowserTTS,
  startSpeechRecognition,
  stopCurrentAudio,
  unlockWebAudio,
} from "./audio.js";
import {
  TONE_LABELS,
  appendTextStudentBubble,
  createLiveStudentBubble,
  createMargaretThinkingBubble,
  el,
  renderFeedbackModal,
  scrollChatToBottom,
  syncUI,
} from "./ui.js";

const PRICING = {
  chatInputPer1M: 0.10,
  chatOutputPer1M: 0.40,
  ttsInputPer1M: 0.50,
  ttsOutputAudioPer1M: 6.00,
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
  recTimerInterval: null,
  usage: { turns: 0, chatInputTokens: 0, chatOutputTokens: 0, ttsInputTokens: 0, ttsOutputTokens: 0 },
};

function computeTotalCost() {
  const u = state.usage;
  return (
    (u.chatInputTokens / 1_000_000) * PRICING.chatInputPer1M +
    (u.chatOutputTokens / 1_000_000) * PRICING.chatOutputPer1M +
    (u.ttsInputTokens / 1_000_000) * PRICING.ttsInputPer1M +
    (u.ttsOutputTokens / 1_000_000) * PRICING.ttsOutputAudioPer1M
  );
}

function refreshUI() {
  syncUI(state, computeTotalCost());
}

function init() {
  const saved = localStorage.getItem("margaret_tts_mode") || "edge";
  state.ttsMode = ["edge", "browser", "gemini"].includes(saved) ? saved : "edge";
  el.ttsModeSelect.value = state.ttsMode;
  window.speechSynthesis?.getVoices();

  el.ttsModeSelect.addEventListener("change", () => {
    state.ttsMode = el.ttsModeSelect.value;
    localStorage.setItem("margaret_tts_mode", state.ttsMode);
  });

  el.micBtn.addEventListener("click", () => {
    unlockWebAudio();
    if (state.isRecording) stopRecording();
    else startRecording();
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

  refreshUI();
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia) {
    alert("Microphone recording is not supported in this browser. Please type below.");
    return;
  }
  stopCurrentAudio();

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find((t) =>
      MediaRecorder.isTypeSupported(t)
    );
    state.mediaRecorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    const recordedMime = (state.mediaRecorder.mimeType || mime || "audio/webm").split(";")[0];
    state.audioChunks = [];

    state.mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) state.audioChunks.push(e.data);
    };

    state.mediaRecorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      stopLiveRecognition();
      clearInterval(state.recTimerInterval);
      el.recTimer.classList.add("hidden");
      el.micBtn.classList.remove("recording");
      el.micBtnLabel.textContent = "Click to Speak";

      const capturedHint = `${state.liveFinalText} ${state.liveInterimText}`.trim();
      el.textInput.value = "";
      el.textInput.placeholder =
        "Or type a message as a fallback (e.g. 'Good morning Margaret, how are you feeling today?')";

      const blob = new Blob(state.audioChunks, { type: recordedMime });
      if (blob.size < 400) {
        state.liveStudentBubble?.div.remove();
        state.liveStudentBubble = null;
        refreshUI();
        return;
      }
      await processTurn({ audioBlob: blob, audioMimeType: recordedMime, liveTranscriptHint: capturedHint });
    };

    state.mediaRecorder.start(250);
    state.isRecording = true;
    state.liveFinalText = "";
    state.liveInterimText = "";
    state.liveStudentBubble = createLiveStudentBubble();
    el.textInput.value = "";
    el.textInput.placeholder = "Listening... your words appear in chat as you speak";

    state.speechRec = startSpeechRecognition({
      onTranscript: (finals, interim) => {
        state.liveFinalText = finals;
        state.liveInterimText = interim;
        const combined = `${finals} ${interim}`.trim();
        el.textInput.value = combined;
        el.textInput.scrollLeft = el.textInput.scrollWidth;
        if (!state.liveStudentBubble) return;
        const { body } = state.liveStudentBubble;
        body.innerHTML = "";
        if (!combined) {
          body.textContent = "Listening...";
          return;
        }
        if (finals) {
          const s = document.createElement("span");
          s.textContent = finals + (interim ? " " : "");
          body.appendChild(s);
        }
        if (interim) {
          const s = document.createElement("span");
          s.className = "live-interim";
          s.textContent = interim;
          body.appendChild(s);
        }
        scrollChatToBottom();
      },
      onFallbackMessage: () => {
        if (state.liveStudentBubble && !state.liveFinalText && !state.liveInterimText) {
          state.liveStudentBubble.body.textContent = "Recording voice... (click Stop & Send when done)";
        }
      },
    });

    el.micBtn.classList.add("recording");
    el.micBtnLabel.textContent = "Stop & Send";
    el.recTimer.classList.remove("hidden");
    el.recTimer.textContent = "0:00";
    const startMs = Date.now();
    state.recTimerInterval = setInterval(() => {
      const secs = Math.floor((Date.now() - startMs) / 1000);
      el.recTimer.textContent = `0:${String(secs).padStart(2, "0")}`;
      if (secs >= 30) stopRecording();
    }, 250);

    refreshUI();
  } catch (err) {
    console.error("Mic error:", err);
    stopLiveRecognition();
    state.liveStudentBubble?.div.remove();
    state.liveStudentBubble = null;
  }
}

function stopLiveRecognition() {
  try {
    state.speechRec?.stop();
  } catch {
    // ignore
  }
  state.speechRec = null;
}

function stopRecording() {
  state.isRecording = false;
  stopLiveRecognition();
  if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") {
    try {
      state.mediaRecorder.stop();
    } catch {
      refreshUI();
    }
  } else {
    clearInterval(state.recTimerInterval);
    el.recTimer.classList.add("hidden");
    el.micBtn.classList.remove("recording");
    el.micBtnLabel.textContent = "Click to Speak";
    refreshUI();
  }
}

async function processTurn({ audioBlob = null, audioMimeType = "audio/webm", liveTranscriptHint = "", text = null }) {
  state.isBusy = true;
  refreshUI();

  let studentBubble = state.liveStudentBubble;
  state.liveStudentBubble = null;
  if (studentBubble) {
    studentBubble.div.classList.remove("msg-live");
    studentBubble.body.classList.remove("typing-cursor");
    studentBubble.badge.textContent = "Transcribing...";
    if (!liveTranscriptHint) studentBubble.body.textContent = "Transcribing your voice...";
  } else if (text) {
    studentBubble = appendTextStudentBubble(text);
  }

  const thinkingBubble = createMargaretThinkingBubble();

  try {
    const data = await sendTurn({
      trustLevel: state.trustLevel,
      previousInteractionId: state.previousInteractionId,
      liveTranscriptHint,
      audioBlob,
      audioMimeType,
      text,
    });

    state.previousInteractionId = data.interaction_id;
    state.trustLevel = data.trust_level;
    if (data.distress_detected) state.distressTriggered = true;
    state.usage.turns += 1;
    state.usage.chatInputTokens += data.chat_usage?.input_tokens || 0;
    state.usage.chatOutputTokens += data.chat_usage?.output_tokens || 0;

    const studentMsg = {
      role: "student",
      text: data.student_transcript || liveTranscriptHint || text || "(Audio message)",
      tone: data.observed_tone,
    };
    state.history.push(studentMsg);

    if (studentBubble) {
      studentBubble.body.textContent = studentMsg.text;
      if (studentBubble.badge) {
        studentBubble.badge.className = `tone-tag tone-${studentMsg.tone}`;
        studentBubble.badge.textContent = TONE_LABELS[studentMsg.tone] || studentMsg.tone;
      } else if (studentMsg.tone) {
        const tag = document.createElement("span");
        tag.className = `tone-tag tone-${studentMsg.tone}`;
        tag.textContent = TONE_LABELS[studentMsg.tone] || studentMsg.tone;
        studentBubble.meta.appendChild(tag);
      }
    }

    const msgObj = {
      role: data.distress_detected ? "system" : "margaret",
      text: data.margaret_reply,
      audioBytes: null,
      audioMime: "audio/mpeg",
    };
    state.history.push(msgObj);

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
        if (msgObj.audioBytes) {
          playAudioBytes(msgObj.audioBytes, msgObj.audioMime, msgObj.text, thinkingBubble.body, scrollChatToBottom);
        } else {
          speakWithBrowserTTS(msgObj.text, thinkingBubble.body, scrollChatToBottom);
        }
      });
      thinkingBubble.meta.appendChild(replayBtn);
    }

    thinkingBubble.body.className = "typing-cursor";
    thinkingBubble.body.textContent = "…";

    state.isBusy = false;
    refreshUI();

    if (state.ttsMode === "browser") {
      speakWithBrowserTTS(data.margaret_reply, thinkingBubble.body, scrollChatToBottom);
    } else {
      try {
        const { bytes, mimeType } = await fetchTtsAudio(msgObj.text, state.ttsMode);
        msgObj.audioBytes = bytes;
        msgObj.audioMime = mimeType;
        if (state.ttsMode === "gemini") {
          state.usage.ttsInputTokens += Math.max(1, Math.ceil(msgObj.text.length / 4));
          state.usage.ttsOutputTokens += 250;
          refreshUI();
        }
        await playAudioBytes(bytes, mimeType, msgObj.text, thinkingBubble.body, scrollChatToBottom);
      } catch (ttsErr) {
        console.warn("Neural TTS fallback to browser voice:", ttsErr);
        speakWithBrowserTTS(msgObj.text, thinkingBubble.body, scrollChatToBottom);
      }
    }
  } catch (err) {
    console.error("Turn error:", err);
    thinkingBubble.div.className = "msg msg-system";
    thinkingBubble.meta.querySelector("strong").textContent = "Simulation Notice";
    thinkingBubble.body.className = "";
    thinkingBubble.body.textContent = `Error: ${err.message || "Could not reach server."}`;
  } finally {
    state.isBusy = false;
    refreshUI();
  }
}

async function requestEndFeedback() {
  stopCurrentAudio();
  el.feedbackModal.showModal();
  el.feedbackLoading.classList.remove("hidden");
  el.feedbackContent.classList.add("hidden");

  try {
    const data = await fetchFeedback(state.history);
    state.usage.chatInputTokens += data.usage?.input_tokens || 0;
    state.usage.chatOutputTokens += data.usage?.output_tokens || 0;
    refreshUI();
    renderFeedbackModal(data.feedback, computeTotalCost(), state.usage.turns);
  } catch (err) {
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
  state.usage = { turns: 0, chatInputTokens: 0, chatOutputTokens: 0, ttsInputTokens: 0, ttsOutputTokens: 0 };
  el.transcriptList.innerHTML = "";
  el.transcriptList.appendChild(el.emptyState);
  el.emptyState.classList.remove("hidden");
  refreshUI();
}

init();

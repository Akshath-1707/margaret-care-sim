/** DOM rendering helpers for chat bubbles, comfort meter, cost, and feedback. */

export const TONE_LABELS = {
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

export const el = {
  distressBanner: document.getElementById("distressBanner"),
  trustDots: document.getElementById("trustDots"),
  trustMood: document.getElementById("trustMood"),
  ttsModeSelect: document.getElementById("ttsModeSelect"),
  endSessionBtn: document.getElementById("endSessionBtn"),
  resetAfterDistressBtn: document.getElementById("resetAfterDistressBtn"),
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

export function scrollChatToBottom() {
  el.transcriptList.scrollTop = el.transcriptList.scrollHeight;
}

export function syncUI(state, totalCost) {
  el.distressBanner.classList.toggle("hidden", !state.distressTriggered);

  const canInteract = !state.isBusy && !state.distressTriggered;
  el.micBtn.disabled = !canInteract && !state.isRecording;
  el.textInput.disabled = !canInteract;
  el.textInput.readOnly = state.isRecording;
  el.textInput.classList.toggle("recording-input", state.isRecording);
  el.sendTextBtn.disabled = !canInteract || state.isRecording;
  el.endSessionBtn.disabled = state.history.length === 0 || state.isBusy;

  el.trustDots.querySelectorAll(".dot").forEach((d, idx) => d.classList.toggle("active", idx < state.trustLevel));
  el.trustDots.setAttribute("aria-label", `Comfort level ${state.trustLevel} of 5`);
  el.trustMood.textContent = state.distressTriggered ? "Paused" : COMFORT_MOODS[state.trustLevel];

  el.turnCount.textContent = String(state.usage.turns);
  el.sessionCost.textContent = `$${totalCost.toFixed(4)}`;
  el.usageDetail.textContent =
    state.usage.turns === 0 ? "Low-cost mode active" : `~${(totalCost * 100).toFixed(2)}¢ this session`;
}

export function createLiveStudentBubble() {
  el.emptyState.classList.add("hidden");
  const div = document.createElement("div");
  div.className = "msg msg-student msg-live";

  const meta = document.createElement("div");
  meta.className = "msg-meta";
  const speaker = document.createElement("strong");
  speaker.textContent = "You (Student)";
  const badge = document.createElement("span");
  badge.className = "tone-tag";
  badge.textContent = "Live preview";
  meta.append(speaker, badge);

  const body = document.createElement("div");
  body.className = "typing-cursor";
  body.textContent = "Listening...";

  div.append(meta, body);
  el.transcriptList.appendChild(div);
  scrollChatToBottom();
  return { div, badge, body };
}

export function createMargaretThinkingBubble() {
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
  body.innerHTML =
    '<span class="snap-avatar" aria-hidden="true">👵</span>' +
    '<span class="typing-dots" aria-label="Margaret is thinking"><span></span><span></span><span></span></span>';

  div.append(meta, body);
  el.transcriptList.appendChild(div);
  scrollChatToBottom();
  return { div, meta, body };
}

export function appendTextStudentBubble(text) {
  el.emptyState.classList.add("hidden");
  const div = document.createElement("div");
  div.className = "msg msg-student";

  const meta = document.createElement("div");
  meta.className = "msg-meta";
  const speaker = document.createElement("strong");
  speaker.textContent = "You (Student)";
  meta.appendChild(speaker);

  const body = document.createElement("div");
  body.textContent = text;

  div.append(meta, body);
  el.transcriptList.appendChild(div);
  scrollChatToBottom();
  return { div, meta, body };
}

export function renderFeedbackModal(fb, totalCost, turns) {
  el.feedbackSummary.textContent = fb.overall_summary;
  el.scoreComm.textContent = `${fb.communication_score}/5`;
  el.textComm.textContent = fb.communication_feedback;
  el.scoreConsent.textContent = `${fb.consent_score}/5`;
  el.textConsent.textContent = fb.consent_feedback;
  el.scoreDignity.textContent = `${fb.dignity_score}/5`;
  el.textDignity.textContent = fb.dignity_feedback;
  el.feedbackCostBox.textContent =
    `Estimated Session Cost: $${totalCost.toFixed(4)} across ${turns} ${turns === 1 ? "reply" : "replies"}.`;
  el.feedbackLoading.classList.add("hidden");
  el.feedbackContent.classList.remove("hidden");
}

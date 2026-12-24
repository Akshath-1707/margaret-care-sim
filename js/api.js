/** API client wrappers with timeouts for /api/turn, /api/tts, and /api/feedback. */

export async function sendTurn({
  trustLevel,
  previousInteractionId,
  liveTranscriptHint = "",
  audioBlob = null,
  audioMimeType = "audio/webm",
  text = null,
}) {
  const form = new FormData();
  form.append("trust_level", String(trustLevel));
  form.append("previous_interaction_id", previousInteractionId || "");
  form.append("live_transcript_hint", liveTranscriptHint);
  form.append("audio_mime_type", audioMimeType);
  if (audioBlob) {
    form.append("audio", audioBlob, "turn.webm");
  } else if (text) {
    form.append("text", text);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch("/api/turn", { method: "POST", body: form, signal: controller.signal });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || `Server error (${res.status})`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchTtsAudio(text, mode) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, mode }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error("TTS failed");
    return {
      bytes: new Uint8Array(await res.arrayBuffer()),
      mimeType: res.headers.get("content-type") || "audio/mpeg",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchFeedback(history) {
  const res = await fetch("/api/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      history: history.map((m) => ({ role: m.role, text: m.text, tone: m.tone })),
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || `Server error (${res.status})`);
  return data;
}

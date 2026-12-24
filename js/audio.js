/** Microphone recording, live speech preview, and Web Audio / TTS playback. */

let audioCtx = null;
let activeSource = null;

export function unlockWebAudio() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  if (!audioCtx) audioCtx = new AudioCtx();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
}

export function stopCurrentAudio() {
  if (activeSource) {
    try {
      activeSource.stop();
    } catch {
      // ignore if already stopped
    }
    activeSource = null;
  }
  window.speechSynthesis?.cancel();
}

export async function playAudioBytes(bytes, mimeType, fullText, targetBodyEl, onProgressScroll) {
  stopCurrentAudio();
  unlockWebAudio();

  if (audioCtx) {
    try {
      if (audioCtx.state === "suspended") await audioCtx.resume();
      const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const audioBuffer = await audioCtx.decodeAudioData(copy);
      const source = audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(audioCtx.destination);
      activeSource = source;

      const startTime = audioCtx.currentTime;
      const duration = Math.max(0.4, audioBuffer.duration);
      let rafId = null;

      if (targetBodyEl && fullText) {
        targetBodyEl.className = "typing-cursor";
        targetBodyEl.textContent = "";
        const syncText = () => {
          if (activeSource !== source) return;
          const progress = Math.min(1, (audioCtx.currentTime - startTime) / (duration * 0.94));
          targetBodyEl.textContent = fullText.slice(0, Math.max(1, Math.floor(fullText.length * progress)));
          onProgressScroll?.();
          if (progress < 1) rafId = requestAnimationFrame(syncText);
        };
        rafId = requestAnimationFrame(syncText);
      }

      source.onended = () => {
        if (rafId) cancelAnimationFrame(rafId);
        if (activeSource === source) activeSource = null;
        if (targetBodyEl && fullText) {
          targetBodyEl.textContent = fullText;
          targetBodyEl.classList.remove("typing-cursor");
        }
      };

      source.start(0);
      return;
    } catch (err) {
      console.warn("Web Audio failed, using HTMLAudio fallback:", err);
    }
  }

  const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const audio = new Audio(blobUrl);
  audio.onended = () => {
    URL.revokeObjectURL(blobUrl);
    if (targetBodyEl && fullText) {
      targetBodyEl.textContent = fullText;
      targetBodyEl.classList.remove("typing-cursor");
    }
  };
  audio.play().catch(() => {
    if (targetBodyEl && fullText) {
      targetBodyEl.textContent = fullText;
      targetBodyEl.classList.remove("typing-cursor");
    }
  });
}

function pickWarmFemaleVoice() {
  const voices = window.speechSynthesis?.getVoices() || [];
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

export function speakWithBrowserTTS(text, targetBodyEl, onProgressScroll) {
  if (!window.speechSynthesis) {
    if (targetBodyEl) targetBodyEl.textContent = text;
    return;
  }
  stopCurrentAudio();
  const utter = new SpeechSynthesisUtterance(text);
  const voice = pickWarmFemaleVoice();
  if (voice) utter.voice = voice;
  utter.rate = 0.9;
  utter.pitch = 0.96;

  if (targetBodyEl) {
    targetBodyEl.className = "typing-cursor";
    targetBodyEl.textContent = "";
    utter.onboundary = (e) => {
      if (typeof e.charIndex === "number") {
        const nextSpace = text.indexOf(" ", e.charIndex + 1);
        targetBodyEl.textContent = text.slice(0, nextSpace === -1 ? text.length : nextSpace);
        onProgressScroll?.();
      }
    };
  }

  utter.onend = () => {
    if (targetBodyEl) {
      targetBodyEl.textContent = text;
      targetBodyEl.classList.remove("typing-cursor");
    }
  };
  window.speechSynthesis.speak(utter);
}

export function startSpeechRecognition({ onTranscript, onFallbackMessage }) {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) return null;

  try {
    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language?.startsWith("en") ? navigator.language : "en-US";

    rec.onresult = (event) => {
      let finals = "";
      let interim = "";
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        if (res.isFinal) finals += res[0].transcript + " ";
        else interim += res[0].transcript;
      }
      onTranscript(finals.trim(), interim.trim());
    };

    rec.onerror = (e) => {
      console.warn("Live speech recognition warning:", e.error);
      onFallbackMessage?.();
    };
    rec.start();
    return rec;
  } catch {
    return null;
  }
}

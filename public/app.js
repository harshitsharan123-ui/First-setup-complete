const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const resetBtn = document.getElementById("resetBtn");
const statusBox = document.getElementById("status");
const healthBox = document.getElementById("health");
const transcriptBox = document.getElementById("transcript");
const replyBox = document.getElementById("reply");
const chatBox = document.getElementById("chat");
const fastModeCard = document.getElementById("fastModeCard");
const localModeCard = document.getElementById("localModeCard");

let mode = "fast";
let recognition = null;
let isRunning = false;
let isProcessing = false;
let history = [];
let currentAudio = null;
let currentUtterance = null;

// Local VAD mode variables
let audioContext = null;
let analyser = null;
let micStream = null;
let mediaRecorder = null;
let vadTimer = null;
let chunks = [];
let speakingDetected = false;
let silenceStart = null;
let recordingStarted = false;

function setStatus(text) {
  statusBox.innerText = text;
}

function addChat(role, text) {
  const div = document.createElement("div");
  div.className = `message ${role}`;
  div.innerHTML = `<strong>${role === "user" ? "Customer" : role === "agent" ? "Deepak" : "System"}:</strong> ${escapeHtml(text)}`;
  chatBox.appendChild(div);
  chatBox.scrollTop = chatBox.scrollHeight;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (m) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#039;"
  }[m]));
}

function stopAllSpeech() {
  window.speechSynthesis.cancel();

  if (currentAudio) {
    try {
      currentAudio.pause();
      currentAudio.currentTime = 0;
    } catch (e) {}
    currentAudio = null;
  }
}

async function checkHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    healthBox.innerText = `Ollama: ${data.ollama_ok ? "Connected" : "Not connected"} | Model: ${data.ollama_model} | Piper: ${data.piper_configured ? "Ready" : "Browser TTS fallback"}`;
  } catch (e) {
    healthBox.innerText = "Health check failed";
  }
}

function selectMode(newMode) {
  mode = newMode;
  fastModeCard.classList.toggle("selected", mode === "fast");
  localModeCard.classList.toggle("selected", mode === "local");
}

document.querySelectorAll("input[name='mode']").forEach(input => {
  input.addEventListener("change", (e) => selectMode(e.target.value));
});

async function speakText(text) {
  if (!text.trim()) return;

  stopAllSpeech();

  // Try local Piper TTS first. If unavailable, use browser TTS.
  try {
    const res = await fetch("/api/tts", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({text})
    });

    if (res.ok) {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      currentAudio = new Audio(url);
      await currentAudio.play();
      return;
    }
  } catch (e) {}

  currentUtterance = new SpeechSynthesisUtterance(text);
  currentUtterance.lang = "hi-IN";
  currentUtterance.rate = 1.08;
  currentUtterance.pitch = 1;
  window.speechSynthesis.speak(currentUtterance);
}

async function sendToAgent(userText) {
  if (!userText || !userText.trim() || isProcessing) return;

  isProcessing = true;
  setStatus("Agent thinking...");
  replyBox.classList.remove("muted");
  replyBox.innerText = "";

  addChat("user", userText);
  history.push({ role: "user", content: userText });

  const res = await fetch("/api/chat-stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: userText, history })
  });

  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  let fullReply = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    const token = decoder.decode(value);
    fullReply += token;
    replyBox.innerText = fullReply;
  }

  addChat("agent", fullReply);
  history.push({ role: "assistant", content: fullReply });

  // Speak only after full reply is ready, so voice does not cut.
  await speakText(fullReply);

  isProcessing = false;
  if (isRunning) setStatus("Listening...");
}

function startFastMode() {
  if (!SpeechRecognition) {
    alert("Fast mode needs Google Chrome speech recognition. Use Local On-Prem Mode instead.");
    return;
  }

  recognition = new SpeechRecognition();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = "hi-IN";

  recognition.onstart = () => {
    setStatus("Listening...");
  };

  recognition.onresult = (event) => {
    let interim = "";
    let finalText = "";

    // Barge-in: if user speaks while AI is speaking, stop AI audio immediately.
    stopAllSpeech();

    for (let i = event.resultIndex; i < event.results.length; i++) {
      const text = event.results[i][0].transcript;
      if (event.results[i].isFinal) {
        finalText += text + " ";
      } else {
        interim += text;
      }
    }

    transcriptBox.classList.remove("muted");
    transcriptBox.innerText = (finalText || interim || transcriptBox.innerText).trim();

    if (finalText.trim()) {
      sendToAgent(finalText.trim());
    }
  };

  recognition.onerror = (event) => {
    console.error("Speech recognition error:", event.error);
    setStatus("Speech error: " + event.error);
  };

  recognition.onend = () => {
    if (isRunning && mode === "fast") {
      try {
        recognition.start();
      } catch (e) {}
    }
  };

  recognition.start();
}

async function startLocalMode() {
  micStream = await navigator.mediaDevices.getUserMedia({audio: true});
  audioContext = new AudioContext();
  const source = audioContext.createMediaStreamSource(micStream);
  analyser = audioContext.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);

  mediaRecorder = new MediaRecorder(micStream, {mimeType: "audio/webm"});
  chunks = [];

  mediaRecorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };

  mediaRecorder.onstop = async () => {
    const blob = new Blob(chunks, {type: "audio/webm"});
    chunks = [];
    recordingStarted = false;
    speakingDetected = false;
    silenceStart = null;

    if (blob.size < 3000) return;

    await handleLocalAudio(blob);
  };

  setStatus("Listening with local VAD...");
  vadTimer = setInterval(vadLoop, 80);
}

function vadLoop() {
  if (!analyser || !isRunning || mode !== "local") return;

  const data = new Uint8Array(analyser.fftSize);
  analyser.getByteTimeDomainData(data);

  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const normalized = (data[i] - 128) / 128;
    sum += normalized * normalized;
  }

  const rms = Math.sqrt(sum / data.length);
  const isVoice = rms > 0.035; // Adjust between 0.025 and 0.06 depending on mic/noise.

  if (isVoice) {
    stopAllSpeech(); // barge-in
    silenceStart = null;

    if (!recordingStarted && !isProcessing) {
      chunks = [];
      mediaRecorder.start();
      recordingStarted = true;
      speakingDetected = true;
      transcriptBox.classList.remove("muted");
      transcriptBox.innerText = "Listening...";
    }
  } else if (recordingStarted) {
    if (!silenceStart) silenceStart = Date.now();

    if (Date.now() - silenceStart > 750) {
      try {
        mediaRecorder.stop();
      } catch (e) {}
    }
  }
}

async function handleLocalAudio(blob) {
  if (isProcessing) return;

  setStatus("Transcribing locally...");
  transcriptBox.innerText = "Transcribing...";

  const formData = new FormData();
  formData.append("file", blob, "speech.webm");

  try {
    const res = await fetch("/api/transcribe", {
      method: "POST",
      body: formData
    });

    const data = await res.json();
    const text = (data.text || "").trim();

    if (!text) {
      transcriptBox.innerText = "Could not understand. Please speak again.";
      setStatus("Listening...");
      return;
    }

    transcriptBox.innerText = text;
    await sendToAgent(text);
  } catch (e) {
    console.error(e);
    transcriptBox.innerText = "Local STT failed.";
    setStatus("Error");
  }
}

function startCall() {
  isRunning = true;
  startBtn.disabled = true;
  stopBtn.disabled = false;
  stopAllSpeech();

  transcriptBox.classList.remove("muted");
  replyBox.classList.remove("muted");
  transcriptBox.innerText = "Listening...";
  replyBox.innerText = "Waiting...";

  if (mode === "fast") {
    startFastMode();
  } else {
    startLocalMode();
  }
}

function stopCall() {
  isRunning = false;
  isProcessing = false;
  startBtn.disabled = false;
  stopBtn.disabled = true;
  setStatus("Stopped");
  stopAllSpeech();

  if (recognition) {
    try { recognition.stop(); } catch (e) {}
    recognition = null;
  }

  if (vadTimer) {
    clearInterval(vadTimer);
    vadTimer = null;
  }

  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    try { mediaRecorder.stop(); } catch (e) {}
  }

  if (micStream) {
    micStream.getTracks().forEach(t => t.stop());
    micStream = null;
  }

  if (audioContext) {
    try { audioContext.close(); } catch (e) {}
    audioContext = null;
  }
}

function resetDemo() {
  stopCall();
  history = [];
  chatBox.innerHTML = "";
  transcriptBox.innerText = "Waiting...";
  replyBox.innerText = "Waiting...";
  transcriptBox.classList.add("muted");
  replyBox.classList.add("muted");
  setStatus("Ready");
}

startBtn.onclick = startCall;
stopBtn.onclick = stopCall;
resetBtn.onclick = resetDemo;

checkHealth();

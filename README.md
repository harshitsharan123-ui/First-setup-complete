# SalesPyper Real-Time On-Prem Voice Agent Demo

This is a laptop browser demo for a real estate AI voice agent.

It supports two modes:

1. **Fast Real-Time Demo Mode**
   - Browser live speech recognition
   - Local Ollama LLM
   - Browser voice output
   - Barge-in: user speech interrupts AI speech

2. **Local On-Prem Mode**
   - Browser mic audio
   - Local VAD-style speech detection
   - Local faster-whisper STT
   - Local Ollama LLM
   - Optional local Piper TTS
   - Browser TTS fallback if Piper is not configured

## What this demonstrates

- Real-time voice-agent experience
- Local open-source LLM through Ollama
- Voice activity detection logic
- Barge-in/interruption handling
- Hindi/English/Hinglish real estate sales flow
- Browser demo for client presentation

## Install

### 1. Install and run Ollama

```bash
ollama pull qwen2.5:3b
ollama serve
```

If you want better quality and your laptop is powerful:

```bash
ollama pull qwen2.5:7b
```

Then change `OLLAMA_MODEL` in `.env`.

### 2. Create Python environment

```bash
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
```

### 3. Create `.env`

Copy `.env.example` and rename it to `.env`.

For fastest demo:

```env
OLLAMA_MODEL=qwen2.5:3b
OLLAMA_URL=http://localhost:11434
WHISPER_MODEL=base
PIPER_EXE=
PIPER_MODEL=
```

### 4. Run server

```bash
uvicorn app:app --reload --port 8000
```

Open Chrome:

```text
http://127.0.0.1:8000
```

## Recommended demo mode for tomorrow

Use **Fast Real-Time Demo Mode** first. It has the lowest latency.

Say:

```text
Mujhe 2 BHK chahiye near Indore.
```

Then interrupt the agent while it is speaking by saying:

```text
Price kya hai?
```

The agent speech should stop and respond to your interruption.

## For local TTS using Piper

1. Download Piper for Windows from the official Piper releases.
2. Download a voice model, for example an Indian English or Hindi voice if available.
3. Set the paths in `.env`:

```env
PIPER_EXE=C:\path\to\piper.exe
PIPER_MODEL=C:\path\to\voice.onnx
```

If Piper is not configured, the app automatically uses browser TTS.

## Important

This is a practical demo, not final production telephony. Production deployment should use:
- Streaming STT
- Local TTS
- WebRTC
- Proper VAD
- Barge-in logic
- Conversation memory
- CRM integration
- Call recording and logs

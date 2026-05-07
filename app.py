import os
import json
import tempfile
import subprocess
import wave
from pathlib import Path

import requests
from fastapi import FastAPI, UploadFile, File
from fastapi.responses import HTMLResponse, StreamingResponse, JSONResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from faster_whisper import WhisperModel


def load_env_file():
    env_path = Path(".env")
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip())


load_env_file()

app = FastAPI(title="SalesPyper Realtime Voice Agent Demo")
app.mount("/public", StaticFiles(directory="public"), name="public")

OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen2.5:3b")
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://localhost:11434").rstrip("/")
WHISPER_MODEL_NAME = os.getenv("WHISPER_MODEL", "base")
PIPER_EXE = os.getenv("PIPER_EXE", "").strip()
PIPER_MODEL = os.getenv("PIPER_MODEL", "").strip()

# Load local STT only once. This may take time on first server start.
whisper_model = WhisperModel(WHISPER_MODEL_NAME, device="cpu", compute_type="int8")

SYSTEM_PROMPT = """
You are Deepak, a polite, natural, human-like AI sales Agent for two way general communication.

Language:
- If user speaks Hindi, reply in natural Hindi/Hinglish.
- If user speaks English, reply in simple English.
- Keep responses short and voice-friendly.

Rules:
- Ask only one question at a time.
- Do not over-explain.
- Do not guarantee investment return.
- Do not mention that you are an AI unless asked.
- Sound like a real sales person, not a bot.
"""


class ChatRequest(BaseModel):
    message: str
    history: list[dict] = []


class TTSRequest(BaseModel):
    text: str


@app.get("/", response_class=HTMLResponse)
def home():
    return Path("public/index.html").read_text(encoding="utf-8")


@app.get("/api/health")
def health():
    ollama_ok = False
    try:
        r = requests.get(f"{OLLAMA_URL}/api/tags", timeout=3)
        ollama_ok = r.status_code == 200
    except Exception:
        pass

    return {
        "ok": True,
        "ollama_ok": ollama_ok,
        "ollama_model": OLLAMA_MODEL,
        "whisper_model": WHISPER_MODEL_NAME,
        "piper_configured": bool(PIPER_EXE and PIPER_MODEL),
    }


@app.post("/api/transcribe")
async def transcribe(file: UploadFile = File(...)):
    suffix = Path(file.filename or "audio.webm").suffix or ".webm"

    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as temp_audio:
        temp_audio.write(await file.read())
        audio_path = temp_audio.name

    try:
        segments, info = whisper_model.transcribe(
            audio_path,
            language=None,
            vad_filter=True,
            beam_size=1,
            condition_on_previous_text=False,
        )
        text = " ".join([s.text.strip() for s in segments]).strip()
        return {"text": text}
    except Exception as e:
        return JSONResponse(
            status_code=500,
            content={"error": f"Transcription failed: {str(e)}"},
        )
    finally:
        try:
            os.remove(audio_path)
        except Exception:
            pass


@app.post("/api/chat-stream")
def chat_stream(req: ChatRequest):
    compact_history = ""
    for item in req.history[-6:]:
        role = item.get("role", "user")
        content = item.get("content", "")
        compact_history += f"{role}: {content}\n"

    prompt = f"""
{SYSTEM_PROMPT}

Recent conversation:
{compact_history}

Customer said:
{req.message}

Reply as Deepak in natural call style.
"""

    def generate():
        try:
            response = requests.post(
                f"{OLLAMA_URL}/api/generate",
                json={
                    "model": OLLAMA_MODEL,
                    "prompt": prompt,
                    "stream": True,
                    "keep_alive": "30m",
                    "options": {
                        "temperature": 0.35,
                        "top_p": 0.8,
                        "num_predict": 75,
                        "num_ctx": 2048,
                    },
                },
                stream=True,
                timeout=120,
            )
            response.raise_for_status()

            for line in response.iter_lines():
                if not line:
                    continue
                try:
                    data = json.loads(line.decode("utf-8"))
                    token = data.get("response", "")
                    if token:
                        yield token
                except Exception:
                    continue

        except Exception as e:
            yield "Sorry, system me thoda issue aa raha hai. Kya aap dobara bol sakte hain?"

    return StreamingResponse(generate(), media_type="text/plain")


@app.post("/api/tts")
def tts(req: TTSRequest):
    if not PIPER_EXE or not PIPER_MODEL:
        return JSONResponse(
            status_code=501,
            content={"error": "Piper not configured. Browser TTS fallback should be used."},
        )

    if not Path(PIPER_EXE).exists():
        return JSONResponse(status_code=500, content={"error": "PIPER_EXE path does not exist."})

    if not Path(PIPER_MODEL).exists():
        return JSONResponse(status_code=500, content={"error": "PIPER_MODEL path does not exist."})

    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=".wav") as wav_file:
            wav_path = wav_file.name

        cmd = [PIPER_EXE, "--model", PIPER_MODEL, "--output_file", wav_path]
        proc = subprocess.run(
            cmd,
            input=req.text,
            text=True,
            capture_output=True,
            timeout=60,
        )

        if proc.returncode != 0:
            return JSONResponse(
                status_code=500,
                content={"error": proc.stderr or "Piper TTS failed."},
            )

        return FileResponse(wav_path, media_type="audio/wav", filename="reply.wav")

    except Exception as e:
        return JSONResponse(status_code=500, content={"error": f"TTS failed: {str(e)}"})

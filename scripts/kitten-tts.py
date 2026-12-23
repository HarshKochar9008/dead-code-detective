# /// script
# requires-python = ">=3.10,<3.14"
# dependencies = ["kittenml==0.9.9", "onnxruntime", "espeakng_loader", "phonemizer", "soundfile", "numpy", "huggingface_hub"]
# [tool.uv]
# # kittenml lists torch and the whole KittenTTS 2 stack; its 0.8 ONNX models need only the packages above.
# dependency-metadata = [{ name = "kittenml", version = "0.9.9", requires-dist = [] }]
# ///
"""A free local voice for the morning report: KittenTTS 0.8 on the CPU, behind an OpenAI-compatible speech API.

    npm run voice               # or: uv run scripts/kitten-tts.py --port 4311 --model kitten-tts-mini-0.8

npm start runs it too, with the port and model of VOICE_URL and VOICE_MODEL, when VOICE_MODEL is one of MODELS.

It answers POST /v1/audio/speech on 127.0.0.1 only, as makeVoiceNote in packages/crew/src/voice-note.ts sends it:
JSON with model, voice, input and speed, and a WAV back. The model is downloaded from Hugging Face on the first start.
"""
import argparse
import contextlib
import io
import json
from http.server import BaseHTTPRequestHandler, HTTPServer

MODELS = ("kitten-tts-mini-0.8", "kitten-tts-micro-0.8", "kitten-tts-nano-0.8")
DEFAULT_VOICE = "Jasper"
SAMPLE_RATE = 24_000
MAX_BODY = 1_000_000


def speech_request(body, model):
    """The words, voice and speed asked for, or a ValueError that says what is wrong.

    >>> speech_request({"model": "m", "input": "Hi.", "voice": "Luna", "speed": 1.5, "response_format": "wav"}, "m")
    ('Hi.', 'Luna', 1.5)
    >>> speech_request({"input": "Hi."}, "m")
    ('Hi.', 'Jasper', 1.0)
    >>> speech_request({"model": "tts-1", "input": "Hi."}, "m")
    Traceback (most recent call last):
    ValueError: model must be m, the one this server runs
    >>> speech_request({"input": " "}, "m")
    Traceback (most recent call last):
    ValueError: input must be some words
    >>> speech_request({"input": "Hi.", "speed": 9}, "m")
    Traceback (most recent call last):
    ValueError: speed must be from 0.25 to 4
    >>> speech_request({"input": "Hi.", "response_format": "mp3"}, "m")
    Traceback (most recent call last):
    ValueError: response_format must be wav
    """
    if not isinstance(body, dict):
        raise ValueError("send a JSON object")
    if body.get("model", model) != model:
        raise ValueError(f"model must be {model}, the one this server runs")
    if body.get("response_format", "wav") != "wav":
        raise ValueError("response_format must be wav")
    text, voice, speed = body.get("input"), body.get("voice", DEFAULT_VOICE), body.get("speed", 1)
    if not isinstance(text, str) or not text.strip():
        raise ValueError("input must be some words")
    if not isinstance(voice, str):
        raise ValueError("voice must be a name, such as Jasper")
    if isinstance(speed, bool) or not isinstance(speed, (int, float)) or not 0.25 <= speed <= 4:
        raise ValueError("speed must be from 0.25 to 4")
    return text, voice, float(speed)


class Speech(BaseHTTPRequestHandler):
    model = ""
    tts = None

    def do_POST(self):
        if self.path != "/v1/audio/speech":
            self.answer(404, "application/json", json.dumps({"error": {"message": "only POST /v1/audio/speech"}}).encode())
            return
        try:
            length = int(self.headers.get("content-length") or 0)
            if not 0 < length <= MAX_BODY:
                raise ValueError("send a JSON body of at most 1 MB")
            text, voice, speed = speech_request(json.loads(self.rfile.read(length)), self.model)
            # kittenml says which voices there are when the name is not one of them.
            audio = self.tts.generate(text, voice=voice, speed=speed)
        except ValueError as error:
            self.answer(400, "application/json", json.dumps({"error": {"message": str(error)}}).encode())
            return
        wav = io.BytesIO()
        soundfile.write(wav, audio, SAMPLE_RATE, format="WAV", subtype="PCM_16")
        self.answer(200, "audio/wav", wav.getvalue())

    def answer(self, status, kind, data):
        self.send_response(status)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, default=4311)
    parser.add_argument("--model", choices=MODELS, default=MODELS[0])
    args = parser.parse_args()

    import soundfile
    from kittenml import KittenTTS

    Speech.model, Speech.tts = args.model, KittenTTS(f"KittenML/{args.model}")
    print(f"KittenTTS {args.model} is ready: VOICE_URL=http://127.0.0.1:{args.port}/v1", flush=True)
    # One request at a time: the model is not shared between threads. Ctrl+C, as npm start sends it, ends it quietly.
    with contextlib.suppress(KeyboardInterrupt):
        HTTPServer(("127.0.0.1", args.port), Speech).serve_forever()

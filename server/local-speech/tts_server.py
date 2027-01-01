import io
import json
import os
import wave
from piper.voice import PiperVoice
from service import serve

path = os.getenv("LOCAL_TTS_VOICE") or "/opt/ai-repetitor/voices/ru_RU-natasha-medium.onnx"
voice = PiperVoice.load(path)


def synthesize(data, _):
    payload = json.loads(data)
    text = payload["text"]
    if not isinstance(text, str) or not 0 < len(text) <= 8000 or payload.get("voice", path) != path:
        raise ValueError()
    audio = io.BytesIO()
    with wave.open(audio, "wb") as output:
        voice.synthesize(text, output)
    return "audio/wav", audio.getvalue()


serve(8792, synthesize, 65536)

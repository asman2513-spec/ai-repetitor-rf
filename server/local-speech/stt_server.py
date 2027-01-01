import io
import json
import os
import numpy as np
from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio
from service import serve

model = WhisperModel(os.getenv("LOCAL_STT_MODEL", "small"), device="cpu",
                     compute_type="int8", local_files_only=True,
                     download_root="/var/lib/ai-repetitor-speech/models")


def transcribe(data, headers):
    if headers.get("X-Audio-Format") == "oggopus":
        samples = decode_audio(io.BytesIO(data), sampling_rate=16000)
    else:
        rate = int(headers.get("X-Sample-Rate", "16000"))
        if rate not in (8000, 16000, 48000):
            raise ValueError()
        samples = np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768
        if rate != 16000:
            samples = np.interp(np.arange(0, len(samples), rate / 16000),
                                np.arange(len(samples)), samples).astype(np.float32)
    if len(samples) > 480000:
        raise ValueError()
    segments, _ = model.transcribe(samples, language="ru", vad_filter=True, beam_size=3)
    text = " ".join(s.text.strip() for s in segments)
    return "application/json", json.dumps({"text": text}).encode()


serve(8791, transcribe, 2880000)

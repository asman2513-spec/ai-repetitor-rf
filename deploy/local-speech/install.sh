#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
model=${1:-small}
case "$model" in small|medium) ;; *) exit 2 ;; esac
root=/opt/ai-repetitor/server/local-speech
cache=/var/lib/ai-repetitor-speech/models
id ai-speech >/dev/null 2>&1 || useradd --system --home-dir /var/lib/ai-repetitor-speech --create-home --shell /usr/sbin/nologin ai-speech
install -d -o ai-speech "$cache"
python3 -m venv "$root/venv"
"$root/venv/bin/pip" install 'numpy<2' 'faster-whisper==1.1.1' 'piper-tts==1.2.0'
runuser -u ai-speech -- "$root/venv/bin/python" -c 'from faster_whisper.utils import download_model
import sys
download_model(sys.argv[1],cache_dir=sys.argv[2])' "$model" "$cache"
if [[ ! -e /etc/ai-repetitor-speech.conf ]]; then
  printf 'LOCAL_STT_MODEL=%s\nLOCAL_TTS_VOICE=/opt/ai-repetitor/voices/ru_RU-natasha-medium.onnx\n' "$model" >/etc/ai-repetitor-speech.conf
fi
install -m 644 ai-repetitor-{stt,tts}.service /etc/systemd/system/
systemctl daemon-reload

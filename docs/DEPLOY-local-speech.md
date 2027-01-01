# Локальная речь · 0.5.0

Инструкция для администратора Linux с systemd. Установка отдельная, по умолчанию сервер использует Yandex SpeechKit. Локальные процессы слушают только 127.0.0.1. Node и службы должны видеть один loopback. Не публикуйте порты через nginx или Docker. При откате текст или запись уйдут в SpeechKit, если настроены его ключи. Учитывайте это при выборе режима обработки данных.

## Подготовка

1. Разместите дерево проекта в /opt/ai-repetitor. Проверьте права чтения и прохода к server/local-speech для отдельного системного пользователя ai-speech. Нужны Python 3.11 с venv, libgomp, runuser, сеть для загрузки зависимостей и модели на этапе установки.
2. По умолчанию используется голос Piper ru_RU-natasha-medium (Наташа), SOVA-TTS, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Отдельно получите модель с разрешением на нужное коммерческое использование. Проверьте карточку модели, условия распространения голоса и зависимостей, сохраните лицензии. Установщик не скачивает голос. Положите модель в /opt/ai-repetitor/voices/ru_RU-natasha-medium.onnx и её конфигурацию рядом в ru_RU-natasha-medium.onnx.json. Выберите голос того же семейства, что и резервный YANDEX_VOICE. При смене движка тембр может отличаться.
3. Проверьте скрипт и версии зависимостей на стенде. Он создаёт пользователя, виртуальное окружение и кэш, загружает модель faster-whisper для CPU, устанавливает юниты без запуска. Используется классический Piper 1.2.0. Для medium замените small в команде.

```bash
cd /opt/ai-repetitor
sudo bash deploy/local-speech/install.sh small
sudo systemd-analyze verify /etc/systemd/system/ai-repetitor-{stt,tts}.service
```

В /etc/ai-repetitor-speech.conf должны быть только LOCAL_STT_MODEL и LOCAL_TTS_VOICE с выбранными значениями. При повторной установке файл сохраняется. Кэш моделей расположен в /var/lib/ai-repetitor-speech/models. Службы работают без доступа во внешнюю сеть. Не передавайте им секреты приложения.

## Включение на стенде

```bash
sudo systemctl enable --now ai-repetitor-stt ai-repetitor-tts
systemctl is-active ai-repetitor-stt ai-repetitor-tts
```

Проверьте службы напрямую. Тест синтеза отбрасывает звук. Ответ STT для секунды тишины обычно содержит пустой text.

```bash
head -c 32000 /dev/zero | curl -fsS --max-time 20 --data-binary @- -H 'X-Audio-Format: lpcm' -H 'X-Sample-Rate: 16000' http://127.0.0.1:8791/
curl -fsS --max-time 20 -o /dev/null -H 'Content-Type: application/json' --data '{"text":"Начнём урок."}' http://127.0.0.1:8792/
```

В окружении Node задайте нужные провайдеры независимо и перезапустите приложение после проверки служб.

```ini
STT_PROVIDER=local
LOCAL_STT_URL=http://127.0.0.1:8791
LOCAL_STT_TIMEOUT_MS=8000
TTS_PROVIDER=local
LOCAL_TTS_URL=http://127.0.0.1:8792
LOCAL_TTS_TIMEOUT_MS=8000
LOCAL_TTS_VOICE=/opt/ai-repetitor/voices/ru_RU-natasha-medium.onnx
```

Модель STT выбирает Python по LOCAL_STT_MODEL в конфигурации службы. Распознавание принимает LPCM mono signed 16-bit little-endian и Ogg Opus, приводит к 16 кГц, применяет VAD. Piper возвращает WAV. Для смены голоса синхронно обновите путь в обоих окружениях и перезапустите TTS и Node между занятиями.

## Отказы и возврат

Событие speech_fallback содержит тип операции, целевой движок и категорию причины. При таймауте или ошибке STT следующая запись снова идёт в локальный сервис. После сбоя Piper приложение закрепляет SpeechKit за сеансом ученика, если резерв настроен. Для возврата к Piper откройте новый сеанс после восстановления службы. Без доступного резерва используйте текст. Поле speechReady показывает конфигурацию, работоспособность служб проверяйте отдельно.

Для полного возврата установите STT_PROVIDER=yandex и TTS_PROVIDER=yandex, проверьте наличие настроек SpeechKit в защищённом окружении и перезапустите Node. После переключения можно остановить обе локальные службы. Статистика успешных запросов видна в /owner/ после авторизации.

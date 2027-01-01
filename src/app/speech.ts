import { personal, PRIVATE } from "./mode.ts";
import { personalSpeech } from "./personal.ts";
import { studentFetch } from "./account-client.ts";
import { prepareForSpeech, stripStress } from "../../server/speech-preprocess.mjs";
import { explainMic, type MicFacts } from "./mic-reason.ts";
import { apiUrl } from "./server-client.ts";

import { speechPcm } from "./voice-pcm.ts";

export type ListenMode = "hold" | "free";

export function shouldFinishOnIdle(free: boolean, idleMs: number): boolean {
  return !free && idleMs >= 9000;
}

export function stopMediaRecorder(recorder: { state: string; stop(): void } | null | undefined): void {
  try {
    if (recorder?.state === "recording") recorder.stop();
  } catch {
    // WebView2 can throw InvalidStateError after the stream has already ended.
  }
}

export interface SpeechHandlers {
  onLevel?: (level: number) => void;
  onCapture?: (active: boolean) => void;
  onTranscribe?: (active: boolean) => void;
  onInterim: (text: string) => void;
  onFinal: (text: string, reliable?: boolean) => void;
  onError: (message: string, recoverable?: boolean) => void;
  onEmpty?: () => void;
  onBarge: () => void;
  onEnd: () => void;
}

export interface SpeakHandlers {
  onUnavailable?: () => void;
  onStart?: () => void;
  onEnd?: () => void;
}

interface RecognitionLike extends EventTarget {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

interface RecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string; confidence?: number } }>;
}

function recognitionCtor(): (new () => RecognitionLike) | null {
  const host = window as Window & {
    SpeechRecognition?: new () => RecognitionLike;
    webkitSpeechRecognition?: new () => RecognitionLike;
  };
  return host.SpeechRecognition ?? host.webkitSpeechRecognition ?? null;
}

export interface VoiceEngine {
  mode: ListenMode;
  setMode(mode: ListenMode): void;
  setRoute(base: string, speechReady: boolean, hwid: () => string): void;
  useBrowserSpeech(): void;
  setAuthorization(read: (base: string) => Promise<string | undefined>): void;
  setActive(read: () => boolean): void;
  setSpeaking(read: () => boolean): void;
  prepareAudio(): void;
  explain(): string;
  stopListen(): void;
  stopSpeak(): void;
  holdStart(handlers: SpeechHandlers): Promise<void>;
  holdEnd(): void;
  freeStart(handlers: SpeechHandlers): Promise<void>;
  speak(text: string, handlers?: SpeakHandlers, append?: boolean, rate?: number): void;
}

export function createVoiceEngine(onDenied?: (message:string)=>void, onFallback?: (provider:"yandex"|"local")=>void): VoiceEngine {
  const Ctor = recognitionCtor();
  const facts: MicFacts = {
    secure: window.isSecureContext,
    permission: "unknown",
    webSpeech: Boolean(Ctor),
    speechServer: false,
  };
  let mode: ListenMode = "free";
  let base = "";
  let authorize: ((base: string) => Promise<string | undefined>) | undefined;
  let speechReady = false;
  let browserAllowed = false;
  let speaking = () => false;
  let active = () => false;
  let listenAbort = new AbortController();
  let speakAbort: AbortController | null = null;
  let listenGen = 0;
  let armed = false;
  let stream: MediaStream | null = null;
  let context: AudioContext | undefined;
  let loadProcessor: Promise<boolean> | undefined;
  let idleContext: number | undefined;
  let recognition: RecognitionLike | null = null;
  let closeGraph: (() => void) | undefined;
  let finishRecording: (() => void) | undefined;
  let currentHandlers: SpeechHandlers | undefined;
  let speakGen = 0;
  let audio: HTMLAudioElement | null = null;
  let audioUrl = "";
  let playback = Promise.resolve();
  const preparing: Promise<Blob | null>[] = [];

  const canListen = (token: number) => token === listenGen && active();

  function releaseStream(): void {
    closeGraph?.();
    closeGraph = undefined;
    finishRecording = undefined;
    currentHandlers?.onLevel?.(0);
    currentHandlers?.onCapture?.(false);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
  }

  function stopListen(): void {
    armed = false;
    listenGen += 1;
    listenAbort.abort();
    listenAbort = new AbortController();
    try {
      recognition?.abort();
    } catch {
      /* уже остановлено */
    }
    recognition = null;
    releaseStream();
    currentHandlers?.onTranscribe?.(false);
    currentHandlers = undefined;
    if (context?.state === "running" && context.suspend) void context.suspend().catch(() => {});
  }

  async function openMic(token: number, current: SpeechHandlers): Promise<boolean> {
    if (!canListen(token)) return false;
    facts.secure = window.isSecureContext;
    if (!facts.secure) {
      current.onError(explainMic(facts));
      current.onEnd();
      return false;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      current.onError(explainMic({ ...facts, webSpeech: false }));
      current.onEnd();
      return false;
    }
    try {
      const opened = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      if (!canListen(token) || !armed) {
        opened.getTracks().forEach((track) => track.stop());
        return false;
      }
      stream = opened;
      currentHandlers = current;
      facts.permission = "granted";
      facts.lastError = undefined;
      return true;
    } catch (error) {
      if (!canListen(token)) return false;
      const name = error instanceof DOMException ? error.name : "";
      if (name === "NotAllowedError" || name === "SecurityError") facts.permission = "denied";
      facts.lastError = name === "NotAllowedError" || name === "SecurityError" ? "not-allowed" : (name === "NotFoundError" ? "audio-capture" : name || "audio-capture");
      current.onError(explainMic(facts));
      current.onEnd();
      return false;
    }
  }

  async function transcribe(audio: ArrayBuffer | Blob, token: number, current: SpeechHandlers, heard: boolean, started: number): Promise<void> {
    const signal = AbortSignal.any([listenAbort.signal, AbortSignal.timeout(45_000)]);
    try {
      const target = base;
      const opus = audio instanceof Blob;
      const authorization = await authorize?.(target);
      if (!canListen(token) || target !== base) return;
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = target === PRIVATE ? await personalSpeech("stt",audio,signal) : await studentFetch(target, apiUrl(target, "/api/stt"), {
          method: "POST",
          headers: {
            "Content-Type": opus ? "audio/ogg" : "application/octet-stream",
            ...(authorization ? { Authorization: authorization } : {}),
            "X-Audio-Format": opus ? "oggopus" : "lpcm",
            ...(opus ? {} : { "X-Sample-Rate": "16000" }),
          },
          body: audio,
          signal,
          redirect: "error",
        });
        const data = (await response.json()) as { text?: string; message?: string; error?: string; available?: boolean; retryAfterMs?: number };
        if (!canListen(token)) return;
        if (!response.ok || data.available === false) {
          if (response.status === 403 && onDenied) {
            onDenied(data.error || "Доступ ограничен.");
            return;
          }
          if (response.status === 503 && data.available === false) {
            facts.speechServer = false;
            speechReady = false;
          }
          current.onError(response.status === 429 ? "Лимит речи. Повторите через минуту или напишите ответ." :
            [401,403].includes(response.status) ? "Проверьте вход и доступ к уроку. Можно ответить текстом." : data.error || data.message || explainMic(facts), response.status >= 500 && data.available !== false);
          return;
        }
        console.info("voice_timing", { stage: "recording_to_transcript", ms: Math.round(performance.now() - started) });
        const text = data.text?.trim();
        if (text) {
          stopListen();
          current.onEnd();
          current.onFinal(text, heard);
        } else if (!data.error && heard && attempt === 0) {
          if (data.retryAfterMs) {
            await new Promise<void>(resolve => {
              const done = () => {
                window.clearTimeout(timer);
                signal.removeEventListener("abort", done);
                resolve();
              };
              const timer = window.setTimeout(done, data.retryAfterMs);
              signal.addEventListener("abort", done, { once: true });
            });
          }
          if (!canListen(token) || target !== base) return;
          continue;
        } else if (!data.error && mode === "free" && current.onEmpty) {
          stopListen();
          current.onEnd();
          current.onEmpty();
        } else current.onError(data.error || "Не расслышал. Повторите или напишите ответ.");
        return;
      }
    } catch {
      if (!canListen(token)) return;
      current.onError("Связь прервалась. Повторите ответ или напишите его.", true);
    } finally {
      if (canListen(token)) current.onTranscribe?.(false);
    }
  }

  // Called from a user gesture as well as at capture time. Reuse the unlocked
  // context across tutor turns, including turns started by a playback event.
  function prepareAudio() {
    context ??= new AudioContext();
    if (context.state !== "running") void context.resume().catch(() => {});
    window.clearTimeout(idleContext);
    if (!armed && context.suspend) idleContext = window.setTimeout(() => {
      if (!armed && context?.state === "running") void context.suspend().catch(() => {});
    }, 5000);
  }

  function startVad(token: number, current: SpeechHandlers, kind: ListenMode, loaded: boolean): void {
    if (!stream || !context) return;
    const ctx = context;
    const source = ctx.createMediaStreamSource(stream);
    const worklet = loaded ? new AudioWorkletNode(ctx,"lesson-capture", {
      numberOfInputs:1, numberOfOutputs:1, channelCount:1, channelCountMode:"explicit",
    }) : undefined;
    const fallback = worklet ? undefined : ctx.createScriptProcessor(1024,1,1);
    const processor = worklet ?? fallback!;
    const free = kind === "free";
    const frames: Float32Array[] = [];
    const lead: Float32Array[] = [];
    let recording = !free;
    let duration = 0;
    let voiced = 0;
    let consecutive = 0;
    let silence = 0;
    let idle = 0;
    let noise = 0.003;
    let echoGuard = 0;
    let wasSpeaking = false;
    let browserText = "";
    let browserFinal = "";
    let confident = true;
    let waitingForBrowser = false;
    let timer: number | undefined;
    const native = browserAllowed && !speechReady && Ctor ? new Ctor() : null;

    // Delay the recorder input in free mode so VAD can confirm speech without
    // clipping the opening syllable or recording the whole wait for an answer.
    let recorder: MediaRecorder | undefined;
    let delay: DelayNode | undefined;
    let destination: MediaStreamAudioDestinationNode | undefined;
    let encoded: Promise<Blob | null> | undefined;
    const opusMime = "audio/ogg;codecs=opus";
    if (!native && typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported?.(opusMime)) {
      try {
        destination = ctx.createMediaStreamDestination();
        destination.channelCount = 1;
        delay = ctx.createDelay(1);
        delay.delayTime.value = free ? 0.32 : 0;
        source.connect(delay).connect(destination);
        recorder = new MediaRecorder(destination.stream, { mimeType: opusMime, audioBitsPerSecond: 32000 });
        const chunks: Blob[] = [];
        const encoder = recorder;
        encoded = new Promise(resolve => {
          encoder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
          encoder.onerror = () => resolve(null);
          encoder.onstop = () => resolve(chunks.length ? new Blob(chunks, { type: "audio/ogg" }) : null);
        });
      } catch { recorder = undefined; }
    }
    function startEncoder() {
      try { recorder?.start(); } catch { recorder = undefined; }
    }
    if (!free) startEncoder();

    function end() {
      if (!canListen(token)) return;
      stopListen();
      current.onEnd();
    }
    function deliverBrowser() {
      if (!canListen(token)) return;
      const text = [browserFinal, browserText].join(" ").trim();
      end();
      if (voiced >= 120 && text) current.onFinal(text, Boolean(browserFinal) && !browserText && confident);
      else if (free && current.onEmpty) current.onEmpty();
      else if (voiced >= 120) current.onError("Не расслышал. Повторите или напишите ответ.");
    }
    function finish() {
      if (!armed || !canListen(token)) return;
      armed = false;
      // At the hard cutoff use the complete PCM buffer, including the delayed tail.
      const useOpus = recorder?.state === "recording" && duration < 30000;
      current.onTranscribe?.(true);
      releaseStream();
      if (native) {
        if (!recording || voiced < 120) { end(); return; }
        if (browserFinal && !browserText) { deliverBrowser(); return; }
        waitingForBrowser = true;
        timer = window.setTimeout(deliverBrowser, 1500);
        closeGraph = () => window.clearTimeout(timer);
        try { native.stop(); } catch { deliverBrowser(); }
        return;
      }
      if (!frames.length) {
        end();
        if (!free) current.onError("Запись слишком короткая. Удерживайте сферу, пока говорите.");
        return;
      }
      const started = performance.now();
      const send = async () => {
        const blob = useOpus ? await Promise.race([encoded, new Promise<null>(resolve => window.setTimeout(() => resolve(null), 1500))]) : null;
        if (canListen(token)) await transcribe(blob ?? speechPcm(frames, ctx.sampleRate), token, current, voiced >= 120, started);
      };
      void send().finally(() => { if (canListen(token)) end(); });
    }
    finishRecording = finish;
    closeGraph = () => {
      window.clearTimeout(timer);
      stopMediaRecorder(recorder);
      try { delay?.disconnect(); } catch { /* node already closed */ }
      try { destination?.stream.getTracks().forEach(track => track.stop()); } catch { /* stream ended */ }
      if (fallback) fallback.onaudioprocess = null;
      if (worklet) {
        worklet.port.onmessage = worklet.onprocessorerror = null;
        worklet.port.postMessage("stop");
        worklet.port.close();
      }
      try { source.disconnect(); } catch { /* already disconnected */ }
      try { processor.disconnect(); } catch { /* already disconnected */ }
    };
    // A suspended/blocked context cannot drive audio callbacks or VAD timers.
    timer = window.setTimeout(() => {
      if (!canListen(token)) return;
      end();
      current.onError("Браузер не запустил звук. Нажмите сферу, чтобы включить микрофон.");
    }, 3000);

    if (native) {
      recognition = native;
      native.lang = "ru-RU";
      native.continuous = true;
      native.interimResults = true;
      native.onresult = event => {
        if (!canListen(token) || !recording || speaking()) return;
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const piece = event.results[i];
          if (piece.isFinal) {
            browserFinal += " " + piece[0].transcript;
            const confidence = piece[0].confidence;
            if (confidence !== undefined && confidence < 0.65) confident = false;
          } else interim += piece[0].transcript;
        }
        browserText = interim;
        if (interim) current.onInterim(interim);
      };
      native.onerror = event => {
        if (!canListen(token) || event.error === "no-speech" || event.error === "aborted") return;
        facts.lastError = event.error;
        end();
        current.onError(explainMic(facts));
      };
      native.onend = () => {
        if (!canListen(token)) return;
        if (waitingForBrowser || recording) deliverBrowser();
        else if (armed) {
          try { native!.start(); } catch { end(); current.onError(explainMic(facts)); }
        }
      };
      native.start();
    }

    const consume = (block: Float32Array, rms: number) => {
      if (!canListen(token) || !armed) return;
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
        current.onCapture?.(true);
      }
      const ms = block.length * 1000 / ctx.sampleRate;
      current.onLevel?.(Math.min(1, rms * 4));
      const talking = speaking();
      if (talking !== wasSpeaking) {
        lead.length = 0;
        consecutive = 0;
        echoGuard = talking ? 280 : 120;
        if (!talking) { idle = 0; noise = Math.min(noise, 0.012); }
      }
      echoGuard = Math.max(0, echoGuard - ms);
      wasSpeaking = talking;
      // Seed the ambient floor during opening, while retaining the first syllable in lead.
      if (free && !recording && !talking && idle < 70) noise = Math.max(noise, Math.min(rms, 0.022));
      const loud = echoGuard === 0 && rms > Math.max(talking ? 0.065 : 0.009, noise * (talking ? 3.5 : 2.4));
      // Do not learn the child’s sustained voice as speaker leakage.
      if (!loud || (!recording && !talking)) {
        const weight = Math.min(1, ms / (rms < noise ? 220 : talking && echoGuard ? 180 : 1600));
        noise += weight * (rms - noise);
      }
      consecutive = loud ? consecutive + ms : 0;
      if (!recording) {
        idle = talking ? 0 : idle + ms;
        if (!native && echoGuard === 0) {
          lead.push(block.slice());
          if (lead.length > Math.ceil(320 / ms)) lead.shift();
        }
        if (consecutive < (talking ? 240 : 120)) {
          if (shouldFinishOnIdle(free, idle)) finish();
          return;
        }
        recording = true;
        startEncoder();
        frames.push(...lead);
        duration = lead.length * ms;
        voiced = consecutive;
        current.onBarge();
        if (!canListen(token)) return;
        current.onInterim("Слушаю…");
      } else {
        if (!native) frames.push(block.slice());
        duration += ms;
        if (loud) voiced += ms;
      }
      silence = loud ? 0 : silence + ms;
      if (duration >= 30000 || (free && silence >= 1100)) finish();
    };
    if (worklet) {
      const overload = () => {
        if (!canListen(token)) return;
        end();
        current.onError("Не удалось записать фразу полностью. Повторите или ответьте текстом.");
      };
      worklet.onprocessorerror = overload;
      worklet.port.onmessage = ({ data }) => {
        if (data.overflow) return overload();
        worklet.port.postMessage("ack");
        consume(data.block,data.rms);
      };
    } else if (fallback) {
      fallback.onaudioprocess = event => {
        const block = event.inputBuffer.getChannelData(0);
        let energy = 0;
        for (const sample of block) energy += sample * sample;
        consume(block,Math.sqrt(energy / block.length));
      };
    }
    source.connect(processor);
    // Silent output keeps Web Audio processing active.
    processor.connect(ctx.destination);
  }

  async function startListening(current: SpeechHandlers, kind: ListenMode) {
    stopListen();
    const token = listenGen;
    if (!canListen(token)) return;
    armed = true;
    try {
      if (!speechReady && !(browserAllowed && Ctor)) {
        stopListen();
        current.onError("Распознавание не включено. Напишите ответ или выберите речь браузера в настройках.");
        current.onEnd();
        return;
      }
      prepareAudio();
      let loaded = false;
      if (context?.audioWorklet && typeof AudioWorkletNode !== "undefined") {
        loadProcessor ??= context.audioWorklet.addModule(import.meta.env.BASE_URL + "lesson-capture.js").then(()=>true,()=>false);
        let timeout: number | undefined;
        try {
          loaded = await Promise.race([loadProcessor, new Promise<boolean>(resolve => {
            timeout = window.setTimeout(()=>resolve(false),1500);
          })]);
        } finally { window.clearTimeout(timeout); }
      }
      if (!canListen(token) || !armed) return;
      const permissionTimeout = window.setTimeout(() => {
        if (!canListen(token)) return;
        stopListen();
        current.onError("Истекло время ожидания микрофона. Повторите или ответьте текстом.");
        current.onEnd();
      },20000);
      try {
        if (!await openMic(token, current) || !canListen(token) || !armed) return;
      } finally { window.clearTimeout(permissionTimeout); }
      if (!speechReady && !Ctor) throw new Error("recognition unavailable");
      startVad(token, current, kind, loaded);
    } catch {
      if (!canListen(token)) return;
      stopListen();
      current.onError(!speechReady && !Ctor ? explainMic(facts) : "Не удалось включить запись. Проверьте микрофон и нажмите сферу.");
      current.onEnd();
    }
  }

  function stopSpeak(): void {
    speakGen += 1;
    playback = Promise.resolve();
    preparing.length = 0;
    speakAbort?.abort();
    speakAbort = null;
    audio?.pause();
    audio = null;
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = "";
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }

  let browserVoice: string | undefined;
  function speakBrowser(text: string, hooks: SpeakHandlers | undefined, token: number, rate: number): void {
    if (token !== speakGen) return;
    if (!browserAllowed || !("speechSynthesis" in window)) {
      hooks?.onUnavailable?.();
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(stripStress(prepareForSpeech(text)));
    utterance.lang = "ru-RU";
    utterance.rate = rate;
    const voices = window.speechSynthesis.getVoices()
      .filter(item => item.localService && item.lang.toLowerCase().startsWith("ru"))
      .sort((a,b) => a.voiceURI.localeCompare(b.voiceURI));
    browserVoice ??= voices[0]?.voiceURI;
    const voice = voices.find(item => item.voiceURI === browserVoice);
    if (!voice) { hooks?.onUnavailable?.(); return; }
    utterance.voice = voice;
    utterance.onstart = () => {
      if (token === speakGen) hooks?.onStart?.();
    };
    utterance.onend = () => {
      if (token === speakGen) hooks?.onEnd?.();
    };
    utterance.onerror = () => {
      if (token === speakGen) hooks?.onUnavailable?.();
    };
    window.speechSynthesis.speak(utterance);
  }

  return {
    get mode() {
      return mode;
    },
    setMode(next) {
      mode = next;
      stopListen();
    },
    useBrowserSpeech() {
      stopListen();
      stopSpeak();
      browserAllowed = true;
      speechReady = false;
      facts.speechServer = false;
    },
    setRoute(nextBase, nextSpeech) {
      if (base !== nextBase || speechReady !== nextSpeech || browserAllowed) { stopListen(); stopSpeak(); }
      browserAllowed = nextBase === PRIVATE && personal?.speech === "browser";
      base = nextBase;
      speechReady = nextSpeech;
      facts.speechServer = nextSpeech;
    },
    setAuthorization(read) {
      authorize = read;
    },
    setActive(read) {
      active = read;
    },
    setSpeaking(read) {
      speaking = read;
    },
    explain() {
      return explainMic(facts);
    },
    stopListen,
    stopSpeak,
    prepareAudio,
    holdStart: current => startListening(current, "hold"),
    holdEnd() {
      if (finishRecording) finishRecording();
      else stopListen();
    },
    freeStart: current => startListening(current, "free"),
    speak(text, hooks, append = false, rate = 1.02) {
      if (!append) stopSpeak();
      if (!text.trim()) return;
      const token = speakGen;
      speakAbort ??= new AbortController();
      const { signal } = speakAbort;
      const started = performance.now();
      const target = base;
      // Start the fetch now. Only playback waits on its predecessor.
      const synth = async () => {
        if (!speechReady || signal.aborted) return null;
        const authorization = await authorize?.(target);
        if (signal.aborted || target !== base) return null;
        const response = target === PRIVATE ? await personalSpeech("tts",text,signal) : await studentFetch(target, apiUrl(target, "/api/tts"), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(authorization ? { Authorization: authorization } : {}) },
          body: JSON.stringify({ text }), signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]), redirect: "error",
        });
        if (!signal.aborted && target === base) {
          if (response.status === 403 && onDenied) {
            const data = await response.json();
            onDenied(data.error || "Доступ ограничен.");
          }
          const fallback = response.headers?.get("X-Voice-Fallback");
          if (fallback === "yandex" || fallback === "local") onFallback?.(fallback);
        }
        return response.ok ? response.blob() : null;
      };
      const predecessor = preparing.length === 3 ? preparing.shift() : undefined;
      const ready = Promise.resolve(predecessor).then(synth).catch(() => null);
      preparing.push(ready);
      playback = playback.then(async () => {
        const blob = await ready;
        if (signal.aborted) return;
        await new Promise<void>(resolve => {
          let settled = false;
          const timer = window.setTimeout(() => {
            if (!signal.aborted && token === speakGen) {
              audio?.pause();
              if (audioUrl) URL.revokeObjectURL(audioUrl);
              audioUrl = "";
              audio = null;
              if (browserAllowed) window.speechSynthesis?.cancel();
              unavailable("timeout");
            }
            finish();
          }, 60_000);
          const finish = () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            if (!signal.aborted) hooks?.onEnd?.();
            resolve();
          };
          signal.addEventListener("abort", finish, { once: true });
          const start = () => {
            if (signal.aborted) return;
            console.info("voice_timing", { stage: "phrase_to_sound", ms: Math.round(performance.now() - started) });
            hooks?.onStart?.();
          };
          const unavailable = (reason: string) => {
            if (settled || signal.aborted) return;
            console.warn("tts_unavailable", { reason });
            hooks?.onUnavailable?.();
            finish();
          };
          if (!blob) {
            if (browserAllowed) speakBrowser(text, { onStart: start, onEnd: finish,
              onUnavailable: () => unavailable("browser_voice") }, token, rate);
            else unavailable("speechkit");
            return;
          }
          const url = URL.createObjectURL(blob);
          audioUrl = url;
          const player = new Audio(url);
          audio = player;
          const release = () => {
            player.onended = player.onerror = null;
            if (audio !== player) return false;
            URL.revokeObjectURL(url);
            audioUrl = "";
            audio = null;
            return true;
          };
          player.onplay = start;
          player.onended = () => { if (release()) finish(); };
          const fallback = () => { if (release() && !signal.aborted) unavailable("playback"); };
          player.onerror = fallback;
          void player.play().catch(fallback);
        });
      }).catch(() => { if (!signal.aborted) hooks?.onEnd?.(); });
    },
  };
}

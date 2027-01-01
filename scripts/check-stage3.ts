import { explainMic } from "../src/app/mic-reason.ts";

const insecure = explainMic({
  secure: false,
  permission: "unknown",
  webSpeech: true,
  speechServer: false,
});
if (!insecure.includes("HTTPS") || !insecure.includes("Android")) throw new Error("небезопасный адрес");

const denied = explainMic({
  secure: true,
  permission: "denied",
  webSpeech: true,
  speechServer: false,
});
if (!denied.includes("Микрофон") || !denied.includes("Android")) throw new Error("разрешение");

const google = explainMic({
  secure: true,
  permission: "granted",
  webSpeech: true,
  speechServer: false,
  lastError: "network",
});
if (!google.includes("Google") || !google.includes("SpeechKit")) throw new Error("сеть Google");

const ready = explainMic({
  secure: true,
  permission: "granted",
  webSpeech: false,
  speechServer: true,
});
if (!ready.includes("SpeechKit")) throw new Error("серверный голос");

console.log("stage3 mic ok");

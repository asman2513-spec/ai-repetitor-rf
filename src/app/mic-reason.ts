export interface MicFacts {
  secure: boolean;
  permission: "unknown" | "granted" | "denied" | "prompt";
  webSpeech: boolean;
  speechServer: boolean;
  lastError?: string;
}

/**
 * Почему на текущей версии нельзя было ответить голосом.
 * Кнопка микрофона выключалась, если в браузере нет Web Speech.
 * Код не вызывал getUserMedia, поэтому Android Chrome часто не показывал разрешение.
 * Распознавание Chrome ходит на серверы Google и в России обрывается с ошибкой network.
 * Страница по http://IP не является защищённым контекстом, и телефон молча запрещает микрофон.
 */
export function explainMic(facts: MicFacts): string {
  if (!facts.secure) {
    return "Страница открыта не по защищённому адресу. Android Chrome запрещает микрофон на http:// с IP. Откройте сайт по HTTPS, через localhost или программу для Windows. Пока можно написать ответ.";
  }
  if (facts.permission === "denied" || facts.lastError === "not-allowed" || facts.lastError === "service-not-allowed") {
    return "Разрешите доступ к микрофону для сайта или приложения. В Windows и macOS проверьте системные настройки «Микрофон», в Android — разрешения сайта. Затем нажмите сферу.";
  }
  if (facts.lastError === "audio-capture") {
    return "Микрофон не найден. Проверьте, что он подключён, или напишите ответ.";
  }
  if ((facts.lastError === "network" || facts.lastError === "google") && !facts.speechServer) {
    return "Chrome отправляет речь на серверы Google, и в России они часто не отвечают. Без ключа SpeechKit на нашем сервере остаётся текстовый ввод. С ключом распознавание идёт через Яндекс.";
  }
  if (!facts.webSpeech && !facts.speechServer) {
    return "В этом браузере нет Web Speech, а ключ SpeechKit на сервере не задан. Напишите ответ текстом или заполните ключ на сервере.";
  }
  if (facts.lastError) return facts.lastError;
  if (facts.speechServer) return "Голос идёт через сервер: Яндекс SpeechKit. Можно удерживать кнопку или говорить свободно.";
  return "Голос через браузер. Если фраза не распозналась, напишите ответ: на Android Chrome так бывает без SpeechKit.";
}

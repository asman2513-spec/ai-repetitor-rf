import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { AccountError, cleanLogin } from "./accounts.mjs";

export function resetMailer(env, purpose = "смены пароля", notification = false) {
  const from = cleanLogin(env.RESET_MAIL_FROM);
  if (!isAbsolute(env.RESET_SENDMAIL_PATH || "") || !from.includes("@")) return null;
  return (to, code) => new Promise((resolve, reject) => {
    // Both addresses have been normalized by cleanLogin. No shell or login-derived argv.
    const mail = spawn(env.RESET_SENDMAIL_PATH, ["-i", "-t", "-f", from], {
      env: { LANG: "C.UTF-8", PATH: "/usr/bin:/bin" }, stdio: ["pipe", "ignore", "ignore"], timeout: 8000, killSignal: "SIGKILL",
    });
    const fail = () => reject(new AccountError(503, "Письмо не отправлено. Попробуйте позже или попросите код у владельца парты."));
    mail.on("error", fail);
    mail.stdin.on("error", fail);
    mail.on("close", status => status === 0 ? resolve() : fail());
    const subject = notification ? "subscription request" : purpose === "смены пароля" ? "password reset" : "confirm your address";
    mail.stdin.end([`From: ${from}`, `To: ${to}`, "Subject: AI Repetitor - " + subject,
      "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: 8bit", "",
      notification ? code : `Код для ${purpose} AI Репетитор.РФ: ${code}. Код действует 15 минут.`, ""].join("\n"));
  });
}

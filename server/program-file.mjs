import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

export const fopPage = "https://docs.edu.gov.ru/document/0e6ad380fc69dd72b6065672830540ac/";
export const fopFile = "https://ds70-makeevka-r897.gosweb.gosuslugi.ru/netcat_files/19/8/Prikaz_ot_25.11.22.pdf";
const legacyFop = "http://publication.pravo.gov.ru/file/pdf?eoNumber=0001202212280044";
const limit = 20_000_000;
const docxType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export class ProgramError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function download(address, fetchImpl, cancellation) {
  const timeout = AbortSignal.timeout(address === fopFile ? 12_000 : 40_000);
  const signal = cancellation ? AbortSignal.any([timeout, cancellation]) : timeout;
  let url = URL.parse(address);
  for (let hop = 0; hop <= 5; hop++) {
    if (!url || url.protocol !== "https:" || url.port || url.username || url.password ||
        !(["edsoo.ru", "static.edsoo.ru", "publication.pravo.gov.ru", "fpu.edu.ru"].includes(url.hostname) ||
          url.href === fopFile)) {
      throw new ProgramError(400, "Нужна прямая ссылка на официальный файл программы.");
    }
    signal.throwIfAborted();
    const response = await fetchImpl(url.href, {
      signal, redirect: "manual",
      headers: { "User-Agent": "AI-Repetitor-RF/0.5.0", Accept: `application/pdf, ${docxType}, application/octet-stream` },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const next = response.headers.get("location");
      url = next && URL.parse(next, url);
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new ProgramError(502, "Сайт источника не отдал файл программы.");
    }
    const mime = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const generic = ["", "application/octet-stream", "binary/octet-stream", "application/download"].includes(mime);
    if (!generic && !["application/pdf", docxType, "application/zip"].includes(mime)) {
      await response.body.cancel();
      throw new ProgramError(502, "Источник вернул страницу или другой формат вместо PDF/DOCX.");
    }
    if (Number(response.headers.get("content-length")) > limit) {
      await response.body.cancel();
      throw new ProgramError(413, "Программа больше 20 МБ.");
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      signal.throwIfAborted();
      size += chunk.length;
      if (size > limit) throw new ProgramError(413, "Программа больше 20 МБ.");
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const pdf = bytes.subarray(0, 5).toString() === "%PDF-";
    const zip = bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]));
    if ((pdf && (generic || mime === "application/pdf")) ||
        (zip && (generic || mime === docxType || mime === "application/zip"))) {
      return { bytes, pdf, url: url.href };
    }
    throw new ProgramError(502, "Содержимое файла не соответствует формату PDF/DOCX.");
  }
  throw new ProgramError(502, "Слишком много перенаправлений на сайте источника.");
}

export function isFopFile(address) {
  return address === legacyFop || address === fopFile;
}

export async function fetchProgram(address, fetchImpl, signal) {
  const fop = isFopFile(address);
  try {
    return await download(fop ? fopFile : address, fetchImpl, signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (fop) return null; // The embedded outline covers this exact order.
    if (error instanceof ProgramError) throw error;
    throw new ProgramError(502, "Сайт источника не ответил.");
  }
}

export async function programText({ bytes, pdf }, signal, execute = execFile, isolate = false) {
  signal?.throwIfAborted();
  const resource = file => fileURLToPath(new URL(file,import.meta.url));
  const type = pdf ? "pdf" : "docx";
  // In production expose only system libraries, the two converter files and
  // anonymous stdin/stdout. Failure to create the namespaces is terminal.
  const args = isolate ? [
    "--unshare-all", "--die-with-parent", "--new-session", "--cap-drop","ALL",
    "--ro-bind","/usr","/usr","--ro-bind","/lib","/lib","--ro-bind-try","/lib64","/lib64",
    "--proc","/proc","--dev","/dev","--tmpfs","/tmp",
    "--ro-bind",resource("converter.py"),"/tool/converter.py",
    "--ro-bind",resource("program-docx.py"),"/tool/program-docx.py",
    "--chdir","/tmp","--","/usr/bin/python3","-I","/tool/converter.py",type,
  ] : ["-I",resource("converter.py"),type];
  return new Promise((resolve, reject) => {
    const cancel = () => proc.kill("SIGKILL");
    const proc = execute(isolate ? "/usr/bin/bwrap" : "/usr/bin/python3", args,
      { cwd: "/", env: { LANG: "C.UTF-8" }, maxBuffer: 12_000_000, timeout: 30_000, killSignal: "SIGKILL" },
      (error, stdout) => {
        signal?.removeEventListener("abort", cancel);
        if (signal?.aborted) reject(signal.reason);
        else if (!error) resolve(stdout);
        else if (isolate && (error.code === "ENOENT" || String(error.message).includes("bwrap:")))
          reject(new ProgramError(503, "Недоступна изолированная обработка документов."));
        else if (error.code === "ENOENT") reject(new ProgramError(500, "На сервере отсутствует средство чтения программы."));
        else reject(new ProgramError(422, "Не удалось прочитать документ программы."));
      });
    signal?.addEventListener("abort", cancel, { once: true });
    proc.stdin.on("error", () => {}); // The child can reject malformed input before EOF.
    proc.stdin.end(bytes);
  });
}

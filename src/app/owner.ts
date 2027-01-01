import "../fonts.css";
import { themeSwitch } from "./theme.ts";
import "../styles.css";

const element = (id: string) => document.getElementById(id)!;
element("owner-theme").innerHTML = themeSwitch();
const date = (ms: number) => new Date(ms).toLocaleDateString("ru-RU");
let session = "", page = 0, busy = false;
let operation = crypto.randomUUID();
async function request(path: string, token: string, payload?: object) {
  const response = await fetch("/api/admin/" + path, {
    method: payload ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(10000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: payload && JSON.stringify(payload),
  });
  if (response.ok && path.includes("?csv=")) return response.blob();
  const result = await response.json();
  if (response.status === 403) session = "";
  if (!response.ok) throw new Error(result.error || "Не удалось выполнить действие.");
  return result;
}
async function api(path: string, payload?: object) {
  const input = element("token") as HTMLInputElement;
  if (input.value) {
    const token = input.value;
    input.value = "";
    session = (await request("session",token,{})).session;
  }
  if (!session) throw new Error("Введите персональный токен.");
  if (!payload) return request(path || "promos?page="+page,session);
  const confirmation = element("confirm") as HTMLInputElement;
  const confirm = confirmation.value;
  confirmation.value = "";
  return request("promos"+path,session,{...payload,confirm,operation:path ? crypto.randomUUID() : operation});
}
function showError(error: Error) { element("message").textContent = error.message; }
async function refresh() {
  const data = await api("");
  const labels: Record<string,string> = {LLM:"Токены модели", TTS:"Запросы синтеза", STT:"Секунды распознавания"};
  element("daily").replaceChildren(...data.daily.counters.map((row: {kind:string;used:number;max:number;held:number;paused:boolean})=>{
    const p = document.createElement("p");
    const held = row.held && row.max ? ` · резерв ${row.held}` : "";
    p.textContent = `${labels[row.kind]} · ${row.used} / ${row.max || "без лимита"}${held} · ${row.paused ? "пауза до освобождения лимита" : "доступно"}`;
    return p;
  }));
  element("costs").replaceChildren(...data.costs.map((row: {engine:string;operation:string;input:number;output:number;requests:number;estimated:number;lessons:number;units:number}) => {
    const p = document.createElement("p");
    const units = row.operation === "TTS" ? row.input+" символов" : row.operation === "STT" ?
      row.input.toFixed(2)+" с" : row.input+" вх. / "+row.output+" исх. токенов (оценок "+row.estimated+")";
    p.textContent = `${row.engine} · ${row.operation} · уроков ${row.lessons} · запросов ${row.requests} · ${units} · ${row.units.toFixed(2)} усл. ед.`;
    return p;
  }));
  element("codes").replaceChildren();
  for (const code of data.codes) {
    const row = document.createElement("p");
    row.textContent = `${code.id} · ${code.discount_percent ? "Скидка " + code.discount_percent + "%" : "Доступ"} · ${code.duration_days ? code.duration_days + " дн." : "навсегда"} · активировать до ${date(code.redeem_until)} · лимит ${code.max_activations} `;
    const button = document.createElement("button");
    button.className = "btn ghost small";
    button.textContent = code.disabled ? "Отключён" : "Отключить";
    button.disabled = !!code.disabled;
    button.onclick = () => void api("/disable", { id: code.id }).then(refresh).catch(showError);
    row.append(button);
    element("codes").append(row);
  }
  element("activations").replaceChildren(...data.activations.map((a: {activated_at: number; user_id: string; promo_id: string}) => {
    const row = document.createElement("p");
    row.textContent = `${date(a.activated_at)} · семья ${a.user_id} · код ${a.promo_id}`;
    return row;
  }));
}
element("create").onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  const form = new FormData(event.currentTarget as HTMLFormElement);
  try {
    const result = await api("", { kind: form.get("kind"), days: Number(form.get("days")) || null,
      percent: Number(form.get("percent")), validDays: Number(form.get("validDays")), limit: Number(form.get("limit")) });
    operation = crypto.randomUUID();
    const issued = document.createElement("p");
    issued.textContent = "Новый код " + result.code;
    element("issued").append(issued);
    const copy = document.createElement("button");
    copy.className = "btn ghost small";
    copy.type = "button";
    copy.textContent = "Скопировать код";
    copy.onclick = () => void navigator.clipboard?.writeText(result.code);
    issued.append(" ", copy);
    await refresh();
  } catch (error) { showError(error as Error); } finally { busy = false; }
};
element("refresh").onclick = () => void refresh().catch(showError);

element("prev").onclick = () => { page = Math.max(0,page-1); void refresh().catch(showError); };
element("next").onclick = () => { page++; void refresh().catch(showError); };

element("demand").onclick = () => void api("demand").then(data => {
  function display(id:string, lines:string[]) {
    element(id).replaceChildren(...(lines.length ? lines : ["Нет данных"]).map(line=>{
      const p = document.createElement("p");
      p.textContent = line;
      return p;
    }));
  }
  for (const period of ["day","week"]) {
    display(period,data[period].map((r:Record<string,number>)=>{
      const plans = Object.entries(r).filter(([key])=>key.startsWith("submitted_requests_"))
        .map(([key,n])=>key.slice("submitted_requests_".length)+" "+n).join(", ");
      return `${r.start} · Регистрации ${r.registrations} · Подтверждения email ${r.confirmed_emails} · Старты ${r.trial_starts} · Пробные минуты ${r.trial_minutes_used.toFixed(2)} · Показы ${r.paywall_views} · Клики ${r.interest_clicks} · Заявки ${r.submitted_requests} (${plans})`;
    }));
  }
  display("recent",data.requests.map((r:Record<string,string>)=>
    [r.created,r.plan,r.grade,r.subjects,r.frequency,r.email,r.contact,r.comment].filter(Boolean).join(" · ")));
}).catch(showError);
for (const kind of ["funnel","requests"]) {
  element(kind).onclick = () => void api("demand?csv="+kind).then(blob=>{
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = kind+".csv";
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }).catch(showError);
}

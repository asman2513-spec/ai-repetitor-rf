import { createServer } from "vite";
import { listen } from "../server/app.mjs";
import { resolve } from "node:path";

if (process.env.NODE_ENV==="production") throw new Error("dev:mock доступен только для разработки.");
const env = {
  NODE_ENV:"development", HOST:"127.0.0.1", PORT:"8787",
  DATA_DIR:resolve("server/data/mock"), CORS_ORIGIN:"http://127.0.0.1:43123",
  LLM_PROVIDER:"mock", STT_PROVIDER:"mock", TTS_PROVIDER:"mock",
  DEV_LOG_MAIL_CODES:"true", BILLING_SIMULATION:"true", BILLING_ENABLED:"false",
};
const api = await listen({env,fetchImpl:async()=>{ throw new Error("Внешние запросы в dev:mock отключены."); }});
let vite;
async function close() {
  api.close();
  await Promise.all([api.drained,vite?.close()]);
}
try {
  vite = await createServer({envFile:false,server:{host:"127.0.0.1",strictPort:true}});
  await vite.listen();
  console.info("Mock API на 127.0.0.1:8787. Используйте вымышленный email. Код появится в этом терминале.");
  vite.printUrls();
  process.once("SIGINT",close);
  process.once("SIGTERM",close);
} catch (error) {
  await close();
  throw error;
}

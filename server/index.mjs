import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listen } from "./app.mjs";
import { VERSION } from "./providers.mjs";

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entry) {
  process.umask(0o077);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const server = await listen({ dataDir: process.env.DATA_DIR || path.join(here, "data") });
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : process.env.PORT;
  console.log(`AI Репетитор.РФ ${VERSION} слушает ${process.env.HOST ?? "127.0.0.1"}:${port}`);
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    server.close();
    server.drained.then(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

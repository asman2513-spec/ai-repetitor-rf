import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const buildId = "0.5.0-" + randomUUID();

export default defineConfig({
  define: { __BUILD_ID__: JSON.stringify(buildId) },
  worker: { format: "es" },
  plugins: [{
    name: "system-fonts",
    enforce: "pre",
    transform(source, id) {
      if (process.env.SYSTEM_FONTS === "true" && id.endsWith("/src/fonts.css")) return "";
    },
  }, {
    name: "client-version",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "client-version.json", source: JSON.stringify({ buildId }) });
    },
  }],
  base: process.env.GITHUB_PAGES === "true" ? "/ai-repetitor-rf/" : "/",
  server: {
    // Keep local SQLite files and salts outside the development server's public files.
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/server/data/**", "**/data/**"] },
    host: "127.0.0.1",
    port: 43123,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:8787" } },
  },
  preview: {
    host: "127.0.0.1",
    port: 43123,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:8787" } },
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        owner: resolve(__dirname, "owner/index.html"),
        app: resolve(__dirname, "app/index.html"),
      },
    },
  },
});

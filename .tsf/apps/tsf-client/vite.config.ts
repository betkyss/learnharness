// Dev: Vite on 4901 with hot reload; /v1, /m (each member's routes), /auth and /images go to the factory server
// (TSF_PORT, default 4900). Streams pass through unbuffered.
// Build: dist/, which the server serves at /.
import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";
import { loadEnv, tsfPaths } from "../shared/src/node/index.ts";

// The codebase's root .env, then .tsf/.env, shell first: the ports the factory itself reads, so a second factory's
// TSF_PORT and TSF_CLIENT_PORT apply here too.
if (process.env.TSF_ENV_FILE !== "none") loadEnv(tsfPaths());

const server = `http://127.0.0.1:${process.env.TSF_PORT ?? 4900}`;

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [vue()],
  server: {
    host: "127.0.0.1",
    port: Number(process.env.TSF_CLIENT_PORT ?? 4901),
    strictPort: true,
    proxy: {
      "/v1": { target: server, changeOrigin: true, ws: false },
      "/m": { target: server, changeOrigin: true, ws: false },
      "/auth": { target: server, changeOrigin: true },
      "/images": { target: server, changeOrigin: true },
    },
    fs: { allow: [fileURLToPath(new URL("../shared", import.meta.url)), fileURLToPath(new URL(".", import.meta.url))] },
  },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 900 },
});

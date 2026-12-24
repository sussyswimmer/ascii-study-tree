import { defineConfig, type Plugin } from "vite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// Tauri applies devCsp only to its own asset protocol, never to a page loaded from the dev server, so the dev server sends it itself. A dev run then
// breaks on an inline script just as the built app does. Inline styles still pass in dev: Vite injects its own <style> tags, so devCsp allows them; the
// built app's csp does not. The HMR socket may be on any local port, or on the dev host when one is set.
const tauri = JSON.parse(readFileSync(new URL("./src-tauri/tauri.conf.json", import.meta.url), "utf8")) as { app: { security: { devCsp: string } } };
const sockets = ["ws://localhost:*", "http://localhost:*", ...(host ? [`ws://${host}:1421`, `http://${host}:*`] : [])].join(" ");
const devCsp = tauri.app.security.devCsp.replace("ws://localhost:1420 http://localhost:1420", sockets);

// Set on every response, a 304 included: a WebView that revalidates a cached page keeps the headers of the 304, and server.headers leaves them out.
const sendDevCsp: Plugin = {
  name: "tilth-dev-csp",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use((_req, res, next) => {
      res.setHeader("Content-Security-Policy", devCsp);
      next();
    });
  },
};

// The Tauri CLI names what it builds for. macOS 13.0 ships Safari 16.1, older than Vite's default target, whose stylesheets write media queries as
// ranges ("width<=900px"), which Safari reads only from 16.4. So a Mac's build aims lower; every other build keeps the default.
const forMac = process.env.TAURI_ENV_TARGET_TRIPLE?.endsWith("apple-darwin") === true;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [sendDevCsp],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
  // Three pages: the garden, the lock-in overlay that src-tauri/src/lockin.rs opens over a blocked app, and the mini widget (src-tauri/src/widget.rs).
  build: {
    ...(forMac ? { target: "safari16" } : {}),
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        overlay: fileURLToPath(new URL("./overlay.html", import.meta.url)),
        widget: fileURLToPath(new URL("./widget.html", import.meta.url)),
      },
    },
  },
}));

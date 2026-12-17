import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { type ProxyOptions, defineConfig, loadEnv } from "vite";

/**
 * The API answers only to its own page. So a request from the page of this server is sent on as one of the API's own,
 * and every other page keeps its name and is refused.
 */
export function apiProxy(port: string): ProxyOptions {
  const target = `http://127.0.0.1:${port}`;
  return {
    target,
    changeOrigin: true,
    configure: (proxy) => {
      proxy.on("proxyReq", (outgoing, { headers }) => {
        if (headers.origin === `http://${headers.host}`) outgoing.setHeader("origin", target);
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  // Only the port is read from the file, which also holds the tokens.
  const { API_PORT } = loadEnv(mode, join(import.meta.dirname, "../.."), "API_PORT");
  return {
    root: import.meta.dirname,
    envDir: false,
    plugins: [react(), tailwindcss()],
    server: { host: "127.0.0.1", cors: false, proxy: { "/api/": apiProxy(API_PORT?.trim() || "4310") } },
    // The API's content security policy refuses fonts and pictures that are written into the styles.
    // three.js, in its own chunk, is loaded only by the landing page.
    build: { outDir: "dist", emptyOutDir: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 600 },
  };
});

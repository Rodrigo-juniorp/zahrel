import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// O Tauri roda o dev server do Vite na 1420 e injeta o host.
const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: {
      // Os fontes Rust sao compilados pelo cargo, nao pelo Vite.
      ignored: ["**/src-tauri/**"],
    },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    target: "chrome120",
    sourcemap: false,
    minify: "esbuild",
  },
});

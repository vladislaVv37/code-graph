import react from "@vitejs/plugin-react"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"
import { DEFAULT_PORT } from "../src/server/server.js"

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react()],
  build: {
    outDir: "../dist/web",
    emptyOutDir: true,
    // the page is served from 127.0.0.1, so a bigger script costs no network time: 500 kB is a limit for the web
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      // react-compiler-runtime (a dependency of @xyflow/react) starts with "use no memo", a hint for the React
      // compiler that bundling drops; the warning about it says nothing about this app
      onwarn(warning, warn) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE" && warning.id?.includes("react-compiler-runtime")) return
        warn(warning)
      },
    },
  },
  worker: { format: "es" },
  server: {
    proxy: { "/api": `http://127.0.0.1:${DEFAULT_PORT}` },
  },
})

import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  root: "src/client",
  plugins: [react()],
  resolve: {
    alias: { "@shared": path.resolve("src/shared") },
  },
  build: {
    outDir: "../../dist/client",
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    proxy: { "/api/": "http://127.0.0.1:8787" },
  },
});

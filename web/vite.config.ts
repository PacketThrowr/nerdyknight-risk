import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // `npm run dev`: the API runs on :8080.
  server: { proxy: { "/api": "http://localhost:8080" } },
});

import { defineConfig } from "vite-plus";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { vite as gtCompiler } from "@generaltranslation/compiler";
export default defineConfig({
  plugins: [tailwindcss(), react({ compiler: true }), { ...gtCompiler(), apply: "build" }],
  server: { host: "127.0.0.1", port: 5744 },
  build: { target: "es2022" },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});

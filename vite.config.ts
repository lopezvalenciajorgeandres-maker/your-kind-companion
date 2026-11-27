// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { loadEnv } from "vite";
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

// Las funciones de servidor (auth-middleware, client.server) leen process.env.SUPABASE_*.
// En Lovable esas variables las inyectaba el hosting; en local las cargamos desde .env / .env.local.
const mode = process.env.NODE_ENV === "production" ? "production" : "development";
for (const [key, value] of Object.entries(loadEnv(mode, process.cwd(), ""))) {
  if (process.env[key] === undefined) process.env[key] = value;
}

export default defineConfig({
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
  nitro: {
    // El despliegue es en Vercel. Sin esto, nitro construiría para Cloudflare,
    // que era el destino por defecto heredado de Lovable.
    preset: "vercel",
  },
  vite: {
    server: {
      // Permite abrir el dev server a través de un túnel público (npm run share).
      allowedHosts: [".trycloudflare.com"],
    },
  },
});

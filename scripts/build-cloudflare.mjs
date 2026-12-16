/**
 * Compila para Cloudflare Workers en vez de para Vercel.
 *
 * Existe porque `DEPLOY_TARGET=cloudflare vite build` no funciona en PowerShell
 * ni en cmd, y no merece la pena una dependencia (cross-env) solo para esto.
 *
 *   npm run build:cloudflare
 *
 * Deja el resultado en .output/ con el wrangler.json ya generado. El build
 * normal (`npm run build`) sigue saliendo para Vercel, que es donde esta el
 * sitio vivo.
 */
import { spawnSync } from "node:child_process";

const resultado = spawnSync("npx", ["vite", "build"], {
  stdio: "inherit",
  env: { ...process.env, DEPLOY_TARGET: "cloudflare" },
  shell: true,
});

process.exit(resultado.status ?? 1);

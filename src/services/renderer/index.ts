/**
 * Renderer service entry: node dist/services/renderer/index.js  (npm run start:renderer)
 * Needs RENDERER_SECRET and RENDERER_ALLOWED_PRINT_ORIGINS. Listens on RENDERER_HOST:RENDERER_PORT
 * (default 127.0.0.1:4100; set RENDERER_HOST=0.0.0.0 inside a container).
 */
import "dotenv/config";
import { envNum } from "../common";
import { buildRendererApp, rendererConfigFromEnv } from "./app";

async function main() {
  const { app, close } = await buildRendererApp(rendererConfigFromEnv());
  const host = process.env.RENDERER_HOST || "127.0.0.1";
  const port = envNum("RENDERER_PORT", 4100);
  await app.listen({ host, port });
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => {
      close().finally(() => process.exit(0));
    });
  }
}

main().catch((err) => {
  console.error("renderer failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});

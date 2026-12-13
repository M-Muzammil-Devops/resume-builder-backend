/**
 * Renderer service entry: node dist/services/renderer/index.js  (npm run start:renderer)
 * Needs RENDERER_SECRET and RENDERER_ALLOWED_PRINT_ORIGINS. Listens on RENDERER_HOST:RENDERER_PORT
 * (default 127.0.0.1:4100; set RENDERER_HOST=0.0.0.0 inside a container).
 */
import "dotenv/config";
import { installShutdown } from "../../lib/shutdown";
import { envNum } from "../common";
import { buildRendererApp, rendererConfigFromEnv } from "./app";

async function main() {
  const { app, close, force } = await buildRendererApp(rendererConfigFromEnv());
  const host = process.env.RENDERER_HOST || "127.0.0.1";
  const port = envNum("RENDERER_PORT", 4100);
  await app.listen({ host, port });
  // SIGTERM / SIGINT: stop accepting, drain in-flight renders (SHUTDOWN_TIMEOUT_MS, default 25 s), close Chrome, exit.
  installShutdown({ name: "renderer", close, force });
}

main().catch((err) => {
  console.error("renderer failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});

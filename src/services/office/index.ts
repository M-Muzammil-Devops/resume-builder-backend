/**
 * Office runner entry: node dist/services/office/index.js  (npm run start:office)
 * Needs OFFICE_SECRET. Listens on OFFICE_HOST:OFFICE_PORT (default 127.0.0.1:4200; set
 * OFFICE_HOST=0.0.0.0 inside a container). Refuses to run as root unless OFFICE_ALLOW_ROOT=1.
 */
import "dotenv/config";
import { envNum } from "../common";
import { buildOfficeApp, officeConfigFromEnv } from "./app";

async function main() {
  if (typeof process.getuid === "function" && process.getuid() === 0 && process.env.OFFICE_ALLOW_ROOT !== "1") {
    throw new Error("the office runner must not run as root");
  }
  const { app, close } = await buildOfficeApp(officeConfigFromEnv());
  const host = process.env.OFFICE_HOST || "127.0.0.1";
  const port = envNum("OFFICE_PORT", 4200);
  await app.listen({ host, port });
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, () => {
      close().finally(() => process.exit(0));
    });
  }
}

main().catch((err) => {
  console.error("office runner failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});

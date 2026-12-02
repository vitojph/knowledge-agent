import { serve } from "@hono/node-server";
import path from "node:path";
import { createApp, loadConfig } from "./app.js";

const host = process.env.HOST?.trim() || "127.0.0.1";
if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
  console.error("The workspace only serves on this computer. Set HOST to 127.0.0.1.");
  process.exit(1);
}

const config = loadConfig();
if (!config.clientDir) {
  config.clientDir = path.resolve(process.cwd(), "dist", "client");
}
const port = Number(process.env.PORT ?? 8787);
const app = createApp(config);

serve({ fetch: app.fetch, hostname: host === "localhost" ? "127.0.0.1" : host, port }, (info) => {
  console.log(`Knowledge agent is serving at http://127.0.0.1:${info.port}`);
});

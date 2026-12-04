import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { serve } from "@hono/node-server";
import { createServer, loadConfigFromFile, type ProxyOptions } from "vite";
import { createApp, loadConfig } from "../src/server/app.js";

// Source: KNA-3 / user request — Vite dev server must bind 127.0.0.1 and proxy "/api/" so /api.ts is served by Vite and /api/* reaches Hono.
test("vite dev server binds 127.0.0.1, serves /api.ts, and proxies /api/* to the backend", async (t) => {
  const knowledgeDir = await mkdtemp(path.join(tmpdir(), "knowledge-vite-dev-"));
  const appConfig = loadConfig({
    KNOWLEDGE_DIR: knowledgeDir,
    KNOWLEDGE_AGENT_FIXTURE: "1",
    KNOWLEDGE_AGENT_FIXTURE_DIR: path.resolve("tests/fixtures"),
    KNOWLEDGE_AGENT_CLIENT_DIR: path.resolve("dist/client"),
    MAX_TOOL_CALLS: "12",
  });
  const app = createApp(appConfig);
  const apiServer = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  t.after(async () => {
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await rm(knowledgeDir, { recursive: true, force: true });
  });

  await new Promise<void>((resolve) => apiServer.once("listening", resolve));
  const apiAddress = apiServer.address();
  if (!apiAddress || typeof apiAddress === "string") {
    throw new Error("Fixture API server did not bind an ephemeral port.");
  }
  const apiOrigin = `http://127.0.0.1:${apiAddress.port}`;

  const loaded = await loadConfigFromFile(
    { command: "serve", mode: "development" },
    path.resolve("vite.config.ts"),
  );
  assert.ok(loaded, "Expected vite.config.ts to load.");

  const configuredProxy = loaded.config.server?.proxy ?? {};
  const rewrittenProxy: Record<string, string | ProxyOptions> = {};
  for (const [context, target] of Object.entries(configuredProxy)) {
    rewrittenProxy[context] = typeof target === "string" ? apiOrigin : { ...target, target: apiOrigin };
  }

  const viteServer = await createServer({
    ...loaded.config,
    configFile: false,
    logLevel: "silent",
    server: {
      ...loaded.config.server,
      port: 0,
      strictPort: false,
      proxy: rewrittenProxy,
    },
  });
  t.after(async () => {
    await viteServer.close();
  });

  await viteServer.listen();
  const viteAddress = viteServer.httpServer?.address();
  assert.ok(viteAddress && typeof viteAddress !== "string", "Expected Vite dev server to listen on a TCP port.");
  assert.equal(viteAddress.address, "127.0.0.1", `Expected Vite to bind 127.0.0.1, got ${viteAddress.address}`);

  const baseUrl = `http://127.0.0.1:${viteAddress.port}`;

  const moduleRes = await fetch(`${baseUrl}/api.ts`);
  assert.equal(moduleRes.status, 200, "Expected Vite to serve /api.ts instead of proxying it.");
  const moduleBody = await moduleRes.text();
  assert.match(moduleBody, /fetchStatus|export/, "Expected /api.ts to return transformed client module code.");

  const statusRes = await fetch(`${baseUrl}/api/status`);
  assert.equal(statusRes.status, 200, "Expected /api/status to proxy to Hono.");
  const statusJson = (await statusRes.json()) as { ok?: boolean };
  assert.equal(typeof statusJson, "object");
  assert.ok(statusJson !== null);

  const modelsRes = await fetch(`${baseUrl}/api/models`);
  assert.equal(modelsRes.status, 200, "Expected /api/models to proxy to Hono.");
});

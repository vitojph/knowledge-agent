import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { serve } from "@hono/node-server";
import { createApp, loadConfig } from "../src/server/app.js";
import { BLOCKED_URL, CITATION_URL, READABILITY_URL, SLOW_URL } from "../src/server/fixture.js";

const root = await mkdtemp(path.join(tmpdir(), "knowledge-journey-"));
const config = loadConfig({
  KNOWLEDGE_DIR: root,
  KNOWLEDGE_AGENT_FIXTURE: "1",
  KNOWLEDGE_AGENT_FIXTURE_DIR: path.resolve("tests/fixtures"),
  KNOWLEDGE_AGENT_CLIENT_DIR: path.resolve("dist/client"),
  MAX_TOOL_CALLS: "12",
});
const app = createApp(config);
const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
await new Promise((resolve) => server.once("listening", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("The check server did not start.");
const base = `http://127.0.0.1:${address.port}`;
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

try {
  await page.goto(base);
  await page.getByText("This check model stays on this computer.").waitFor();
  await page.locator("#model").selectOption({ label: "Local check model · This computer" });
  await page.fill("#link", CITATION_URL);
  await page.click("#add-link");
  await page.getByText(CITATION_URL).waitFor();
  await page.fill("#link", READABILITY_URL);
  await page.click("#add-link");
  await page.getByText(READABILITY_URL).waitFor();
  await page.fill("#question", "What do these sources say about citation support and article extraction?");
  await page.click("#send");
  await page.getByRole("button", { name: "Enabling Large Language Models to Generate Text with Citations" }).waitFor({ timeout: 20_000 });
  await page.getByRole("button", { name: "Enabling Large Language Models to Generate Text with Citations" }).click();
  await page.locator("#excerpt-panel").getByText("citation quality").waitFor();
  await page.getByRole("button", { name: "Readability.js" }).click();
  await page.locator("#excerpt-panel").getByText("parse()").waitFor();
  await page.fill("#question", "What do these sources not answer?");
  await page.click("#send");
  const gap = page.getByText("These sources do not say which hosted model should be used");
  await gap.waitFor({ timeout: 20_000 });
  const gapText = await gap.innerText();
  if (!gapText.includes("do not say")) throw new Error(`Expected an evidence gap, saw: ${gapText}`);
  const gapCitations = await page.locator(".gaps").last().locator(".citation").count();
  if (gapCitations !== 0) throw new Error("A gap rendered a citation.");

  await page.fill("#link", SLOW_URL);
  await page.click("#add-link");
  await page.getByText(SLOW_URL).waitFor();
  await page.fill("#question", "stop check");
  await page.click("#send");
  await page.getByText("Reading a source.").waitFor();
  await page.click("#stop");
  await page.locator("#stopped").waitFor({ timeout: 10_000 });

  const before = (await readdir(root)).filter((name) => name.endsWith(".md"));
  await page.click("#preview-note");
  await page.locator("#note-markdown").waitFor();
  const during = (await readdir(root)).filter((name) => name.endsWith(".md"));
  if (during.length !== before.length) throw new Error("Preview wrote a note.");
  await page.locator("#save-note").click();
  await page.getByText("Saved one new note.").waitFor();
  const notes = (await readdir(root)).filter((name) => name.endsWith(".md"));
  if (notes.length !== 1) throw new Error(`Expected one note, found ${notes.join(", ")}`);
  const saved = await readFile(path.join(root, notes[0] ?? ""), "utf8");
  if (!saved.includes("title: Citation support and article extraction")) throw new Error("The note is missing its title.");
  if (!saved.includes("created:")) throw new Error("The note is missing created.");
  if (!saved.includes("tags:")) throw new Error("The note is missing tags.");
  if (!saved.includes("sources:")) throw new Error("The note is missing sources.");

  await page.reload();
  await page.getByRole("button", { name: "Enabling Large Language Models to Generate Text with Citations" }).waitFor();
  await page.getByRole("button", { name: "Enabling Large Language Models to Generate Text with Citations" }).click();
  await page.locator("#excerpt-panel").getByText("citation quality").waitFor();

  await page.fill("#link", BLOCKED_URL);
  await page.click("#add-link");
  await page.fill("#question", "Read the blocked page");
  await page.click("#send");
  await page.locator("#blocked").waitFor({ timeout: 20_000 });
  const blocked = await page.locator("#blocked").innerText();
  if (!blocked.includes("was not read")) throw new Error(blocked);
  if (!blocked.includes("Paste the text")) throw new Error(blocked);

  await page.fill("#paste", "The library always runs page scripts.");
  await page.click("#add-paste");
  await page.locator(".source-list").getByText("The library always runs page scripts.").waitFor();
  await page.fill("#paste", "The library does not run page scripts.");
  await page.click("#add-paste");
  await page.locator(".source-list").getByText("The library does not run page scripts.").waitFor();
  await page.fill("#question", "Do these sources conflict?");
  await page.click("#send");
  await page.locator(".sides").waitFor({ timeout: 20_000 });
  const sides = await page.locator(".sides").innerText();
  if (!sides.includes("always run") || !sides.includes("do not run")) throw new Error(sides);
  console.log("Journey passed.");
} finally {
  await page.screenshot({ path: process.env.JOURNEY_SCREENSHOT || path.join(root, "journey.png"), fullPage: true }).catch(() => undefined);
  await browser.close();
  server.close();
}

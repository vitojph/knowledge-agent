# Personal Knowledge & Research Harness (v1 MVP)

- **Goal & scope:** A lean, hackable 1–2 week MVP focused on knowledge and research (not coding), built so you own and understand the agent loop.
- **Core stack:** TypeScript/Node backend (Hono + SSE streaming) on `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai` (skipping `pi-durable` and `pi-coding-agent` for v1), paired with a minimal React/Vite localhost web UI.
- **Models:** Multi-provider via `pi-ai` with your own API keys (or OpenRouter). Manual model picker in the UI per session/turn, plus one configurable fast/cheap utility model for extraction and summarization.
- **Sources & tools:**
  - Web search via a swappable `SearchProvider` interface, starting with Tavily.
  - Local URL fetcher (Mozilla Readability + Turndown to Markdown) and local file reader for Markdown and PDFs (`pdf-parse` / `pdftotext`).
  - No Playwright in v1: blocked/JS-heavy pages fail plainly so you can paste text or drop a local file.
- **Loop, workflows & rigor:**
  - Single steerable agent loop with strict source grounding (every factual claim tied to a fetched URL or local file; gaps flagged explicitly).
  - Reusable Markdown workflows in `skills/*.md` invoked via `/command` in the UI (e.g., `/brief`, `/compare`, `/paper-notes`, `/fact-check`).
  - Configurable max tool-call cap per turn (default 12) + an immediate Stop/Abort button.
- **Safety boundary:** All file tools sandboxed to one configured knowledge folder (plus optional explicit read-only source folders), with no general shell/bash tool.
- **Storage & context:**
  - Curated notes saved at the top level of the knowledge folder as plain Markdown with lightweight YAML frontmatter (`title`, `created`, `tags`, `sources`), written only on explicit request or "Save to note" with preview.
  - Raw fetched pages/PDFs cached in `_sources/` (returning bounded excerpts + file paths to the model), session logs stored as one JSONL file per session in `_sessions/`, retrieval via `ripgrep` (no vector DB), and manual `/compact` for long sessions.
- **Observability:** Collapsible trace panel in the web UI showing every tool call, arguments, returned snippets, token counts, and estimated cost per turn.

# Knowledge agent

A local research workspace. It answers from web pages and Markdown you select, shows the excerpts it inspected, and writes a note only after you preview and confirm.

The interface is served on this computer only. OpenRouter receives the question, earlier messages, and selected excerpts. Tavily receives only the public search query you enter. Notes and session logs stay in your knowledge folder.

## Setup

Use Node 24 or newer.

```bash
npm install
cp .env.example .env
```

Set these in `.env` or the server environment:

- `OPENROUTER_API_KEY` — required before a question can be sent
- `TAVILY_API_KEY` — required only for search
- `KNOWLEDGE_DIR` — a private folder outside this project

Leave the values blank in `.env.example`. The server reads them; the browser does not receive them.

## Development

```bash
npm run dev
npm run dev:client
```

Open `http://127.0.0.1:5173`. The API runs at `http://127.0.0.1:8787`.

## Use

1. Select a tool-capable model. The notice above the workspace names the provider that will receive text.
2. Enter a public search query, add an https page link, choose a Markdown file, or paste text. Search runs only when you ask, and the agent can read a result only after you choose it.
3. Ask a question, or start with `/brief` for a summary, sources, and open questions. The default tool-call limit is 12, including calls that fail. Stop cancels the turn; it does not undo provider usage already incurred.
4. Open a citation to read the inspected excerpt. Claims without an inspected excerpt are not shown as citations. Gaps and conflicting sources are shown separately.
5. Preview a note, then save. Saving writes one new Markdown file at the top of the knowledge folder. It does not overwrite an existing note.

A blocked page is not treated as read. Paste the text or choose a local Markdown file instead.

Reopen a session from the session list. Its cited excerpts come back from `_sessions/`. Session context may include material already shared with the model.

## Checks

```bash
npm run check
```

This runs lint, types, deterministic tests, a production build, and a browser journey. The journey uses checked excerpts from the citation paper and the Readability documentation. It does not call OpenRouter or Tavily.

Set `KNOWLEDGE_AGENT_FIXTURE=1` only for that local check. A live search-to-answer run needs a separate approval and is not part of `npm run check`.

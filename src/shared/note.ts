export type NoteDraft = {
  title: string;
  created: string;
  tags: string[];
  sources: string[];
  body: string;
};

function yamlString(value: string): string {
  if (value === "" || /[:#\n"'&*!|>%@`[\],{}]|^\s|\s$/.test(value)) return JSON.stringify(value);
  return value;
}

export function noteFilename(title: string): string | null {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  if (!slug) return null;
  return `${slug}.md`;
}

export function renderNote(note: NoteDraft): string {
  const tags = note.tags.length ? note.tags.map((tag) => `  - ${yamlString(tag)}`).join("\n") : "  []";
  const sources = note.sources.length ? note.sources.map((source) => `  - ${yamlString(source)}`).join("\n") : "  []";
  const tagBlock = note.tags.length ? `tags:\n${tags}` : "tags: []";
  const sourceBlock = note.sources.length ? `sources:\n${sources}` : "sources: []";
  return `---\ntitle: ${yamlString(note.title)}\ncreated: ${note.created}\n${tagBlock}\n${sourceBlock}\n---\n\n${note.body.trim()}\n`;
}

import { lstat, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";

export class FileAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileAccessError";
  }
}

const MARKDOWN = /\.(md|markdown)$/i;

async function assertInside(root: string, candidate: string): Promise<string> {
  const rootReal = await realpath(root);
  const relative = path.relative(rootReal, candidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new FileAccessError("That file is outside the knowledge folder.");
  }
  return rootReal;
}

/** Every path segment is checked so a symlink cannot point outside the folder. */
export async function resolveEligibleFile(root: string, relativePath: string): Promise<string> {
  if (!relativePath || relativePath.includes("\0")) throw new FileAccessError("That file cannot be read.");
  if (path.isAbsolute(relativePath)) throw new FileAccessError("That file is outside the knowledge folder.");
  const normalized = path.normalize(relativePath);
  if (normalized.startsWith("..") || normalized.split(path.sep).includes("..")) {
    throw new FileAccessError("That file is outside the knowledge folder.");
  }
  const parts = normalized.split(path.sep).filter(Boolean);
  if (parts[0] === "_sessions" || parts.includes("_sessions")) {
    throw new FileAccessError("Session files cannot be used as sources.");
  }
  if (!MARKDOWN.test(parts.at(-1) ?? "")) throw new FileAccessError("Only Markdown files can be selected.");

  const rootReal = await realpath(root);
  let current = rootReal;
  for (const part of parts) {
    const next = path.join(current, part);
    let info;
    try {
      info = await lstat(next);
    } catch {
      throw new FileAccessError("That Markdown file was not found in the knowledge folder.");
    }
    if (info.isSymbolicLink()) throw new FileAccessError("Symlinks are not read.");
    current = next;
  }
  await assertInside(rootReal, current);
  return current;
}

export async function listMarkdownFiles(root: string): Promise<{ relative: string; title: string }[]> {
  const rootReal = await realpath(root);
  const entries = await readdir(rootReal, { withFileTypes: true });
  const files: { relative: string; title: string }[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    if (!MARKDOWN.test(entry.name)) continue;
    files.push({ relative: entry.name, title: entry.name });
  }
  return files.sort((a, b) => a.relative.localeCompare(b.relative));
}

export async function readMarkdownFile(root: string, relativePath: string): Promise<{ title: string; text: string }> {
  const full = await resolveEligibleFile(root, relativePath);
  const text = await readFile(full, "utf8");
  const heading = text.match(/^#\s+(.+)$/m)?.[1]?.trim();
  return { title: heading || path.basename(full), text };
}

export async function writeNewNote(root: string, filename: string, markdown: string): Promise<void> {
  if (filename !== path.basename(filename) || !MARKDOWN.test(filename) || filename.startsWith(".")) {
    throw new FileAccessError("Notes are saved as a new Markdown file at the top of the knowledge folder.");
  }
  const rootReal = await realpath(root);
  const target = path.join(rootReal, filename);
  await assertInside(rootReal, target);
  try {
    await writeFile(target, markdown, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (code === "EEXIST") throw new FileAccessError("A note with that title already exists. Change the title. Nothing was overwritten.");
    throw error;
  }
}

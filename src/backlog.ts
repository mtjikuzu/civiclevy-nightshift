import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { BacklogItem } from "./types.js";

const ITEM_HEADER = /^\*\*([A-Z]\d+[a-z]?) · ([^*]+)\*\* \| (\d+) min \| Depends on (.+)$/;
const ROADMAP_HEADER = /^### ([A-Z]\d+[a-z]?) · ([^|]+?)(?: \| (.+))?$/;

function parseDependencies(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "" && entry.toLowerCase() !== "none");
}

function collectBody(lines: readonly string[]): { description: string; cases: string[] } {
  const descriptionLines: string[] = [];
  const cases: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === "") continue;
    if (/^- Given\b/.test(line)) {
      cases.push(line.slice(2).trim());
      continue;
    }
    descriptionLines.push(line.startsWith("- ") ? line.slice(2).trim() : line);
  }
  return { description: descriptionLines.join("\n"), cases };
}

function isBuildPackBoundary(line: string): boolean {
  return ITEM_HEADER.test(line) || line.startsWith("### ") || line.startsWith("## ");
}

function isSectionBoundary(line: string): boolean {
  return line.startsWith("### ") || line.startsWith("## ");
}

/** Parses the `**R6a · Title** | 35 min | Depends on ...` items of build pack section 5. */
export function parseBuildPackItems(markdown: string): BacklogItem[] {
  const lines = markdown.split(/\r?\n/);
  const items: BacklogItem[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const match = ITEM_HEADER.exec(line);
    const id = match?.[1] ?? "";
    if (!match || !id.startsWith("R")) {
      index += 1;
      continue;
    }
    const bodyLines: string[] = [];
    let cursor = index + 1;
    while (cursor < lines.length) {
      const next = lines[cursor] ?? "";
      if (isBuildPackBoundary(next)) break;
      bodyLines.push(next);
      cursor += 1;
    }
    const { description, cases } = collectBody(bodyLines);
    items.push({
      id,
      title: (match[2] ?? "").trim(),
      source: "build-pack",
      estimateMinutes: Number.parseInt(match[3] ?? "0", 10),
      dependencies: parseDependencies(match[4] ?? ""),
      description,
      cases,
      order: items.length
    });
    index = cursor;
  }
  return items;
}

/** Parses the `### E2 · Title | ... | Depends on E0, E1` items of the roadmap's extended backlog. */
export function parseRoadmapItems(markdown: string): BacklogItem[] {
  const lines = markdown.split(/\r?\n/);
  const items: BacklogItem[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const match = ROADMAP_HEADER.exec(line);
    const id = match?.[1] ?? "";
    if (!match || !id.startsWith("E")) {
      index += 1;
      continue;
    }
    const rest = match[3] ?? "";
    const segments = rest.split("|").map((segment) => segment.trim());
    const dependsSegment = segments.find((segment) => /^Depends on\b/i.test(segment));
    const dependencies = dependsSegment
      ? parseDependencies(dependsSegment.replace(/^Depends on\b/i, "").trim())
      : [];

    const bodyLines: string[] = [];
    let cursor = index + 1;
    while (cursor < lines.length) {
      const next = lines[cursor] ?? "";
      if (isSectionBoundary(next)) break;
      bodyLines.push(next);
      cursor += 1;
    }
    const { description, cases } = collectBody(bodyLines);
    items.push({
      id,
      title: (match[2] ?? "").trim(),
      source: "roadmap",
      estimateMinutes: null,
      dependencies,
      description,
      cases,
      order: 0
    });
    index = cursor;
  }
  // E items are ordered E0 to E12 regardless of file arrangement.
  items.sort((a, b) => Number.parseInt(a.id.slice(1), 10) - Number.parseInt(b.id.slice(1), 10));
  return items;
}

/** Build-pack R items in file order first, then roadmap E items. S and V items are excluded. */
export function parseBacklog(buildPackMarkdown: string, roadmapMarkdown: string): BacklogItem[] {
  const rItems = parseBuildPackItems(buildPackMarkdown);
  const eItems = parseRoadmapItems(roadmapMarkdown);
  return [...rItems, ...eItems].map((item, index) => ({ ...item, order: index }));
}

export interface BacklogFileOptions {
  productRepo: string;
  fallbackDir: string;
  readFileImpl?: (path: string) => Promise<string>;
}

async function readFirst(
  read: (path: string) => Promise<string>,
  candidates: readonly string[]
): Promise<string> {
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      return await read(candidate);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Reads the two spec files from the product repo, falling back to the read-only copies. */
export async function loadBacklogFiles(options: BacklogFileOptions): Promise<BacklogItem[]> {
  const read = options.readFileImpl ?? ((path: string) => readFile(path, "utf8"));
  const buildPack = await readFirst(read, [
    join(options.productRepo, "specs", "registry-build-pack.md"),
    join(options.fallbackDir, "registry-build-pack.md")
  ]);
  const roadmap = await readFirst(read, [
    join(options.productRepo, "specs", "roadmap-v1.2.md"),
    join(options.fallbackDir, "roadmap-v1.2.md")
  ]);
  return parseBacklog(buildPack, roadmap);
}

import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import type { DocumentChunk, LocalQAConfig } from "./types.js";
import { chunkText } from "./utils/chunking.js";
import { sha256, sha256Buffer } from "./utils/hash.js";

const BINARY_EXTENSIONS = new Set([".pdf"]);

const SUPPORTED_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".pdf",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".hpp",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".sh",
  ".bash",
  ".zsh",
  ".sql",
  ".html",
  ".css",
  ".scss",
  ".svelte",
  ".vue",
  ".rb",
  ".php",
  ".swift",
  ".kt",
  ".scala",
  ".r",
  ".R",
  ".lua",
  ".zig",
  ".nim",
  ".ex",
  ".exs",
  ".erl",
  ".clj",
  ".org",
  ".rst",
]);

const IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  ".svn",
  "__pycache__",
  ".next",
  ".nuxt",
  "dist",
  "build",
  "target",
  ".cache",
  "vendor",
  ".venv",
  "venv",
]);

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB for text files
const MAX_PDF_SIZE = 50 * 1024 * 1024; // 50MB for PDFs
const MAX_CONTENT_CHARS = 200_000;
const MAX_PDF_PAGES = 500;

function getMaxSize(filePath: string): number {
  const ext = path.extname(filePath).toLowerCase();
  return ext === ".pdf" ? MAX_PDF_SIZE : MAX_FILE_SIZE;
}

/**
 * Recursively discover supported files in a directory.
 */
export async function discoverFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  await walk(dir, results);
  return results;
}

async function walk(dir: string, results: string[]): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") && entry.name !== ".") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORE_DIRS.has(entry.name)) {
        await walk(full, results);
      }
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (SUPPORTED_EXTENSIONS.has(ext)) {
        results.push(full);
      }
    }
  }
}

/**
 * Read a file and return its text content.
 * Handles PDF extraction and size limits.
 */
export async function readFileContent(
  filePath: string,
): Promise<string | null> {
  const stat = await fs.stat(filePath);
  if (stat.size > getMaxSize(filePath)) {
    return null;
  }

  const ext = path.extname(filePath).toLowerCase();

  if (ext === ".pdf") {
    return extractPdfText(filePath);
  }

  const content = await fs.readFile(filePath, "utf-8");
  if (content.length > MAX_CONTENT_CHARS) {
    return content.slice(0, MAX_CONTENT_CHARS);
  }
  return content;
}

async function extractPdfText(filePath: string): Promise<string | null> {
  try {
    const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const require = createRequire(import.meta.url);
    const cMapUrl = path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "cmaps") + "/";
    const data = new Uint8Array(await fs.readFile(filePath));
    const doc = await pdfjsLib.getDocument({ data, cMapUrl, cMapPacked: true }).promise;
    const pageCount = Math.min(doc.numPages, MAX_PDF_PAGES);
    if (doc.numPages > MAX_PDF_PAGES) {
      console.warn(
        `[pdf] ${filePath}: truncated to ${MAX_PDF_PAGES}/${doc.numPages} pages`,
      );
    }

    const pages: string[] = [];
    for (let i = 1; i <= pageCount; i++) {
      const page = await doc.getPage(i);
      const textContent = await page.getTextContent();
      const text = textContent.items
        .map((item: any) => (item as { str?: string }).str ?? "")
        .join(" ");
      pages.push(text);
    }
    return pages.join("\n\n");
  } catch (err) {
    console.warn(`[pdf] Failed to parse ${filePath}: ${String(err)}`);
    return null;
  }
}

export type ProcessFileResult = {
  chunks: DocumentChunk[];
  contentHash: string;
  mtimeMs: number;
};

/**
 * Process a file: read content, chunk it, return document chunks + file metadata.
 * Returns file hash and mtime alongside chunks to avoid re-reading the file.
 */
export async function processFile(
  filePath: string,
  basePath: string,
  chunking: LocalQAConfig["chunking"],
): Promise<ProcessFileResult | null> {
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    return null;
  }
  if (stat.size > getMaxSize(filePath)) {
    return null;
  }

  const ext = path.extname(filePath).toLowerCase();
  let content: string | null;
  let contentHash: string;

  if (ext === ".pdf") {
    content = await extractPdfText(filePath);
    // Hash binary content for PDFs (utf-8 read corrupts binary data)
    try {
      const buf = await fs.readFile(filePath);
      contentHash = sha256Buffer(buf);
    } catch {
      return null;
    }
  } else {
    let rawContent: string;
    try {
      rawContent = await fs.readFile(filePath, "utf-8");
    } catch {
      return null;
    }
    content =
      rawContent.length > MAX_CONTENT_CHARS
        ? rawContent.slice(0, MAX_CONTENT_CHARS)
        : rawContent;
    contentHash = sha256(rawContent);
  }

  if (!content || content.trim().length === 0) {
    return null;
  }
  const relPath = path.relative(basePath, filePath).replace(/\\/g, "/");
  const rawChunks = chunkText(content, chunking);

  const chunks = rawChunks.map((chunk) => ({
    id: sha256(`${relPath}:${chunk.startLine}:${chunk.endLine}:${chunk.hash}`),
    text: chunk.text,
    hash: chunk.hash,
    path: relPath,
    startLine: chunk.startLine,
    endLine: chunk.endLine,
  }));

  return { chunks, contentHash, mtimeMs: stat.mtimeMs };
}

/**
 * Get file hash (content-based) and mtime for change detection.
 * Uses binary read for non-text files (PDF) to produce a stable hash.
 */
export async function getFileInfo(
  filePath: string,
  log?: (msg: string) => void,
): Promise<{ hash: string; mtimeMs: number } | null> {
  try {
    const stat = await fs.stat(filePath);
    const maxSize = getMaxSize(filePath);
    if (stat.size > maxSize) {
      log?.(`[index] Skipped (${(stat.size / 1024 / 1024).toFixed(1)}MB > ${(maxSize / 1024 / 1024).toFixed(0)}MB limit): ${filePath}`);
      return null;
    }
    const ext = path.extname(filePath).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) {
      const buf = await fs.readFile(filePath);
      return { hash: sha256Buffer(buf), mtimeMs: stat.mtimeMs };
    }
    const content = await fs.readFile(filePath, "utf-8");
    return { hash: sha256(content), mtimeMs: stat.mtimeMs };
  } catch {
    return null;
  }
}

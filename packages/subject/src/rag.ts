import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { sha256, type LlmClient } from "@ta/core";

export type RagDoc = { id: string; source: string; text: string };
export type Chunk = { id: string; docId: string; source: string; text: string };
export type Hit = { chunkId: string; docId: string; source: string; score: number; text: string };

export type ChunkOptions = { maxChars?: number; overlapChars?: number };

/**
 * Split on paragraphs, then pack paragraphs into chunks up to `maxChars`.
 * A paragraph longer than `maxChars` is cut into windows with `overlapChars` overlap.
 */
export function chunkDoc(doc: RagDoc, opts: ChunkOptions = {}): Chunk[] {
  const maxChars = opts.maxChars ?? 400;
  const overlap = Math.min(opts.overlapChars ?? 60, Math.floor(maxChars / 2));
  const pieces: string[] = [];
  for (const para of doc.text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)) {
    if (para.length <= maxChars) {
      pieces.push(para);
      continue;
    }
    for (let start = 0; start < para.length; start += maxChars - overlap) {
      pieces.push(para.slice(start, start + maxChars));
      if (start + maxChars >= para.length) break;
    }
  }
  const chunks: string[] = [];
  let current = "";
  for (const piece of pieces) {
    if (current && current.length + piece.length + 2 > maxChars) {
      chunks.push(current);
      current = piece;
    } else {
      current = current ? `${current}\n\n${piece}` : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks.map((text, i) => ({
    id: `${doc.id}#${i}`,
    docId: doc.id,
    source: doc.source,
    text,
  }));
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/** Embedding cache keyed by sha256(model + text). Optionally persisted to a JSON file. */
export type EmbeddingCache = {
  get(model: string, text: string): number[] | undefined;
  set(model: string, text: string, vector: number[]): void;
  save(): void;
};

export function createEmbeddingCache(path?: string): EmbeddingCache {
  const store: Record<string, number[]> =
    path && existsSync(path)
      ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, number[]>)
      : {};
  let dirty = false;
  const key = (model: string, text: string) => sha256(`${model}\n${text}`);
  return {
    get: (model, text) => store[key(model, text)],
    set(model, text, vector) {
      store[key(model, text)] = vector;
      dirty = true;
    },
    save() {
      if (!path || !dirty) return;
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(store));
      dirty = false;
    },
  };
}

export type RagIndex = {
  chunks: Chunk[];
  search(query: string, k?: number): Promise<Hit[]>;
};

export type BuildIndexOptions = ChunkOptions & {
  llm: LlmClient;
  cache?: EmbeddingCache;
  /** Embed in batches of this size. */
  batchSize?: number;
};

async function embedAll(texts: string[], opts: BuildIndexOptions): Promise<number[][]> {
  const model = opts.llm.embeddingModel;
  const cache = opts.cache ?? createEmbeddingCache();
  const missing = [...new Set(texts.filter((t) => cache.get(model, t) === undefined))];
  const batch = opts.batchSize ?? 32;
  for (let i = 0; i < missing.length; i += batch) {
    const slice = missing.slice(i, i + batch);
    const res = await opts.llm.embed(slice);
    slice.forEach((t, j) => cache.set(model, t, res.vectors[j] ?? []));
  }
  cache.save();
  return texts.map((t) => cache.get(model, t) ?? []);
}

/** Chunk and embed `docs`; returns an in-memory index searched by cosine similarity. */
export async function buildIndex(docs: RagDoc[], opts: BuildIndexOptions): Promise<RagIndex> {
  const chunks = docs.flatMap((d) => chunkDoc(d, opts));
  const vectors = await embedAll(
    chunks.map((c) => c.text),
    opts,
  );
  return {
    chunks,
    async search(query, k = 3) {
      const [q] = await embedAll([query], opts);
      return chunks
        .map((c, i) => ({
          chunkId: c.id,
          docId: c.docId,
          source: c.source,
          score: Number(cosine(q ?? [], vectors[i] ?? []).toFixed(4)),
          text: c.text,
        }))
        .toSorted((a, b) => b.score - a.score || (a.chunkId < b.chunkId ? -1 : 1))
        .slice(0, k);
    },
  };
}

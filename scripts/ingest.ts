import { Index } from '@upstash/vector';
import { readFileSync, readdirSync } from 'fs';
import { join, extname, basename } from 'path';

const index = new Index({
  url: process.env.UPSTASH_VECTOR_REST_URL!,
  token: process.env.UPSTASH_VECTOR_REST_TOKEN!,
});

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

interface Chunk {
  id: string;
  vector: number[];
  metadata: {
    hero: string;
    topic: string;
    text: string;
    source: string;
  };
}

interface SemanticChunk {
  topic: string;   // e.g. "ability-sleep_dagger", "stats", "overview"
  text: string;
}

/**
 * Split a hero guide into semantic chunks: one per section (##/###),
 * with the hero name and section header prefixed so each chunk is
 * self-contained for embedding and retrieval.
 */
function splitIntoSemanticChunks(markdown: string, heroName: string): SemanticChunk[] {
  const chunks: SemanticChunk[] = [];

  // Split on ## and ### headers, keeping the header line
  const lines = markdown.split('\n');
  const sections: Array<{ header: string; body: string[] }> = [];
  let current: { header: string; body: string[] } | null = null;

  for (const line of lines) {
    const m = line.match(/^(#{2,3})\s+(.*)$/);
    if (m) {
      if (current) sections.push(current);
      current = { header: m[2].trim(), body: [] };
    } else if (current) {
      current.body.push(line);
    }
  }
  if (current) sections.push(current);

  for (const section of sections) {
    const body = section.body.join('\n').trim();
    if (body.length < 40) continue; // skip tiny sections
    // Prefix with hero + section title so embeddings are self-contained
    const text = `${heroName} — ${section.header}\n${body}`;
    chunks.push({ topic: slugify(section.header), text });
  }

  // If no sections matched (tiny file), fall back to whole doc
  if (chunks.length === 0) {
    chunks.push({ topic: 'guide', text: markdown.trim() });
  }

  return chunks;
}

function slugify(s: string): string {
  return s.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'section';
}

async function embedText(text: string, apiKey: string): Promise<number[]> {
  const MAX_ATTEMPTS = 6;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const res = await fetch(
      `${GEMINI_BASE}/models/gemini-embedding-001:embedContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: { parts: [{ text }] },
          outputDimensionality: 1536,
        }),
      }
    );
    if (res.ok) {
      const data = await res.json();
      const values = data.embedding?.values;
      if (!values || values.length !== 1536) throw new Error('Unexpected embedding dimensions');
      return values;
    }
    // Retry on 429 (free-tier RPM limit) with exponential backoff
    if (res.status === 429 && attempt < MAX_ATTEMPTS) {
      const delay = Math.min(30000, 2000 * 2 ** (attempt - 1));
      console.log(`  429 rate-limited, retrying in ${delay / 1000}s (attempt ${attempt}/${MAX_ATTEMPTS})`);
      await new Promise(r => setTimeout(r, delay));
      continue;
    }
    const err = await res.text();
    throw new Error(`Embedding API error: ${res.status} ${err.slice(0, 200)}`);
  }
  throw new Error('Embedding failed after retries');
}

async function ingest() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error('GEMINI_API_KEY is not set.');
    process.exit(1);
  }

  const dataDir = join(process.cwd(), 'data');

  try {
    // Reset: remove stale vectors (previous hash-based ingestion was invalid)
    try {
      await index.reset();
      console.log('Reset index (cleared stale vectors)');
    } catch (resetErr) {
      console.warn('Index reset failed (may be unsupported on this tier):', resetErr);
    }

    const files = readdirSync(dataDir);
    console.log(`Found ${files.length} files in /data`);

    const allChunks: Chunk[] = [];

    for (const file of files) {
      const ext = extname(file).toLowerCase();
      if (!['.md', '.txt', '.json'].includes(ext)) continue;

      const content = readFileSync(join(dataDir, file), 'utf-8');
      const heroName = basename(file, ext).replace(/_/g, ' ').replace(/-/g, ' ');

      const chunks = splitIntoSemanticChunks(content, heroName);
      console.log(`Processing ${file}: ${chunks.length} chunks`);

      for (let i = 0; i < chunks.length; i++) {
        const vector = await embedText(chunks[i].text, apiKey);
        allChunks.push({
          id: `${file}-${i}`,
          vector,
          metadata: {
            hero: heroName,
            topic: chunks[i].topic,
            text: chunks[i].text,
            source: file,
          },
        });
      }
    }

    if (allChunks.length === 0) {
      console.log('No chunks to ingest. Add files to /data first.');
      return;
    }

    // Upsert in batches
    const batchSize = 100;
    for (let i = 0; i < allChunks.length; i += batchSize) {
      const batch = allChunks.slice(i, i + batchSize);
      await index.upsert(batch);
      console.log(`Upserted batch ${i / batchSize + 1}/${Math.ceil(allChunks.length / batchSize)}`);
    }

    console.log(`✅ Ingested ${allChunks.length} chunks from ${files.length} files with gemini-embedding-001 (1536d)`);
  } catch (error) {
    console.error('Ingestion failed:', error);
    process.exit(1);
  }
}

ingest();
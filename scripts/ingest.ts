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

function splitIntoChunks(text: string, maxChars = 2000): string[] {
  const sentences = text.split(/(?<=[.!?])\s+/).filter(s => s.trim().length > 20);
  const chunks: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if ((current + sentence).length > maxChars) {
      if (current) chunks.push(current.trim());
      current = sentence;
    } else {
      current += sentence + ' ';
    }
  }
  if (current) chunks.push(current.trim());

  return chunks;
}

async function embedText(text: string, apiKey: string): Promise<number[]> {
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
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Embedding API error: ${res.status} ${err.slice(0, 200)}`);
  }
  const data = await res.json();
  const values = data.embedding?.values;
  if (!values || values.length !== 1536) throw new Error('Unexpected embedding dimensions');
  return values;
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

      const chunks = splitIntoChunks(content);
      console.log(`Processing ${file}: ${chunks.length} chunks`);

      for (let i = 0; i < chunks.length; i++) {
        const vector = await embedText(chunks[i], apiKey);
        allChunks.push({
          id: `${file}-${i}`,
          vector,
          metadata: {
            hero: heroName,
            topic: `chunk-${i}`,
            text: chunks[i],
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
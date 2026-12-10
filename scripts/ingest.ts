import { Index } from '@upstash/vector';
import { readFileSync, readdirSync } from 'fs';
import { join, extname, basename } from 'path';

const UPSTASH_URL = process.env.UPSTASH_VECTOR_REST_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_VECTOR_REST_TOKEN;

if (!UPSTASH_URL || !UPSTASH_TOKEN) {
  console.warn('UPSTASH_VECTOR_REST_URL/TOKEN not set — skipping RAG ingestion.');
  console.warn('Add them as GitHub secrets (or run locally with them exported) to populate the vector index.');
  process.exit(0);
}

const index = new Index({
  url: UPSTASH_URL,
  token: UPSTASH_TOKEN,
});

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

function splitIntoChunks(text: string, maxTokens = 500): string[] {
  const sentences = text.split(/[.!?]+/).filter(s => s.trim().length > 20);
  const chunks: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if ((current + sentence).length > maxTokens * 4) {
      if (current) chunks.push(current.trim());
      current = sentence;
    } else {
      current += sentence + '. ';
    }
  }
  if (current) chunks.push(current.trim());

  return chunks;
}

// Simple hash-based embedding for testing purposes
function hashEmbed(text: string, dimensions: number = 1536): number[] {
  const hash = (str: string): number[] => {
    const result: number[] = new Array(dimensions).fill(0);
    let hashVal = 0;
    for (let i = 0; i < str.length; i++) {
      hashVal = ((hashVal << 5) - hashVal + str.charCodeAt(i)) & 0xffffffff;
    }

    for (let i = 0; i < dimensions; i++) {
      const seed = (hashVal + i * 1103515245 + 12345) & 0xffffffff;
      result[i] = ((seed % 32768) / 32768) * 2 - 1; // Normalize to [-1, 1]
    }
    return result;
  };
  return hash(text);
}

async function embedText(text: string): Promise<number[]> {
  // Try OpenAI first (most reliable)
  const OPENAI_API_KEY = process.env.OPENAI_API_KEY;

  if (OPENAI_API_KEY) {
    try {
      const response = await fetch('https://api.openai.com/v1/embeddings', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${OPENAI_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'text-embedding-3-small',
          input: text,
        }),
      });

      if (response.ok) {
        const data = await response.json();
        return data.data[0].embedding;
      }
      console.log(`OpenAI embed failed (status ${response.status}), trying Gemini...`);
    } catch (e) {
      console.log('OpenAI embed failed, trying Gemini...');
    }
  }

  // Try Gemini embeddings second
  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

  if (GEMINI_API_KEY) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1/models/text-embedding-001:embedContent?key=${GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            content: { parts: [{ text }] },
          }),
        }
      );

      if (response.ok) {
        const data = await response.json();
        if (data.embedding?.values) return data.embedding.values;
      }
      console.log(`Gemini embed failed (status ${response.status}), using fallback`);
    } catch (e) {
      console.log('Gemini embed failed, using fallback');
    }
  }

  // Fallback to simple hash-based embedding
  console.log('Using hash-based fallback embedding...');
  return hashEmbed(text);
}

async function ingest() {
  const dataDir = join(process.cwd(), 'data');

  try {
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
        const vector = await embedText(chunks[i]);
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

    console.log(`✅ Ingested ${allChunks.length} chunks from ${files.length} files`);
  } catch (error) {
    console.error('Ingestion failed:', error);
    process.exit(1);
  }
}

ingest();
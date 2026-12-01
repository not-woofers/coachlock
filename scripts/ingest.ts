import { Index } from '@upstash/vector';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { readFileSync, readdirSync } from 'fs';
import { join, extname, basename } from 'path';

const index = new Index({
  url: process.env.UPSTASH_VECTOR_REST_URL!,
  token: process.env.UPSTASH_VECTOR_REST_TOKEN!,
});

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY!);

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

async function embedText(text: string): Promise<number[]> {
  const model = genAI.getGenerativeModel({ model: 'embedding-001' });
  const result = await model.embedContent(text);
  return result.embedding.values;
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
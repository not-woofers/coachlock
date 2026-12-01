import { NextRequest, NextResponse } from 'next/server';
import { Index } from '@upstash/vector';
import { GoogleGenerativeAI } from '@google/generative-ai';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

const index = new Index({
  url: process.env.UPSTASH_VECTOR_REST_URL!,
  token: process.env.UPSTASH_VECTOR_REST_TOKEN!,
});

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY!);

export async function POST(req: NextRequest) {
  try {
    const { messages } = await req.json();

    const lastMessage = messages[messages.length - 1]?.content || '';

    // Search for relevant context in vector DB
    const searchResults = await index.query({
      vector: await embedQuery(lastMessage),
      topK: 5,
      includeMetadata: true,
    });

    const context = searchResults
      .map(r => r.metadata?.text as string)
      .filter(Boolean)
      .join('\n\n---\n\n');

    // Build prompt with context
    const systemPrompt = `You are Coachlock, an AI assistant for Deadlock (Valve's 6v6 MOBA).
Answer questions about hero builds, counters, abilities, and strategy using the provided context.
If the context doesn't contain the answer, say so and give general advice.
Be concise and practical.`;

    const userPrompt = context
      ? `Context from curated guides:\n${context}\n\nQuestion: ${lastMessage}`
      : lastMessage;

    const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });

    const result = await model.generateContent([
      { text: systemPrompt },
      { role: 'user', parts: [{ text: userPrompt }] },
    ]);

    const response = result.response.text();

    return NextResponse.json({
      content: response,
      sources: searchResults.map(r => ({
        hero: r.metadata?.hero,
        topic: r.metadata?.topic,
      })),
    });
  } catch (error) {
    console.error('Chat error:', error);
    return NextResponse.json({ error: 'Failed to generate response' }, { status: 500 });
  }
}

async function embedQuery(text: string): Promise<number[]> {
  const model = genAI.getGenerativeModel({ model: 'embedding-001' });
  const result = await model.embedContent(text);
  return result.embedding.values;
}
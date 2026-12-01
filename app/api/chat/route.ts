import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

// Direct Gemini API calls (v1) to avoid SDK version issues
async function embedText(text: string, apiKey: string): Promise<number[]> {
  const url = `https://generativelanguage.googleapis.com/v1/models/textembedding-gecko:embedContent?key=${apiKey}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: { parts: [{ text }] } }),
  });
  if (!res.ok) throw new Error(`Embedding failed: ${res.status}`);
  const data = await res.json();
  return data.embedding?.values || data.values || [];
}

async function generateText(prompt: string, systemPrompt: string, apiKey: string): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1/models/gemini-1.5-flash:generateContent?key=${apiKey}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        { role: 'user', parts: [{ text: systemPrompt }, { text: prompt }] }
      ]
    }),
  });
  if (!res.ok) throw new Error(`Generation failed: ${res.status}`);
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

export async function POST(req: NextRequest) {
  try {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      return NextResponse.json({
        content: 'GEMINI_API_KEY is not set. Add to Vercel → Settings → Environment Variables.',
        error: 'MISSING_GEMINI_KEY',
      }, { status: 500 });
    }

    const { messages } = await req.json();
    const lastMessage = messages[messages.length - 1]?.content || '';

    // 1. Get context from Upstash Vector
    let context = '';
    let sources: Array<{ hero?: string; topic?: string }> = [];

    const upstashUrl = process.env.UPSTASH_VECTOR_REST_URL;
    const upstashToken = process.env.UPSTASH_VECTOR_REST_TOKEN;

    if (upstashUrl && upstashToken) {
      try {
        const { Index } = await import('@upstash/vector');
        const index = new Index({ url: upstashUrl, token: upstashToken });

        const vector = await embedText(lastMessage, geminiKey);

        const searchResults = await index.query({
          vector,
          topK: 5,
          includeMetadata: true,
        });

        context = searchResults
          .map(r => r.metadata?.text as string)
          .filter(Boolean)
          .join('\n\n---\n\n');

        sources = searchResults.map(r => ({
          hero: r.metadata?.hero as string | undefined,
          topic: r.metadata?.topic as string | undefined,
        }));
      } catch (ragError) {
        console.error('RAG error (continuing without context):', ragError);
      }
    }

    // 2. Generate response with Gemini
    const systemPrompt = `You are Coachlock, an AI assistant for Deadlock (Valve's 6v6 MOBA).
Answer questions about hero builds, counters, abilities, and strategy using the provided context.
If the context doesn't contain the answer, say so and give general advice.
Be concise and practical.`;

    const userPrompt = context
      ? `Context from curated guides:\n${context}\n\nQuestion: ${lastMessage}`
      : lastMessage;

    try {
      const response = await generateText(userPrompt, systemPrompt, geminiKey);
      return NextResponse.json({ content: response, sources });
    } catch (genError) {
      return NextResponse.json({
        content: `Gemini API error: ${(genError as Error).message}. Check API key permissions.`,
        error: 'GEMINI_API_FAILED',
      }, { status: 500 });
    }
  } catch (error) {
    console.error('Chat error:', error);
    return NextResponse.json({
      content: `Server error: ${(error as Error).message}`,
      error: 'INTERNAL_ERROR',
    }, { status: 500 });
  }
}
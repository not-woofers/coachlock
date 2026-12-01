import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

// OpenAI embeddings (most reliable fallback)
async function embedWithOpenAI(text: string): Promise<number[]> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY not set');

  const res = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model: 'text-embedding-3-small', input: text }),
  });

  if (!res.ok) throw new Error(`OpenAI embed failed: ${res.status}`);
  const data = await res.json();
  return data.data[0].embedding;
}

// Generate text with OpenAI (most reliable fallback)
async function generateWithOpenAI(
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY not set');

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!res.ok) throw new Error(`OpenAI gen failed: ${res.status}`);
  const data = await res.json();
  return data.choices[0].message.content;
}

export async function POST(req: NextRequest) {
  try {
    const geminiKey = process.env.GEMINI_API_KEY;
    const openaiKey = process.env.OPENAI_API_KEY;

    if (!geminiKey && !openaiKey) {
      return NextResponse.json({
        content: 'No API keys configured. Add GEMINI_API_KEY and/or OPENAI_API_KEY to Vercel → Settings → Environment Variables.',
        error: 'NO_API_KEY',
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

        const vector = openaiKey
          ? await embedWithOpenAI(lastMessage)
          : await embedWithGemini(lastMessage, geminiKey!);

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

    // 2. Generate response with AI
    const systemPrompt = `You are Coachlock, an AI assistant for Deadlock (Valve's 6v6 MOBA).
Answer questions about hero builds, counters, abilities, and strategy using the provided context.
If the context doesn't contain the answer, say so and give general advice.
Be concise and practical.`;

    const userPrompt = context
      ? `Context from curated guides:\n${context}\n\nQuestion: ${lastMessage}`
      : lastMessage;

    try {
      if (openaiKey) {
        const response = await generateWithOpenAI(systemPrompt, userPrompt);
        return NextResponse.json({ content: response, sources });
      }
      const response = await generateWithGemini(systemPrompt, userPrompt, geminiKey!);
      return NextResponse.json({ content: response, sources });
    } catch (genError) {
      const err = genError as Error;
      console.error('Generation error:', err);
      return NextResponse.json({
        content: `AI error: ${err.message}. Check API keys and enable Generative Language API in Google Cloud Console.`,
        error: 'AI_API_FAILED',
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

// Helper for Gemini embedding
async function embedWithGemini(text: string, apiKey: string): Promise<number[]> {
  // Try textembedding-gecko first
  let url = `https://generativelanguage.googleapis.com/v1/models/textembedding-gecko:embedContent?key=${apiKey}`;
  let res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: { role: 'user', parts: [{ text }] } }),
  });

  if (res.ok) {
    const data = await res.json();
    if (data.embedding?.values) return data.embedding.values;
  }

  // Fallback: try embedding-001 with v1beta
  url = `https://generativelanguage.googleapis.com/v1beta/models/embedding-001:embedContent?key=${apiKey}`;
  res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });

  if (res.ok) {
    const data = await res.json();
    if (data.embedding?.values) return data.embedding.values;
  }

  throw new Error(`Embedding failed: ${res.status} ${await res.text()}`);
}

// Helper for Gemini text generation
async function generateWithGemini(
  systemPrompt: string,
  userPrompt: string,
  apiKey: string
): Promise<string> {
  // Try gemini-1.5-flash first
  let url = `https://generativelanguage.googleapis.com/v1/models/gemini-1.5-flash:generateContent?key=${apiKey}`;
  let res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        { role: 'user', parts: [{ text: systemPrompt }, { text: userPrompt }] }
      ]
    }),
  });

  if (res.ok) {
    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (text) return text;
  }

  // Fallback: try gemini-pro with v1beta
  url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-pro:generateContent?key=${apiKey}`;
  res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        { role: 'user', parts: [{ text: systemPrompt }, { text: userPrompt }] }
      ]
    }),
  });

  if (!res.ok) throw new Error(`Generation failed: ${res.status} ${await res.text()}`);

  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('No response from Gemini');
  return text;
}
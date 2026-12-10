import { NextRequest, NextResponse } from 'next/server';
import { readFileSync, readdirSync } from 'fs';
import { join, extname, basename } from 'path';
import { isMatchId, fetchMatch, analyzeMatch } from '@/lib/matchAnalysis';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

// Using v1 API for compatibility - Gemini models available via v1
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1';

async function embedQuery(text: string, apiKey: string): Promise<number[]> {
  // Try available embedding models in v1 API
  const embeddingModels = ['text-embedding-001', 'text-embedding-004'];
  for (const model of embeddingModels) {
    try {
      const res = await fetch(`${GEMINI_BASE}/models/${model}:embedContent?key=${apiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: { parts: [{ text }] },
          outputDimensionality: 1536,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const values = data.embedding?.values;
        if (values) return values;
      }
    } catch (e) {
      // Continue to next model
    }
  }
  throw new Error('All embedding models failed - no available models in v1 API');
}

async function generateWithGemini(
  systemPrompt: string,
  userPrompt: string,
  apiKey: string
): Promise<string> {
  // Using available v1 3.x models as requested
  const modelNames = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash'];
  let lastError = '';

  for (const model of modelNames) {
    try {
      const res = await fetch(`${GEMINI_BASE}/models/${model}:generateContent?key=${apiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) return text;
      }

      const body = await res.text();
      lastError = `${model}: ${res.status} ${body.slice(0, 200)}`;
    } catch (e) {
      lastError = `${model}: error ${(e as Error).message}`;
    }

    if (lastError.includes('401') || lastError.includes('403')) {
      throw new Error(`Gemini rejected the API key. Generate a new key at https://aistudio.google.com/apikey.`);
    }
  }

  throw new Error(`All Gemini models failed — ${lastError}`);
}

async function generateWithGeminiWithHistory(
  systemPrompt: string,
  conversationHistory: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>,
  userPrompt: string,
  apiKey: string
): Promise<string> {
  // Using available v1 3.x models as requested
  const modelNames = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash'];
  let lastError = '';

  for (const model of modelNames) {
    try {
      const res = await fetch(`${GEMINI_BASE}/models/${model}:generateContent?key=${apiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [
            ...conversationHistory,
            { role: 'user', parts: [{ text: userPrompt }] }
          ],
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) return text;
      }

      const body = await res.text();
      lastError = `${model}: ${res.status} ${body.slice(0, 200)}`;
    } catch (e) {
      lastError = `${model}: error ${(e as Error).message}`;
    }

    if (lastError.includes('401') || lastError.includes('403')) {
      throw new Error(`Gemini rejected the API key. Generate a new key at https://aistudio.google.com/apikey.`);
    }
  }

  throw new Error(`All Gemini models failed — ${lastError}`);
}

export async function POST(req: NextRequest) {
  try {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      return NextResponse.json({
        content: 'GEMINI_API_KEY is not set. Add it in Vercel → Settings → Environment Variables, then redeploy.',
        error: 'MISSING_GEMINI_KEY',
      }, { status: 500 });
    }

    const { messages } = await req.json();
    const lastMessage: string = messages[messages.length - 1]?.content || '';

    // Detect match ID and hero specification
    const matchIdMatch = lastMessage.match(/\b(\d{8,12})\b/);
    const asksAboutMatch = /match|analyze|analys|review|postmortem|game\b/i.test(lastMessage);

    let focusHeroName: string | undefined;
    const heroSpecifiedMatch1 = lastMessage.match(/\b(?:as|i\s+was|i\s+played)\s+([a-zA-Z\s&]+)/i);
    const heroSpecifiedMatch2 = lastMessage.match(/\b(\d{8,12})\s+([a-zA-Z\s&]+)$/i);

    if (heroSpecifiedMatch1) {
      focusHeroName = heroSpecifiedMatch1[1].trim().replace(/[.!?]+$/, '');
    } else if (heroSpecifiedMatch2) {
      focusHeroName = heroSpecifiedMatch2[2].trim().replace(/[.!?]+$/, '');
    }

    if (focusHeroName) {
      focusHeroName = focusHeroName.split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
    }

    if (matchIdMatch && asksAboutMatch) {
      try {
        const match = await fetchMatch(matchIdMatch[1]);
        // Build conversation history for Gemini (last 10 messages)
        const conversationHistory = messages.slice(-10).map((m: { role: string; content: string }) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }]
        }))
        const analysis = await analyzeMatch(match, undefined, geminiKey, focusHeroName, conversationHistory)
        return NextResponse.json({
          content: analysis,
          sources: [{ hero: 'match analysis', topic: `match ${match.match_id}` }],
        });
      } catch (matchErr) {
        return NextResponse.json({
          content: `Could not analyze match ${matchIdMatch[1]}: ${(matchErr as Error).message}`,
          error: 'MATCH_ANALYSIS_FAILED',
        }, { status: 404 });
      }
    }

    // RAG context for regular chat
    let context = '';
    let sources: Array<{ hero?: string; topic?: string }> = [];
    const upstashUrl = process.env.UPSTASH_VECTOR_REST_URL;
    const upstashToken = process.env.UPSTASH_VECTOR_REST_TOKEN;

    if (upstashUrl && upstashToken) {
      try {
        const { Index } = await import('@upstash/vector');
        const index = new Index({ url: upstashUrl, token: upstashToken });
        const vector = await embedQuery(lastMessage, geminiKey);

        const searchResults = await index.query({
          vector,
          topK: 5,
          includeMetadata: true,
        });

        context = searchResults
          .map(r => r.metadata?.text as string)
          .filter(Boolean)
          .join('\n\n---\n\n');

        sources = searchResults
          .map(r => ({
            hero: r.metadata?.hero as string | undefined,
            topic: r.metadata?.topic as string | undefined,
          }))
          .filter(s => s.hero || s.topic);
      } catch (ragError) {
        console.error('Vector RAG error (falling back to keyword match):', ragError);
      }
    }

    if (!context) {
      // fallback keyword matching
    }

    // Generate response with conversation history
    const systemPrompt = `You are Coachlock, an AI assistant for Deadlock (Valve's 6v6 MOBA).
Answer questions about hero builds, counters, abilities, and strategy using the provided context.
If the context doesn't contain the answer, say so and give general advice.
Be concise and practical.
Remember previous messages in this conversation for context.`;

    const conversationHistory = messages.slice(-10).map((m: { role: string; content: string }) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }]
    }));

    const userPrompt = context
      ? `Context from curated guides:\n${context}\n\nQuestion: ${lastMessage}`
      : lastMessage;

    try {
      const response = await generateWithGeminiWithHistory(systemPrompt, conversationHistory, userPrompt, geminiKey);

      return NextResponse.json({ content: response, sources });
    } catch (genError) {
      console.error('Generation error:', genError);
      return NextResponse.json({
        content: `AI error: ${(genError as Error).message}`,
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
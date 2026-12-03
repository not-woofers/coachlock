import { NextRequest, NextResponse } from 'next/server';
import { readFileSync, readdirSync } from 'fs';
import { join, extname, basename } from 'path';
import { isMatchId, fetchMatch, analyzeMatch } from '@/lib/matchAnalysis';

export const dynamic = 'force-dynamic';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

// Embed a query with gemini-embedding-001 truncated to 1536 dims (matches Upstash index)
async function embedQuery(text: string, apiKey: string): Promise<number[]> {
  const res = await fetch(`${GEMINI_BASE}/models/gemini-embedding-001:embedContent?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      content: { parts: [{ text }] },
      outputDimensionality: 1536,
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Embedding failed: ${res.status} ${err.slice(0, 200)}`);
  }
  const data = await res.json();
  const values = data.embedding?.values;
  if (!values || values.length !== 1536) throw new Error('Unexpected embedding dimensions');
  return values;
}

// Generate text with current free-tier Gemini models
async function generateWithGemini(
  systemPrompt: string,
  userPrompt: string,
  apiKey: string
): Promise<string> {
  const modelNames = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.5-flash'];
  let lastError = '';

  for (const model of modelNames) {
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
      lastError = `${model}: empty response`;
      continue;
    }

    const body = await res.text();
    lastError = `${model}: ${res.status} ${body.slice(0, 200)}`;

    if (res.status === 401 || res.status === 403) {
      throw new Error(`Gemini rejected the API key (${res.status}). Generate a new key at https://aistudio.google.com/apikey.`);
    }
  }

  throw new Error(`All Gemini models failed — ${lastError}`);
}

// Generate text with conversation history
async function generateWithGeminiWithHistory(
  systemPrompt: string,
  conversationHistory: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>,
  userPrompt: string,
  apiKey: string
): Promise<string> {
  const modelNames = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.5-flash'];
  let lastError = '';

  for (const model of modelNames) {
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
      lastError = `${model}: empty response`;
      continue;
    }

    const body = await res.text();
    lastError = `${model}: ${res.status} ${body.slice(0, 200)}`;

    if (res.status === 401 || res.status === 403) {
      throw new Error(`Gemini rejected the API key (${res.status}). Generate a new key at https://aistudio.google.com/apikey.`);
    }
  }

  throw new Error(`All Gemini models failed — ${lastError}`);
}

// Keyword-matching fallback context, read from /data at request time
function loadHeroData(): Record<string, string> {
  const data: Record<string, string> = {};
  try {
    const dataDir = join(process.cwd(), 'data');
    const files = readdirSync(dataDir);
    for (const file of files) {
      const ext = extname(file).toLowerCase();
      if (!['.md', '.txt', '.json'].includes(ext)) continue;
      const content = readFileSync(join(dataDir, file), 'utf-8');
      const heroName = basename(file, ext).replace(/_/g, ' ');
      data[heroName.toLowerCase()] = content;
    }
  } catch (e) {
    console.error('Failed to load hero data:', e);
  }
  return data;
}

function findKeywordContext(userQuery: string, heroData: Record<string, string>): {
  context: string;
  sources: Array<{ hero: string; topic: string }>;
} {
  const query = userQuery.toLowerCase();
  const results: string[] = [];
  const sources: Array<{ hero: string; topic: string }> = [];

  for (const hero in heroData) {
    if (query.includes(hero)) {
      results.push(`--- ${hero.toUpperCase()} GUIDE ---\n${heroData[hero]}`);
      sources.push({ hero, topic: 'guide' });
    }
  }
  return { context: results.join('\n\n'), sources };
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

    // ── Match ID detection: route to match analysis instead of RAG chat ──
    const matchIdMatch = lastMessage.match(/\b(\d{8,12})\b/);
    const asksAboutMatch = /match|analyze|analys|review|postmortem|game\b/i.test(lastMessage);

    // Detect if user specified which hero they played:
    // "as Drifter", "I was Drifter", "I played Drifter", or "match ID HeroName"
    let focusHeroName: string | undefined;
    const heroSpecifiedMatch1 = lastMessage.match(/\b(?:as|i\s+was|i\s+played)\s+([a-zA-Z\s&]+)/i);
    const heroSpecifiedMatch2 = lastMessage.match(/\b(\d{8,12})\s+([a-zA-Z\s&]+)$/i);

    if (heroSpecifiedMatch1) {
      // Format: "as Drifter", "I was Drifter", "I played Drifter"
      focusHeroName = heroSpecifiedMatch1[1].trim().replace(/[.!?]+$/, '');
    } else if (heroSpecifiedMatch2) {
      // Format: "matchID HeroName" at end
      focusHeroName = heroSpecifiedMatch2[2].trim().replace(/[.!?]+$/, '');
    }

    if (focusHeroName) {
      // Normalize: capitalize each word
      focusHeroName = focusHeroName.split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
    }

    if (matchIdMatch && asksAboutMatch) {
      try {
        const match = await fetchMatch(matchIdMatch[1]);
        // Build conversation history for Gemini (last 10 messages)
        const conversationHistory = messages.slice(-10).map((m: { role: string; content: string }) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }]
        }));
        // Pass focusHeroName to analyzeMatch so it can find the right player
        const analysis = await analyzeMatch(match, undefined, geminiKey, focusHeroName, conversationHistory);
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

    // 1. RAG context: Upstash vector search first, keyword matching as fallback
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
      const heroData = loadHeroData();
      const kw = findKeywordContext(lastMessage, heroData);
      if (kw.context) {
        context = kw.context;
        sources = kw.sources;
      }
    }

    // 2. Generate the answer with full conversation history
    const systemPrompt = `You are Coachlock, an AI assistant for Deadlock (Valve's 6v6 MOBA).
Answer questions about hero builds, counters, abilities, and strategy using the provided context.
If the context doesn't contain the answer, say so and give general advice.
Be concise and practical.
Remember previous messages in this conversation for context.`;

    // Build conversation history for Gemini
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
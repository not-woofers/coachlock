import { NextRequest, NextResponse } from 'next/server';
import { readFileSync, readdirSync } from 'fs';
import { join, extname, basename } from 'path';

export const dynamic = 'force-dynamic';

// Load hero data from /data directory
function loadHeroData(): Record<string, string> {
  const data: Record<string, string> = {};
  const dataDir = join(process.cwd(), 'data');

  try {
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

// Find relevant content using simple keyword matching
function findRelevantContext(userQuery: string, heroData: Record<string, string>): string {
  const query = userQuery.toLowerCase();
  const results: string[] = [];

  for (const hero in heroData) {
    if (query.includes(hero)) {
      results.push(`--- ${hero.toUpperCase()} GUIDE ---\n${heroData[hero]}`);
    }
  }

  return results.join('\n\n');
}

export async function POST(req: NextRequest) {
  try {
    const openaiKey = process.env.OPENAI_API_KEY;
    const geminiKey = process.env.GEMINI_API_KEY;

    if (!openaiKey && !geminiKey) {
      return NextResponse.json({
        content: 'No API keys configured. Add OPENAI_API_KEY or GEMINI_API_KEY to Vercel → Settings → Environment Variables.',
        error: 'NO_API_KEY',
      }, { status: 500 });
    }

    const { messages } = await req.json();
    const lastMessage = messages[messages.length - 1]?.content || '';

    // 1. Get context from hero data files (keyword matching)
    const heroData = loadHeroData();
    let context = findRelevantContext(lastMessage, heroData);
    let sources: Array<{ hero?: string; topic?: string }> = [];

    if (context) {
      const query = lastMessage.toLowerCase();
      for (const hero in heroData) {
        if (query.includes(hero)) {
          sources.push({ hero, topic: 'hero_guide' });
        }
      }
    }

    // 2. Generate response with AI
    const systemPrompt = `You are Coachlock, an AI assistant for Deadlock (Valve's 6v6 MOBA).
You have access to these hero guides: ${Object.keys(heroData).join(', ')}.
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

      // Fallback to Gemini
      const response = await generateWithGemini(systemPrompt, userPrompt, geminiKey!);
      return NextResponse.json({ content: response, sources });
    } catch (genError) {
      const err = genError as Error;
      console.error('Generation error:', err);
      return NextResponse.json({
        content: `AI error: ${err.message}. Check API keys.`,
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

async function generateWithGemini(
  systemPrompt: string,
  userPrompt: string,
  apiKey: string
): Promise<string> {
  // Try gemini-pro with v1beta first
  let url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-pro:generateContent?key=${apiKey}`;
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

  // Fallback: try gemini-1.5-flash
  url = `https://generativelanguage.googleapis.com/v1/models/gemini-1.5-flash:generateContent?key=${apiKey}`;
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
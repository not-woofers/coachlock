import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

// Using v1 API for compatibility - Gemini 1.5 models require v1
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1';

const MATCH_ANALYSIS_PROMPT = `You are Coachlock, an expert Deadlock coach specializing in match analysis.
Analyze the provided match context and answer the user's question.

Context from match data:
{context}

Question: {question}

Structure your analysis with:
1. **Key Turning Points** - Critical moments with timestamps that decided the game
2. **Draft & Hero Matchup Impact** - How the draft shaped the game, counter-picks, synergies
3. **Itemization Decisions** - Key item timings, power spikes, and whether builds were optimal
4. **Macro Play** - Objective control, tempo, vision, map movements
5. **Actionable Takeaways** - 2-3 specific lessons for the losing team (or both teams)

Be concise, use Deadlock terminology correctly, and reference specific events from the context.`;

export async function POST(req: NextRequest) {
  try {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      return NextResponse.json({
        content: 'GEMINI_API_KEY is not set in environment variables.',
        error: 'MISSING_GEMINI_KEY',
      }, { status: 500 });
    }

    const { matchId, question, messages } = await req.json();

    // Determine the actual question
    const userQuestion = question || messages?.[messages.length - 1]?.content || 'Analyze this match';

    // Try to get context from Upstash Vector (match chunks)
    let context = '';
    let sources: Array<{ match_id?: string; phase?: string; timestamp?: string; heroes_involved?: string[] }> = [];

    const upstashUrl = process.env.UPSTASH_VECTOR_REST_URL;
    const upstashToken = process.env.UPSTASH_VECTOR_REST_TOKEN;

    if (upstashUrl && upstashToken) {
      try {
        const { Index } = await import('@upstash/vector');
        const index = new Index({ url: upstashUrl, token: upstashToken });

        // Embed query for retrieval
        const embedRes = await fetch(
          `${GEMINI_BASE}/models/text-embedding-001:embedContent?key=${geminiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              content: { parts: [{ text: userQuestion }] },
              outputDimensionality: 1536,
            }),
          }
        );

        if (embedRes.ok) {
          const embedData = await embedRes.json();
          const vector = embedData.embedding?.values;
          if (vector) {
            // Search for match-specific chunks, filter by matchId if provided
            const searchResults = await index.query({
              vector,
              topK: 10,
              includeMetadata: true,
              filter: matchId ? `match_id = '${matchId}'` : undefined,
            });

            context = searchResults
              .map(r => `[${r.metadata?.timestamp || '?'}] ${r.metadata?.text as string}`)
              .filter(Boolean)
              .join('\n\n---\n\n');

            sources = searchResults.map(r => ({
              match_id: r.metadata?.match_id as string | undefined,
              phase: r.metadata?.phase as string | undefined,
              timestamp: r.metadata?.timestamp as string | undefined,
              heroes_involved: r.metadata?.heroes_involved as string[] | undefined,
            }));
          }
        }
      } catch (ragError) {
        console.error('RAG error (continuing without match context):', ragError);
      }
    }

    // If no RAG context, provide a helpful message
    if (!context) {
      context = 'No match data found in vector index. Please ensure matches have been ingested (run npm run ingest:matches) and the match ID is correct.';
    }

    // Generate response using direct fetch with v1 API
    const systemPrompt = MATCH_ANALYSIS_PROMPT.replace('{context}', context).replace('{question}', userQuestion);

    const modelNames = ['gemini-1.5-flash', 'gemini-pro'];
    let response = '';
    let errors: string[] = [];

    for (const modelName of modelNames) {
      try {
        const res = await fetch(`${GEMINI_BASE}/models/${modelName}:generateContent?key=${geminiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
          }),
        });

        if (res.ok) {
          const data = await res.json();
          const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
          if (text) {
            response = text;
            console.log(`Gemini match analysis using model: ${modelName}`);
            break;
          }
        }

        const body = await res.text();
        errors.push(`${modelName}: ${res.status} ${body.slice(0, 200)}`);
      } catch (modelError) {
        errors.push(`${modelName}: ${(modelError as Error).message}`);
      }
    }

    if (!response) {
      console.error('All Gemini models failed:', errors);
      return NextResponse.json({
        content: `Gemini API error. Tried models: ${errors.join(', ')}`,
        error: 'GEMINI_API_FAILED',
      }, { status: 500 });
    }

    return NextResponse.json({
      content: response,
      sources,
      matchId,
    });
  } catch (error) {
    console.error('Match analysis error:', error);
    return NextResponse.json({
      content: `Server error: ${error instanceof Error ? error.message : String(error)}`,
      error: 'INTERNAL_ERROR',
    }, { status: 500 });
  }
}
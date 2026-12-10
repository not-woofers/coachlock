import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenerativeAI } from '@google/generative-ai';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    // 1. Validate environment variables with specific error messages
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      return NextResponse.json({
        content: 'GEMINI_API_KEY is not set in Vercel environment variables. Add it in Vercel Settings → Environment Variables, then redeploy.',
        error: 'MISSING_GEMINI_KEY',
      }, { status: 500 });
    }

    const { messages } = await req.json();
    const lastMessage = messages[messages.length - 1]?.content || '';

    // 2. Try to get context from Upstash Vector (optional - fail gracefully)
    let context = '';
    let sources: Array<{ hero?: string; topic?: string }> = [];

    const upstashUrl = process.env.UPSTASH_VECTOR_REST_URL;
    const upstashToken = process.env.UPSTASH_VECTOR_REST_TOKEN;

    if (upstashUrl && upstashToken) {
      try {
        const { Index } = await import('@upstash/vector');
        const index = new Index({ url: upstashUrl, token: upstashToken });

        const genAI = new GoogleGenerativeAI(geminiKey);
        const embedModel = genAI.getGenerativeModel({ model: 'text-embedding-001' });
        const embedResult = await embedModel.embedContent(lastMessage);
        const vector = embedResult.embedding.values;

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
        // RAG is optional — continue without context
        console.error('RAG error (continuing without context):', ragError);
      }
    }

    // 3. Generate response with Gemini
    const genAI = new GoogleGenerativeAI(geminiKey);

    const systemPrompt = `You are Coachlock, an AI assistant for Deadlock (Valve's 6v6 MOBA).
Answer questions about hero builds, counters, abilities, and strategy using the provided context.
If the context doesn't contain the answer, say so and give general advice.
Be concise and practical.`;

    const userPrompt = context
      ? `Context from curated guides:\n${context}\n\nQuestion: ${lastMessage}`
      : lastMessage;

    // Try current model names in order (Gemini models change over time)
    // Using established models that have proven stable v1 API endpoints
    const modelNames = ['gemini-1.5-pro', 'gemini-1.5-flash', 'gemini-1.0-pro'];
    let response = '';
    let errors: string[] = [];

    for (const modelName of modelNames) {
      try {
        const model = genAI.getGenerativeModel({ model: modelName });
        const result = await model.generateContent([
          { text: systemPrompt },
          { text: userPrompt },
        ]);
        response = result.response.text();
        console.log(`Gemini response using model: ${modelName}`);
        break;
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
    });
  } catch (error) {
    console.error('Chat error:', error);
    return NextResponse.json({
      content: `Server error: ${error instanceof Error ? error.message : String(error)}`,
      error: 'INTERNAL_ERROR',
    }, { status: 500 });
  }
}
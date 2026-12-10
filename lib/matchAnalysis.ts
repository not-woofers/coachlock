// lib/matchAnalysis.ts
// Match analysis via deadlock-api.com metadata endpoint + Gemini

const DEADLOCK_API = 'https://api.deadlock-api.com/v1';
// Using v1 API for compatibility - Gemini models available via v1
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1';

// Hero ID -> name map (verified from deadlock-wiki hero-data.json and match 147551112)
export const HERO_NAMES: Record<number, string> = {
  1: 'Abrams', 2: 'Ambra', 3: 'Vindicta', 4: 'Lady Geist', 5: 'Calico',
  6: 'Abrams', 7: 'Dynamo', 8: 'Vyper', 9: 'Grey Talon', 10: 'Haze',
  11: 'Holliday', 12: 'Infernus', 13: 'Haze', 14: 'Kelvin', 15: 'Lady Geist',
  16: 'Lash', 17: 'McGinnis', 18: 'Mina', 19: 'Mirage', 20: 'Mo & Krill',
  21: 'Paradox', 22: 'Pocket', 23: 'Rat King', 24: 'Seven', 25: 'Shiv',
  26: 'Silver', 27: 'Sinclair', 28: 'Solomon', 29: 'The Doorman', 30: 'Victor',
  31: 'Viscous', 32: 'Warden', 33: 'Wraith', 34: 'Yamato', 35: 'Apollo',
  36: 'Celeste', 37: 'Graves', 38: 'Drifter', 39: 'Rem', 40: 'Paige',
  41: 'Deadman Danny', 42: 'Venator', 43: 'Nurse Harrow',
  60: 'Sinclair', 64: 'Drifter', 67: 'Paige', 76: 'Graves',
  80: 'Silver', 81: 'Celeste', 84: 'Rat King', 86: 'Violet',
};

export function isMatchId(input: string): boolean {
  return /^\d{8,12}$/.test(input.trim());
}

export interface PlayerSummary {
  account_id: number;
  hero: string;
  hero_id: number;
  kills: number;
  deaths: number;
  assists: number;
  net_worth: number;
  last_hits: number;
  denies: number;
  level: number;
  team: number;
  won: boolean;
  items_timeline: Array<{ time_s: number; item_id: number }>;
}

export interface MatchSummary {
  match_id: string;
  duration_s: number;
  winning_team: number;
  team_scores?: { [k: string]: number };
  players: PlayerSummary[];
}

export async function fetchMatch(matchId: string): Promise<MatchSummary> {
  const res = await fetch(`${DEADLOCK_API}/matches/${matchId}/metadata`);
  if (!res.ok) {
    throw new Error(`Match not found on deadlock-api.com (HTTP ${res.status}). Double-check the match ID.`);
  }
  const data = await res.json();
  const mi = data.match_info || {};
  const players = (mi.players || []) as Array<Record<string, unknown>>;

  const summaries: PlayerSummary[] = players.map((p: Record<string, unknown>) => {
    const items = (p.items as Array<Record<string, unknown>> || [])
      .filter((it) => !it.sold_time_s)
      .map((it) => ({
        time_s: it.game_time_s as number,
        item_id: it.item_id as number,
      }));
    return {
      account_id: p.account_id as number,
      hero: HERO_NAMES[p.hero_id as number] || `Hero ${p.hero_id}`,
      hero_id: p.hero_id as number,
      kills: (p.kills as number) || 0,
      deaths: (p.deaths as number) || 0,
      assists: (p.assists as number) || 0,
      net_worth: (p.net_worth as number) || 0,
      last_hits: (p.last_hits as number) || 0,
      denies: (p.denies as number) || 0,
      level: (p.level as number) || 0,
      team: (p.team as number) || 0,
      won: p.team === mi.winning_team,
      items_timeline: items,
    };
  });

  return {
    match_id: String(mi.match_id || matchId),
    duration_s: mi.duration_s || 0,
    winning_team: mi.winning_team ?? 0,
    players: summaries,
  };
}

// RAG context for the analyzed hero from Upstash
export async function fetchHeroContext(hero: string, geminiKey: string): Promise<string> {
  const upstashUrl = process.env.UPSTASH_VECTOR_REST_URL;
  const upstashToken = process.env.UPSTASH_VECTOR_REST_TOKEN;
  if (!upstashUrl || !upstashToken) return '';

  try {
    // Try available embedding models
    const embeddingModels = ['text-embedding-001', 'text-embedding-004'];
    let vector: number[] | undefined;

    for (const model of embeddingModels) {
      const embedRes = await fetch(
        `${GEMINI_BASE}/models/${model}:embedContent?key=${geminiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            content: { parts: [{ text: `${hero} guide abilities build playstyle` }] },
            outputDimensionality: 1536,
          }),
        }
      );
      if (embedRes.ok) {
        const embedData = await embedRes.json();
        vector = embedData.embedding?.values;
        if (vector) break;
      }
    }

    if (!vector) return '';

    const { Index } = await import('@upstash/vector');
    const index = new Index({ url: upstashUrl, token: upstashToken });
    const results = await index.query({ vector, topK: 6, includeMetadata: true });

    return results
      .filter((r) => r.metadata?.text)
      .map((r) => (r.metadata?.text as string).slice(0, 600))
      .join('\n\n');
  } catch {
    return '';
  }
}

export async function analyzeMatch(
  match: MatchSummary,
  focusAccountId?: number,
  geminiKey?: string,
  focusHeroName?: string,
  conversationHistory?: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>
): Promise<string> {
  const geminiKeyFinal = geminiKey || process.env.GEMINI_API_KEY;
  if (!geminiKeyFinal) throw new Error('GEMINI_API_KEY not set');

  const durationMin = Math.round(match.duration_s / 60);
  const team0 = match.players.filter((p) => p.team === 0);
  const team1 = match.players.filter((p) => p.team === 1);

  // Deadlock team names
  const TEAM_NAMES = { 0: 'Archmother', 1: 'Hidden King' };

  const fmt = (ps: PlayerSummary[]) =>
    ps
      .map(
        (p) =>
          `${p.hero}: ${p.kills}/${p.deaths}/${p.assists} KDA, NW ${p.net_worth.toLocaleString()}, LH ${p.last_hits}, lvl ${p.level}${p.won ? ' [WON]' : ''}`
      )
      .join('\n');

  // Identify "focus" player: prefer hero name match, then account_id, then highest net worth
  let focus: PlayerSummary;
  if (focusHeroName) {
    const heroMatch = match.players.find(
      (p) => p.hero.toLowerCase() === focusHeroName.toLowerCase()
    );
    if (!heroMatch) {
      throw new Error(`Hero "${focusHeroName}" not found in match. Available heroes: ${match.players.map(p => p.hero).join(', ')}`);
    }
    focus = heroMatch;
  } else if (focusAccountId) {
    focus = match.players.find((p) => p.account_id === focusAccountId) || [...match.players].sort((a, b) => b.net_worth - a.net_worth)[0];
  } else {
    focus = [...match.players].sort((a, b) => b.net_worth - a.net_worth)[0];
  }

  let heroContext = '';
  heroContext = await fetchHeroContext(focus.hero, geminiKeyFinal);

  const systemPrompt = `You are Coachlock, a Deadlock match analyst.
You are given real match data. Analyze the focused player's performance.
Rules:
- Reference ACTUAL numbers from the match (KDA, net worth, last hits, duration)
- Compare the focused player against other players in the same match
- Use the hero guide context when giving hero-specific advice
- Be specific: "Your net worth of 58k was 2nd on team" not "you farmed well"
- Format with short paragraphs and bullet lists. No markdown asterisks.
- Use Deadlock team names: Archmother (Team 0) and Hidden King (Team 1).`;

  const userPrompt = `Match ${match.match_id} — ${durationMin} min, ${TEAM_NAMES[match.winning_team as 0 | 1] || `Team ${match.winning_team}`} won.`;

  let content = `${TEAM_NAMES[0]}:\n${fmt(team0)}\n\n${TEAM_NAMES[1]}:\n${fmt(team1)}\n\n`;

  content += `FOCUS PLAYER: ${focus.hero} (account ${focus.account_id}) — ${focus.kills}/${focus.deaths}/${focus.assists} KDA, ${focus.net_worth.toLocaleString()} net worth, ${focus.last_hits} last hits, ${focus.denies} denies, level ${focus.level}, ${focus.won ? 'WON' : 'LOST'}.\n\n`;

  if (heroContext) {
    content += `Hero guide context for ${focus.hero}:\n${heroContext}\n\n`;
  }

  content += `Analyze the focus player's performance: what went well, what went wrong, and 3 concrete things to improve next match.`;

  // Generate using direct fetch with v1 API
  // Using 3.x series models as requested
  const modelNames = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash'];
  let lastError = '';

  for (const model of modelNames) {
    try {
      const res = await fetch(
        `${GEMINI_BASE}/models/${model}:generateContent?key=${geminiKeyFinal}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [
              ...(conversationHistory || []),
              { role: 'user', parts: [{ text: userPrompt }] }
            ],
          }),
        }
      );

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
import { Index } from '@upstash/vector';
import { readFileSync, readdirSync, existsSync } from 'fs';
import { join, extname, basename } from 'path';

const UPSTASH_URL = process.env.UPSTASH_VECTOR_REST_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_VECTOR_REST_TOKEN;

if (!UPSTASH_URL || !UPSTASH_TOKEN) {
  console.warn('UPSTASH_VECTOR_REST_URL/TOKEN not set — skipping match ingestion.');
  console.warn('Add them as GitHub secrets (or run locally with them exported) to populate the vector index.');
  process.exit(0);
}

const index = new Index({
  url: UPSTASH_URL,
  token: UPSTASH_TOKEN,
});

interface MatchChunk {
  id: string;
  vector: number[];
  metadata: {
    match_id: string;
    phase: string;           // "laning", "mid_game", "late_game", "teamfight", "objective"
    timestamp: string;       // "4:30", "12:15", etc.
    heroes_involved: string[];
    team: 'radiant' | 'dire';
    event_type: string;      // "teamfight", "gank", "tower", "roshan", "item_purchase", "level_up"
    outcome: 'win' | 'loss' | 'neutral';
    text: string;
    source: string;
  };
}

// Simple hash-based embedding for testing (same as ingest.ts)
function hashEmbed(text: string, dimensions: number = 1536): number[] {
  const result: number[] = new Array(dimensions).fill(0);
  let hashVal = 0;
  for (let i = 0; i < text.length; i++) {
    hashVal = ((hashVal << 5) - hashVal + text.charCodeAt(i)) & 0xffffffff;
  }
  for (let i = 0; i < dimensions; i++) {
    const seed = (hashVal + i * 1103515245 + 12345) & 0xffffffff;
    result[i] = ((seed % 32768) / 32768) * 2 - 1;
  }
  return result;
}

async function embedText(text: string): Promise<number[]> {
  const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
  if (OPENAI_API_KEY) {
    try {
      const response = await fetch('https://api.openai.com/v1/embeddings', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${OPENAI_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'text-embedding-3-small',
          input: text,
        }),
      });
      if (response.ok) {
        const data = await response.json();
        return data.data[0].embedding;
      }
      console.log(`OpenAI embed failed (status ${response.status}), using fallback`);
    } catch (e) {
      console.log('OpenAI embed failed, using fallback');
    }
  }
  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  if (GEMINI_API_KEY) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent?key=${GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: { parts: [{ text }] } }),
        }
      );
      if (response.ok) {
        const data = await response.json();
        if (data.embedding?.values) return data.embedding.values;
      }
      console.log(`Gemini embed failed (status ${response.status}), using fallback`);
    } catch (e) {
      console.log('Gemini embed failed, using fallback');
    }
  }
  console.log('Using hash-based fallback embedding...');
  return hashEmbed(text);
}

function secondsToTimestamp(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function getPhase(timestampSeconds: number): string {
  if (timestampSeconds < 600) return 'laning';        // < 10 min
  if (timestampSeconds < 1500) return 'mid_game';     // 10-25 min
  return 'late_game';                                  // 25+ min
}

function parseMatchFile(filePath: string): MatchChunk[] {
  const content = readFileSync(filePath, 'utf-8');
  const match = JSON.parse(content);
  const chunks: MatchChunk[] = [];
  const matchId = basename(filePath, extname(filePath));

  // Parse match metadata
  const radiantTeam = match.radiant_team || match.team_radiant || 'Radiant';
  const direTeam = match.dire_team || match.team_dire || 'Dire';
  const winner = match.winner || match.radiant_win ? 'radiant' : 'dire';
  const duration = match.duration || match.match_duration || 0;

  // Hero picks
  const radiantHeroes = (match.radiant_heroes || match.radiant_picks || []).map((h: any) => h.hero_name || h.name || h);
  const direHeroes = (match.dire_heroes || match.dire_picks || []).map((h: any) => h.hero_name || h.name || h);
  const allHeroes = [...radiantHeroes, ...direHeroes];

  // 1. Draft summary chunk
  const draftText = `Match ${matchId}: ${radiantTeam} (${radiantHeroes.join(', ')}) vs ${direTeam} (${direHeroes.join(', ')}). ${winner === 'radiant' ? radiantTeam : direTeam} won in ${secondsToTimestamp(duration)}.`;
  chunks.push({
    id: `${matchId}-draft`,
    vector: [], // will be filled later
    metadata: {
      match_id: matchId,
      phase: 'draft',
      timestamp: '0:00',
      heroes_involved: allHeroes,
      team: 'radiant',
      event_type: 'draft',
      outcome: winner === 'radiant' ? 'win' : 'loss',
      text: draftText,
      source: filePath,
    }
  });

  // 2. Process events/timeline
  const events = match.events || match.timeline || match.match_events || [];
  for (const event of events) {
    const time = event.time || event.timestamp || event.game_time || 0;
    const timestamp = secondsToTimestamp(time);
    const phase = getPhase(time);

    let eventText = '';
    let eventType = 'unknown';
    let heroesInvolved: string[] = [];
    let team: 'radiant' | 'dire' = 'radiant';
    let outcome: 'win' | 'loss' | 'neutral' = 'neutral';

    const eventTypeRaw = event.type || event.event_type || '';

    switch (eventTypeRaw) {
      case 'teamfight':
      case 'fight':
        eventType = 'teamfight';
        heroesInvolved = (event.heroes || event.players || []).map((h: any) => h.hero_name || h.name || h);
        team = event.winner_team === 'dire' ? 'dire' : 'radiant';
        outcome = event.winner === 'radiant' ? 'win' : event.winner === 'dire' ? 'loss' : 'neutral';
        eventText = `${timestamp}: Teamfight at ${event.location || 'unknown location'}. ` +
          `${heroesInvolved.join(', ')} engaged. ` +
          `${event.kills || 0} kills, ${event.deaths || 0} deaths. ` +
          (event.description || '');
        break;

      case 'kill':
      case 'hero_kill':
        eventType = 'gank';
        heroesInvolved = [event.attacker_hero || event.killer, event.victim_hero || event.victim].filter(Boolean);
        team = event.attacker_team === 'dire' ? 'dire' : 'radiant';
        eventText = `${timestamp}: ${event.attacker_hero || 'Unknown'} killed ${event.victim_hero || 'Unknown'} ` +
          `with ${event.ability || 'unknown ability'}. ` +
          (event.description || '');
        break;

      case 'tower_kill':
      case 'building_kill':
        eventType = 'objective';
        heroesInvolved = event.heroes ? event.heroes.map((h: any) => h.hero_name || h.name || h) : [];
        team = event.team === 'dire' ? 'dire' : 'radiant';
        eventText = `${timestamp}: ${team} destroyed ${event.building || 'tower'} at ${event.location || 'unknown'}. ` +
          (event.description || '');
        break;

      case 'roshan_kill':
      case 'boss_kill':
        eventType = 'objective';
        heroesInvolved = event.heroes ? event.heroes.map((h: any) => h.hero_name || h.name || h) : [];
        team = event.team === 'dire' ? 'dire' : 'radiant';
        outcome = 'win';
        eventText = `${timestamp}: ${team} killed Roshan/Boss. ` +
          `Aegis carrier: ${event.aegis_carrier || 'unknown'}. ` +
          (event.description || '');
        break;

      case 'item_purchase':
        eventType = 'item_purchase';
        heroesInvolved = [event.hero_name || event.hero].filter(Boolean);
        team = event.team === 'dire' ? 'dire' : 'radiant';
        eventText = `${timestamp}: ${event.hero_name || 'Hero'} bought ${event.item_name || event.item} for ${event.cost || '?'} gold.`;
        break;

      case 'level_up':
        eventType = 'level_up';
        heroesInvolved = [event.hero_name || event.hero].filter(Boolean);
        team = event.team === 'dire' ? 'dire' : 'radiant';
        eventText = `${timestamp}: ${event.hero_name || 'Hero'} reached level ${event.level || '?'}.`;
        break;

      default:
        // Generic event
        eventType = eventTypeRaw || 'event';
        heroesInvolved = event.heroes ? event.heroes.map((h: any) => h.hero_name || h.name || h) : [];
        team = event.team === 'dire' ? 'dire' : 'radiant';
        eventText = `${timestamp}: ${event.description || JSON.stringify(event)}`;
    }

    if (eventText) {
      chunks.push({
        id: `${matchId}-${eventType}-${time}`,
        vector: [],
        metadata: {
          match_id: matchId,
          phase,
          timestamp,
          heroes_involved: heroesInvolved,
          team,
          event_type: eventType,
          outcome,
          text: eventText,
          source: filePath,
        }
      });
    }
  }

  // 3. Item builds at key timestamps
  const players = match.players || match.player_data || [];
  for (const player of players) {
    const heroName = player.hero_name || player.hero || 'Unknown';
    const items = player.items || player.item_build || [];
    const itemTimings = player.item_timings || [];

    if (items.length > 0) {
      const itemText = `${secondsToTimestamp(duration)}: ${heroName} (${player.team || 'radiant'}) final build: ${items.join(', ')}. ` +
        `Item timings: ${itemTimings.map((it: any) => `${it.item} at ${secondsToTimestamp(it.time)}`).join(', ')}`;

      chunks.push({
        id: `${matchId}-build-${heroName}`,
        vector: [],
        metadata: {
          match_id: matchId,
          phase: 'build',
          timestamp: secondsToTimestamp(duration),
          heroes_involved: [heroName],
          team: player.team === 'dire' ? 'dire' : 'radiant',
          event_type: 'item_build',
          outcome: player.team === winner ? 'win' : 'loss',
          text: itemText,
          source: filePath,
        }
      });
    }
  }

  return chunks;
}

async function ingestMatches() {
  const matchesDir = join(process.cwd(), 'matches');

  if (!existsSync(matchesDir)) {
    console.log('No /matches directory found. Create it and add match JSON files.');
    console.log('Expected format: See scripts/sample-match.json for structure.');
    return;
  }

  try {
    const files = readdirSync(matchesDir).filter(f => extname(f).toLowerCase() === '.json');
    console.log(`Found ${files.length} match files in /matches`);

    if (files.length === 0) {
      console.log('No JSON match files to ingest.');
      return;
    }

    const allChunks: MatchChunk[] = [];

    for (const file of files) {
      const filePath = join(matchesDir, file);
      console.log(`Processing ${file}...`);
      const chunks = parseMatchFile(filePath);
      console.log(`  Generated ${chunks.length} chunks`);
      allChunks.push(...chunks);
    }

    if (allChunks.length === 0) {
      console.log('No chunks generated from match files.');
      return;
    }

    // Generate embeddings
    console.log('Generating embeddings...');
    for (let i = 0; i < allChunks.length; i++) {
      allChunks[i].vector = await embedText(allChunks[i].metadata.text);
      if ((i + 1) % 10 === 0) console.log(`  Embedded ${i + 1}/${allChunks.length} chunks`);
    }

    // Upsert in batches
    const batchSize = 100;
    for (let i = 0; i < allChunks.length; i += batchSize) {
      const batch = allChunks.slice(i, i + batchSize);
      await index.upsert(batch);
      console.log(`Upserted batch ${i / batchSize + 1}/${Math.ceil(allChunks.length / batchSize)}`);
    }

    console.log(`[OK] Ingested ${allChunks.length} match chunks from ${files.length} matches`);
  } catch (error) {
    console.error('Match ingestion failed:', error);
    process.exit(1);
  }
}

ingestMatches();
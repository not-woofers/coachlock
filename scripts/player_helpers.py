"""
Helper functions for player data pipeline
"""
import re
import json
import hashlib
import asyncio
import aiohttp
import os
from typing import Dict, List, Any, Optional
from datetime import datetime

GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"

# ── RAG Context Fetching ────────────────────────────────────────

async def embed_query(text: str, api_key: str) -> list:
    """Embed a query using gemini-embedding-001."""
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent?key={api_key}"
    async with aiohttp.ClientSession() as session:
        for attempt in range(6):
            async with aiohttp.ClientSession() as session:
                async with session.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent?key={api_key}",
                    json={"content": {"parts": [{"text": text}]}, "outputDimensionality": 1536}
                ) as resp:
                    if resp.status == 200:
                        data = await resp.json()
                        vals = data.get("embedding", {}).get("values")
                        if vals and len(vals) == 1536:
                            return vals
                if attempt < 5:
                    await asyncio.sleep(2 ** attempt)
    raise RuntimeError("Embedding failed after retries")


async def fetch_rag_context(
    hero: str,
    items: list,
    upstash_url: str,
    token: str,
    gemini_key: str,
    top_k: int = 5
) -> str:
    """Fetch relevant context from Upstash Vector for hero + items."""
    query_parts = []
    if hero:
        query_parts.append(f"hero {hero}")
    if items:
        query_parts.append(f"items {' '.join(items)}")

    if not query_parts:
        return ""

    query = " ".join(query_parts)
    vector = await embed_query(query, os.getenv("GEMINI_API_KEY", ""))

    # Query Upstash
    url = f"{os.getenv('UPSTASH_VECTOR_REST_URL')}/query"
    headers = {"Authorization": f"Bearer {os.getenv('UPSTASH_VECTOR_REST_TOKEN')}", "Content-Type": "application/json"}

    async with aiohttp.ClientSession() as session:
        async with session.post(url,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json={"vector": vector, "topK": 5, "includeMetadata": True}
        ) as resp:
            if resp.status != 200:
                return ""
            data = await resp.json()

    results = data.get("result", [])
    if not results:
        return ""

    contexts = []
    for r in results:
        meta = r.get("metadata", {})
        text = meta.get("text", "")
        if text:
            hero_name = meta.get("hero", "Unknown")
            topic = meta.get("topic", "")
            contexts.append(f"[{hero_name} / {topic}] {text[:800]}")

    return "\n\n".join(contexts)


# ── Player Stats Extraction ─────────────────────────────────────

def extract_player_stats(match_data: dict) -> dict:
    """Extract the current user's player stats from match data.
    Match data format varies by source (deadlock.gg, tracker.gg, etc.)"""

    # Try multiple known formats
    players = None

    # deadlock.gg format
    if "players" in match_data:
        players = match_data["players"]
    elif "data" in match_data and "players" in match_data["data"]:
        players = match_data["data"]["players"]
    elif "match" in match_data and "players" in match_data["match"]:
        players = match_data["match"]["players"]

    if not players:
        return {}

    # For now, assume the first player is the user (in production, match by steam_id)
    # In production, match by steam_id64 or account_id
    player = players[0] if isinstance(players, list) else next(iter(players.values()))

    return {
        "hero": player.get("hero_name") or player.get("hero") or player.get("hero_name"),
        "kills": player.get("kills", 0),
        "deaths": player.get("deaths", 0),
        "assists": player.get("assists", 0),
        "net_worth": player.get("net_worth", player.get("networth", 0)),
        "damage": {
            "hero": player.get("hero_damage", player.get("damage", 0)),
            "tower": player.get("tower_damage", 0),
            "objective": player.get("objective_damage", 0)
        },
        "items": extract_items(player),
        "level": player.get("level", 0),
        "net_worth": player.get("net_worth", player.get("networth", 0))
    }


def extract_items(player: dict) -> list:
    """Extract item list from player data."""
    items = []
    # Common item keys
    for key in ["items", "item_0", "item_1", "item_2", "item_3", "item_4", "item_5"]:
        if key in player and player[key]:
            val = player[key]
            if isinstance(val, str):
                items.append(val)
            elif isinstance(val, list):
                items.extend([str(v) for v in val if v])
    # Deduplicate
    return list(dict.fromkeys(items))


# ── Analysis Generation with Gemini ──────────────────────────────

async def generate_with_gemini(system_prompt: str, user_prompt: str, api_key: str) -> str:
    """Generate text using gemini-3.5-flash-lite (best for new accounts)."""
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key={api_key}"

    for attempt in range(3):
        async with aiohttp.ClientSession() as session:
            async with session.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key={api_key}",
                json={
                    "systemInstruction": {"parts": [{"text": system_prompt}]},
                    "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                    "generationConfig": {"temperature": 0.3, "maxOutputTokens": 2000}
                }
            ) as resp:
                if resp.status == 200:
                    data = await resp.json()
                    text = data.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "")
                    if text:
                        return text
                if attempt < 2:
                    await asyncio.sleep(2 ** attempt)

    raise RuntimeError("Gemini generation failed after retries")


async def analyze_match(
    match_data: dict,
    user_id: str,
    upstash_url: str,
    upstash_token: str,
    gemini_key: str
) -> dict:
    """Generate comprehensive match analysis."""

    # Extract player stats
    player = extract_player_stats(match_data)
    hero = player.get("hero", "Unknown")
    items = player.get("items", [])

    # Fetch RAG context
    rag_context = await fetch_rag_context(hero, items,
        os.getenv("UPSTASH_VECTOR_REST_URL", ""),
        os.getenv("UPSTASH_VECTOR_REST_TOKEN", ""),
        gemini_key)

    # Build prompt
    system = """You are Coachlock, a Deadlock expert analyst.
Analyze the player's match and provide a structured response in this EXACT JSON format:
{
  "summary": "One-sentence performance summary",
  "strengths": ["specific strength 1 with data", "strength 2", "strength 3"],
  "weaknesses": ["specific weakness 1 with data", "weakness 2", "weakness 3"],
  "recommendations": ["actionable rec 1", "rec 2", "rec 3"],
  "hero_performance": {
    "build_score": 0-100,
    "skill_order_score": 0-100,
    "economy_score": 0-100,
    "positioning_score": 0-100,
    "notes": "hero-specific feedback"
  }
}

Rules:
- Be SPECIFIC with numbers from the match data
- Cite actual stats (net worth, KDA, damage, items)
- Reference hero guide context when relevant
- No generic advice - everything must be data-backed
- Return ONLY valid JSON, no markdown"""

    kda = f"{player.get('kills',0)}/{player.get('deaths',0)}/{player.get('assists',0)}"
    items_str = ", ".join(player.get("items", [])) or "None"
    damage = player.get("damage", {})

    prompt = f"""Match Data:
- Hero: {hero}
- K/D/A: {kda}
- Net Worth: {player.get('net_worth', 0):,}
- Level: {player.get('level', 0)}
- Items: {items_str}
- Hero Damage: {damage.get('hero', 0):,}
- Tower Damage: {damage.get('tower', 0):,}

RAG Context (hero/item guides):
{rag_context}

Analyze this match."""

    response = await generate_with_gemini(
        system,
        prompt,
        os.getenv("GEMINI_API_KEY", "")
    )

    # Parse JSON response
    try:
        # Extract JSON from response (handle potential markdown wrapping)
        json_str = response
        if "```json" in json_str:
            json_str = json_str.split("```json")[1].split("```")[0]
        elif "```" in json_str:
            json_str = json_str.split("```")[1].split("```")[0]
        return json.loads(json_str.strip())
    except json.JSONDecodeError:
        # Fallback: return structured error
        return {
            "summary": "Analysis completed but parsing failed",
            "strengths": ["Analysis generated"],
            "weaknesses": ["Could not parse structured output"],
            "recommendations": ["Review match manually"],
            "hero_performance": {"notes": response[:500]}
        }


# ── Per-Hero Stats Aggregation ─────────────────────────────────

def aggregate_hero_stats(rows: list) -> dict:
    """Aggregate per-hero performance across multiple matches."""
    if not rows:
        return {"matches": 0}

    matches = len(rows)
    total_kills = total_deaths = total_assists = 0
    total_net_worth = total_damage = 0
    win_count = 0
    items_used = {}

    for match_data_str, hero_perf_str in rows:
        try:
            md = json.loads(match_data_str) if isinstance(match_data_str, str) else match_data_str
            hp = json.loads(hero_perf_str) if isinstance(hero_perf_str, str) else hero_perf_str

            player = extract_player_stats(md)
            total_kills += player.get("kills", 0)
            total_deaths += player.get("deaths", 0)
            total_assists += player.get("assists", 0)
            total_net_worth += player.get("net_worth", 0)
            total_damage += damage.get("hero", 0)

            # Track items
            for item in player.get("items", []):
                items_used[item] = items_used.get(item, 0) + 1

            # Win detection (simplified)
            if player.get("kills", 0) > player.get("deaths", 0):
                win_count += 1
        except:
            continue

    return {
        "matches": matches,
        "win_rate": round(win_count / matches * 100, 1) if matches else 0,
        "avg_kda": f"{total_kills/matches:.1f}/{total_deaths/matches:.1f}/{total_assists/matches:.1f}" if matches else "0/0/0",
        "avg_net_worth": round(total_net_worth / matches) if matches else 0,
        "avg_hero_damage": round(total_damage / matches) if matches else 0,
        "most_used_items": sorted(items_used.items(), key=lambda x: -x[1])[:5],
        "kda_ratio": round(total_kills / max(total_deaths, 1), 2) if total_deaths else total_kills
    }
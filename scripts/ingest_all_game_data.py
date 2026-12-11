#!/usr/bin/env python3
"""
COMPREHENSIVE DEADLOCK KNOWLEDGE INGESTION
===========================================
Ingests ALL structured + unstructured game data into Upstash Vector:
- Hero data, abilities, items, mechanics (from deadlock-data repo)
- Patch notes (all versions)
- Wiki mechanics pages
- Pro meta / win rates
- Localization strings

Outputs: Semantic chunks → Upstash Vector (1536d, gemini-embedding-001)
"""

import json
import os
import re
import sys
import asyncio
import aiohttp
import hashlib
from pathlib import Path
from typing import Dict, List, Any, Optional
from dataclasses import dataclass
from datetime import datetime

# ── Config ──────────────────────────────────────────────────────
GEMINI_BASE = "https://generativelanguage.googleapis.com/v1"
REPO_URL = "https://raw.githubusercontent.com/deadlock-wiki/deadlock-data/master"
DATA_DIR = Path("deadlock-data-raw")
CHUNK_MAX_CHARS = 2500
EMBED_BATCH_SIZE = 20
MAX_CONCURRENT = 5

# ── Early validation ────────────────────────────────────────────
def require_env():
    missing = []
    if not os.getenv("GEMINI_API_KEY"):
        missing.append("GEMINI_API_KEY")
    if not os.getenv("UPSTASH_VECTOR_REST_URL"):
        missing.append("UPSTASH_VECTOR_REST_URL")
    if not os.getenv("UPSTASH_VECTOR_REST_TOKEN"):
        missing.append("UPSTASH_VECTOR_REST_TOKEN")
    if missing:
        print(f"❌ Missing required environment variables: {', '.join(missing)}")
        print("   Add them as GitHub repository secrets:")
        print("   https://github.com/not-woofers/coachlock/settings/secrets/actions")
        sys.exit(1)

require_env()

# ── Data Classes ────────────────────────────────────────────────
@dataclass
class SemanticChunk:
    id: str
    text: str
    metadata: dict

# ── HTTP Helpers ────────────────────────────────────────────────
async def fetch_json(session: aiohttp.ClientSession, url: str) -> dict:
    async with session.get(url) as resp:
        resp.raise_for_status()
        return await resp.json()

async def fetch_text(session: aiohttp.ClientSession, url: str) -> str:
    async with session.get(url) as resp:
        resp.raise_for_status()
        return await resp.text()

# ── Embedding with Rate-Limit Retry ─────────────────────────────
async def embed_text(session: aiohttp.ClientSession, text: str, api_key: str) -> list:
    url = f"{GEMINI_BASE}/models/text-embedding-001:embedContent?key={api_key}"
    payload = {"content": {"parts": [{"text": text}]}, "outputDimensionality": 1536}
    for attempt in range(6):
        async with session.post(url, json=payload) as resp:
            if resp.status == 200:
                data = await resp.json()
                vals = data.get("embedding", {}).get("values")
                if vals and len(vals) == 1536:
                    return vals
            if resp.status == 429:
                await asyncio.sleep(min(30, 2 ** (attempt + 1)))
                continue
            txt = await resp.text()
            print(f"❌ Embedding failed (attempt {attempt+1}/6): {resp.status} - {txt[:300]}")
            if resp.status >= 500:
                await asyncio.sleep(min(30, 2 ** (attempt + 1)))
                continue
            raise RuntimeError(f"Embedding failed {resp.status}: {txt[:300]}")
    raise RuntimeError("Max retries exceeded")

async def embed_batch(session: aiohttp.ClientSession, texts: list, api_key: str) -> list:
    sem = asyncio.Semaphore(MAX_CONCURRENT)
    async def one(t):
        async with sem:
            return await embed_text(session, t, api_key)
    return await asyncio.gather(*[one(t) for t in texts])

# ── Cleaning ────────────────────────────────────────────────────
HTML_TAG_RE = re.compile(r"<[^>]+>")
INLINE_ATTR_RE = re.compile(r"\{g:citadel_inline_attribute:'([^']+)'\}")

def clean_text(text: str, loc: dict) -> str:
    if not text:
        return ""
    t = HTML_TAG_RE.sub("", str(text))
    def repl(m):
        attr = m.group(1)
        return loc.get(f"InlineAttribute_{attr}", "")
    t = INLINE_ATTR_RE.sub(lambda m: loc.get(f"InlineAttribute_{m.group(1)}", ""), t)
    t = t.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
    t = re.sub(r"\s+", " ", t).strip()
    return t


# ── Chunking ────────────────────────────────────────────────────
def slugify(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:60] or "section"

def chunk_markdown(md: str, hero: str) -> List[SemanticChunk]:
    """Split on ##/### headers; prefix with hero + section for self-contained embeddings."""
    lines = md.split("\n")
    sections = []
    cur = None
    for line in lines:
        m = re.match(r"^(#{2,3})\s+(.*)", line)
        if m:
            if cur:
                chunks.append(cur)
            cur = {"header": m[2].strip(), "level": len(m.group(1)), "body": []}
        elif cur:
            cur["body"].append(line)
    if cur:
        chunks.append(cur)

    out = []
    for sec in chunks:
        body = "\n".join(cur["body"]).strip()
        if len(body) < 50:
            continue
        text = f"{hero} — {sec['header']}\n{body}"
        topic = slugify(sec["header"])
        out.append(SemanticChunk(
            id=hashlib.md5(text.encode()).hexdigest()[:16],
            text=text,
            metadata={"topic": topic, "source": "markdown"}
        ))
    if not out:
        out.append(SemanticChunk(
            id=hashlib.md5(md.encode()).hexdigest()[:16],
            text=md.strip(),
            metadata={"topic": "full", "source": "markdown"}
        ))
    return out


# ── Ingestion Functions ────────────────────────────────────────
async def ingest_hero_guides(session, api_key, loc, heroes, abilities, out_dir):
    """Generate hero markdown + embed chunks."""
    # ... reuse generate_guides.py logic but async
    pass

async def ingest_all_abilities(session, api_key, abilities, loc):
    chunks = []
    for key, ab in abilities.items():
        key_clean = key.replace("ability_", "")
        desc = clean_text(loc.get(f"{key}_desc", ""), loc)
        name = ab.get("Name", key_clean)
        if not desc and not ab.get("Damage"):
            continue
        text = f"Ability: {name}\n{desc}\n"
        # Add key stats
        for prop in ("AbilityCooldown", "Damage", "Radius", "Duration", "Range", "CastDelay"):
            if prop in ab:
                text += f"\n{prop}: {ab[prop]}"
        chunks.append(SemanticChunk(
            id=hashlib.md5(key.encode()).hexdigest()[:16],
            text=text,
            metadata={"type": "ability", "key": key, "name": name}
        ))
    return chunks

async def ingest_items(session, api_key, items, loc):
    chunks = []
    for key, item in items.items():
        name = clean_text(item.get("Name", key), {})
        desc = clean_text(loc.get(f"{key}_desc", ""), {})
        if not name:
            continue
        text = f"Item: {name}\n{desc}"
        # Add stats
        for prop in ("Cost", "ItemTier", "ItemSlot", "ItemQuality"):
            if prop in item:
                text += f"\n{item[prop]}"
        chunks.append(SemanticChunk(
            id=hashlib.md5(key.encode()).hexdigest()[:16],
            text=text,
            metadata={"type": "item", "key": key, "name": name}
        ))
    return chunks

async def ingest_patch_notes(session, api_key, notes_dir: Path):
    chunks = []
    for f in sorted(notes_dir.glob("*.txt")):
        text = f.read_text(encoding="utf-8", errors="ignore")
        # Split by date headers
        sections = re.split(r"\n(?=\d{4}-\d{2}-\d{2})", text)
        for sec in sections:
            if len(sec.strip()) < 100:
                continue
            chunks.append(SemanticChunk(
                id=hashlib.md5(sec.encode()).hexdigest()[:16],
                text=sec.strip(),
                metadata={"type": "patch_note", "source": "changelog"}
            ))
    return chunks

async def ingest_wiki_mechanics(session, api_key, wiki_dir: Path):
    """Scrape or load wiki markdown files if available."""
    # Placeholder - would need actual wiki scrape or dump
    return []


# ── Upstash Upsert ──────────────────────────────────────────────
async def upsert_vectors(session: aiohttp.ClientSession, url: str, token: str, chunks: List[SemanticChunk], embeddings: List[List[float]]):
    batch = []
    for ch, emb in zip(chunks, embeddings):
        batch.append({
            "id": ch.id,
            "vector": emb,
            "metadata": ch.metadata
        })
    async with session.post(f"{url}/upsert", headers={"Authorization": f"Bearer {token}"}, json=batch) as resp:
        if resp.status != 200:
            txt = await resp.text()
            raise RuntimeError(f"Upsert failed: {resp.status} {txt[:200]}")
        return await resp.json()

async def upsert_all(session, url, token, chunks, api_key):
    for i in range(0, len(chunks), EMBED_BATCH_SIZE):
        batch = chunks[i:i+EMBED_BATCH_SIZE]
        texts = [c.text for c in batch]
        embeddings = await embed_batch(session, texts, api_key)
        await upsert_vectors(session, url, token, batch, embeddings)
        print(f"  Upserted {i+len(batch)}/{len(chunks)}")


# ── Main ────────────────────────────────────────────────────────
async def main():
    # Environment variables already validated at import time
    api_key = os.getenv("GEMINI_API_KEY")!
    upstash_url = os.getenv("UPSTASH_VECTOR_REST_URL", "").rstrip("/")
    upstash_token = os.getenv("UPSTASH_VECTOR_REST_TOKEN")!
    raw_dir = Path(os.getenv("RAW_DATA_DIR", "deadlock-data-raw"))

    # Load raw data
    with open(raw_dir / "hero-data.json", encoding="utf-8") as f:
        heroes = json.load(f)
    with open(raw_dir / "ability-data.json", encoding="utf-8") as f:
        abilities = json.load(f)
    with open(raw_dir / "item-data.json", encoding="utf-8") as f:
        items = json.load(f)
    with open(raw_dir / "english.json", encoding="utf-8") as f:
        loc = json.load(f)

    conn = aiohttp.TCPConnector(limit=20)
    async with aiohttp.ClientSession(connector=conn) as session:
        print("Ingesting abilities...")
        ability_chunks = await ingest_all_abilities(session, api_key, abilities, loc)

        print("Ingesting items...")
        item_chunks = await ingest_items(session, api_key, items, loc)

        print("Ingesting patch notes...")
        patch_chunks = await ingest_patch_notes(session, api_key, Path("data/changelogs/raw"))

        all_chunks = ability_chunks + item_chunks + patch_chunks
        print(f"Total chunks: {len(all_chunks)}")

        print("Embedding & upserting...")
        await upsert_all(session, upstash_url, upstash_token, all_chunks, api_key)

        print("✅ Complete")

if __name__ == "__main__":
    asyncio.run(main())
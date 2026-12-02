#!/usr/bin/env python3
"""
PLAYER DATA PIPELINE - MULTI-USER MATCH ANALYSIS
=================================================
Supports:
- User authentication (JWT)
- Match ID upload (deadlock.gg, tracker.gg, Steam API)
- Match data fetch from third-party trackers
- Match analysis with RAG context
- Per-match postmortem generation
- Per-hero performance tracking
"""

import os
import re
import json
import hashlib
import secrets
import asyncio
import aiohttp
import jwt
import bcrypt
from datetime import datetime, timedelta
from typing import Dict, List, Any, Optional
from dataclasses import dataclass, asdict
from pathlib import Path
from functools import wraps
from flask import Flask, request, jsonify, g
from flask_cors import CORS

# ── Config ──────────────────────────────────────────────────────
JWT_SECRET = os.getenv("JWT_SECRET", secrets.token_urlsafe(32))
JWT_ALGO = "HS256"
TOKEN_TTL = timedelta(days=30)
DB_PATH = Path("data/coachlock.db")

# Tracker API endpoints (need API keys from providers)
TRACKERS = {
    "deadlock_gg": {
        "base": "https://api.deadlock.gg/v1",
        "match": "/matches/{match_id}",
        "player": "/players/{account_id}",
        "headers": {"Authorization": "Bearer {DEADLOCK_GG_API_KEY}"}
    },
    "tracker_gg": {
        "base": "https://public-api.tracker.gg/v2/deadlock",
        "match": "/matches/{match_id}",
        "player": "/players/{account_id}",
        "headers": {"TRN-Api-Key": "{TRACKER_GG_API_KEY}"}
    },
    "opendota_style": {
        "base": "https://api.opendota.com/api",
        "match": "/matches/{match_id}",
        "player": "/players/{account_id}",
        "headers": {}
    }
}

# ── Data Models ─────────────────────────────────────────────────
@dataclass
class User:
    id: str
    email: str
    password_hash: str
    created_at: str
    steam_id64: Optional[str] = None
    preferred_tracker: str = "deadlock_gg"

@dataclass
class Match:
    match_id: str
    user_id: str
    match_data: dict
    fetched_at: str
    source: str  # "deadlock_gg", "tracker_gg", "manual"
    analyzed: bool = False

@dataclass
class Analysis:
    id: str
    match_id: str
    user_id: str
    summary: str
    strengths: List[str]
    weaknesses: List[str]
    recommendations: List[str]
    hero_performance: dict
    generated_at: str

# ── Database (SQLite for MVP) ──────────────────────────────────
import sqlite3

def init_db():
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("""CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, email TEXT UNIQUE, password_hash TEXT,
        created_at TEXT, steam_id64 TEXT, preferred_tracker TEXT
    )""")
    c.execute("""CREATE TABLE IF NOT EXISTS matches (
        match_id TEXT PRIMARY KEY, user_id TEXT, match_data TEXT,
        fetched_at TEXT, source TEXT, analyzed INTEGER DEFAULT 0,
        FOREIGN KEY(user_id) REFERENCES users(id)
    )""")
    c.execute("""CREATE TABLE IF NOT EXISTS analyses (
        id TEXT PRIMARY KEY, match_id TEXT, user_id TEXT,
        summary TEXT, strengths TEXT, weaknesses TEXT,
        recommendations TEXT, hero_performance TEXT, generated_at TEXT,
        FOREIGN KEY(match_id) REFERENCES matches(match_id),
        FOREIGN KEY(user_id) REFERENCES users(id)
    )""")
    conn.commit()
    return sqlite3.connect(DB_PATH)

DB = init_db()

# ── Auth Helpers ────────────────────────────────────────────────
def hash_pw(pw: str) -> str:
    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt()).decode()

def verify_pw(pw: str, hash_: str) -> bool:
    return bcrypt.checkpw(pw.encode(), hash_.encode())

def create_token(user_id: str) -> str:
    payload = {"sub": user_id, "exp": datetime.utcnow() + TOKEN_TTL}
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGO)

def decode_token(token: str) -> Optional[str]:
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGO])
        return payload["sub"]
    except jwt.ExpiredSignatureError:
        return None
    except jwt.InvalidTokenError:
        return None

def require_auth(f):
    @wraps(f)
    def wrapper(*args, **kwargs):
        auth = request.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            return jsonify({"error": "Missing token"}), 401
        user_id = decode_token(auth[7:])
        if not user_id:
            return jsonify({"error": "Invalid/expired token"}), 401
        g.user_id = user_id
        return f(*args, **kwargs)
    return wrapper

# ── Tracker API Clients ────────────────────────────────────────
class TrackerClient:
    def __init__(self, name: str):
        self.name = name
        self.cfg = TRACKERS[name]
        self.api_key = os.getenv(f"{name.upper()}_API_KEY")
        if not self.api_key and self.name != "opendota_style":
            raise ValueError(f"Missing API key for {name}")

    def headers(self) -> dict:
        h = {}
        for k, v in self.cfg["headers"].items():
            h[k] = v.format(**{f"{self.name.upper()}_API_KEY": self.api_key})
        return h

    async def fetch_match(self, session: aiohttp.ClientSession, match_id: str) -> dict:
        url = self.cfg["base"] + self.cfg["match"].format(match_id=match_id)
        async with aiohttp.ClientSession() as s:
            async with s.get(url, headers=self.headers()) as resp:
                if resp.status == 404:
                    raise ValueError("Match not found")
                resp.raise_for_status()
                return await resp.json()

    async def fetch_player(self, session: aiohttp.ClientSession, account_id: str) -> dict:
        url = self.cfg["base"] + self.cfg["player"].format(account_id=account_id)
        async with aiohttp.ClientSession() as s:
            async with s.get(url, headers=self.headers()) as resp:
                resp.raise_for_status()
                return await resp.json()

# ── Match Analysis with RAG ─────────────────────────────────────
async def analyze_match(
    match_data: dict,
    user_id: str,
    hero_guides: List[dict],
    upstash_url: str,
    upstash_token: str,
    gemini_key: str
) -> dict:
    """Generate comprehensive post-match analysis with RAG context."""
    # Extract player stats from match data
    player = extract_player_stats(match_data)
    hero = player.get("hero")
    items = player.get("items", [])
    kda = player.get("kda", {})
    net_worth = player.get("net_worth", 0)
    damage = player.get("damage", {})

    # Fetch RAG context for hero + items
    rag_context = await fetch_rag_context(
        hero=player.get("hero"),
        items=items,
        upstash_url=upstash_url,
        token=upstash_token,
        gemini_key=gemini_key
    )

    # Build prompt
    system = """You are Coachlock, a Deadlock expert analyst.
Analyze the player's match and provide:
1. One-sentence summary of performance
2. 3 specific strengths (with data points)
3. 3 specific weaknesses (with data points)
4. 3 actionable recommendations for next match
5. Hero-specific feedback (build, skill order, positioning)

Be specific, cite numbers, avoid generic advice."""

    prompt = f"""Match Summary:
- Hero: {player.get('hero')}
- K/D/A: {kda.get('kills')}/{kda.get('deaths')}/{kda.get('assists')}
- Net Worth: {net_worth}
- Damage: {damage}
- Items: {', '.join(items)}

RAG Context (hero/item guides):
{rag_context}

Analyze this match for player {user_id}."""

    # Call Gemini for analysis
    analysis = await generate_with_gemini(system, prompt)
    return parse_analysis(analysis)

# ── Flask API ──────────────────────────────────────────────────
app = Flask(__name__)
CORS(app)

@app.route("/api/auth/register", methods=["POST"])
def register():
    data = request.json
    email = data.get("email", "").lower().strip()
    pw = data.get("password", "")
    if not email or not pw:
        return jsonify({"error": "Email and password required"}), 400
    if DB.execute("SELECT id FROM users WHERE email=?", (email,)).fetchone():
        return jsonify({"error": "Email already registered"}), 400
    uid = hashlib.md5(email.encode()).hexdigest()[:16]
    DB.execute("INSERT INTO users (id, email, password_hash, created_at) VALUES (?,?,?,?)",
               (hashlib.md5(email.encode()).hexdigest()[:16], email, hash_pw(pw), datetime.utcnow().isoformat()))
    DB.commit()
    return jsonify({"token": create_token(uid), "user_id": uid})

@app.route("/api/auth/login", methods=["POST"])
def login():
    email = request.json.get("email", "").lower().strip()
    pw = request.json.get("password", "")
    row = DB.execute("SELECT id, password_hash FROM users WHERE email=?", (email,)).fetchone()
    if not row or not verify_pw(pw, row[1]):
        return jsonify({"error": "Invalid credentials"}), 401
    return jsonify({"token": create_token(row[0]), "user_id": row[0]})

@app.route("/api/matches/upload", methods=["POST"])
@require_auth
def upload_match():
    data = request.json
    match_id = data.get("match_id")
    source = data.get("source", "manual")
    if not match_id:
        return jsonify({"error": "match_id required"}), 400

    # Check if already stored
    existing = DB.execute("SELECT match_id FROM matches WHERE match_id=?", (match_id,)).fetchone()
    if existing:
        return jsonify({"match_id": match_id, "status": "already_exists"})

    DB.execute("INSERT INTO matches (match_id, user_id, source, fetched_at) VALUES (?,?,?,?)",
               (match_id, g.user_id, source, datetime.utcnow().isoformat()))
    DB.commit()

    # Trigger async fetch + analysis (background task)
    asyncio.create_task(fetch_and_analyze(match_id, g.user_id, source))
    return jsonify({"match_id": match_id, "status": "queued"})

@app.route("/api/matches/<match_id>/analysis", methods=["GET"])
@require_auth
def get_analysis(match_id):
    row = DB.execute("SELECT * FROM analyses WHERE match_id=? AND user_id=?", (match_id, g.user_id)).fetchone()
    if not row:
        return jsonify({"error": "Not analyzed yet"}), 404
    return jsonify({
        "summary": row[3],
        "strengths": json.loads(row[4]),
        "weaknesses": json.loads(row[5]),
        "recommendations": json.loads(row[6]),
        "hero_performance": json.loads(row[7]),
        "generated_at": row[8]
    })

@app.route("/api/stats/hero/<hero_name>", methods=["GET"])
@require_auth
def hero_stats(hero_name):
    """Per-hero performance across all user's matches."""
    rows = DB.execute("""
        SELECT m.match_data, a.hero_performance
        FROM matches m
        JOIN analyses a ON m.match_id = a.match_id
        WHERE m.user_id = ? AND JSON_EXTRACT(m.match_data, '$.hero') = ?
    """, (g.user_id, hero_name)).fetchall()

    if not rows:
        return jsonify({"hero": hero_name, "matches": 0})

    # Aggregate stats
    stats = aggregate_hero_stats(rows)
    return jsonify({"hero": hero_name, "stats": stats})

# ── Background Task ─────────────────────────────────────────────
async def fetch_and_analyze(match_id: str, user_id: str, source: str):
    """Background task: fetch match data → analyze → store analysis."""
    tracker = TrackerClient("deadlock_gg")  # or detect from source
    async with aiohttp.ClientSession() as session:
        try:
            match_data = await tracker.fetch_match(aiohttp.ClientSession(), match_id)
            # Store raw match data
            DB.execute("UPDATE matches SET match_data=?, fetched_at=? WHERE match_id=?",
                       (json.dumps(match_data), datetime.utcnow().isoformat(), match_id))
            DB.commit()

            # Analyze
            analysis = await analyze_match(
                match_data, user_id,
                upstash_url=os.getenv("UPSTASH_URL"),
                upstash_token=os.getenv("UPSTASH_TOKEN"),
                gemini_key=os.getenv("GEMINI_API_KEY")
            )
            # Store analysis
            aid = hashlib.md5(f"{match_id}{user_id}".encode()).hexdigest()[:16]
            DB.execute("""INSERT INTO analyses (id, match_id, user_id, summary, strengths,
                weaknesses, recommendations, hero_performance, generated_at)
                VALUES (?,?,?,?,?,?,?,?,?)""",
                (aid, match_id, user_id, analysis["summary"],
                 json.dumps(analysis["strengths"]), json.dumps(analysis["weaknesses"]),
                 json.dumps(analysis["recommendations"]), json.dumps(analysis["hero_perf"]),
                 datetime.utcnow().isoformat()))
            DB.execute("UPDATE matches SET analyzed=1 WHERE match_id=?", (match_id,))
            DB.commit()
        except Exception as e:
            print(f"Analysis failed for {match_id}: {e}")

# ── Main ────────────────────────────────────────────────────────
if __name__ == "__main__":
    # Production: use gunicorn + workers
    app.run(host="0.0.0.0", port=8000, debug=False)
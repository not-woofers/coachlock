"use client";

import React, { useState } from 'react';

// Gemini replies in markdown; strip **bold**/*italic* markers for plain chat display
function stripMarkdown(text: string): string {
  return text
    .replace(/\*\*\*(.+?)\*\*\*/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/_(.+?)_/g, '$1');
}

export default function Home() {
  const [query, setQuery] = useState('');
  const [messages, setMessages] = useState<Array<{ role: string, content: string; sources?: Array<{ hero?: string, topic?: string }> }>>([
    { role: 'assistant', content: 'Hello! I am Coachlock, your Deadlock AI assistant. Ask me anything about hero builds, counters, abilities, or strategy!' }
  ]);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || loading) return;

    const userMsg = query.trim();
    setQuery('');
    setMessages(prev => [...prev, { role: 'user', content: userMsg }]);
    setLoading(true);

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [...messages, { role: 'user', content: userMsg }]
        }),
      });

      const data = await res.json();

      if (res.ok) {
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: stripMarkdown(data.content ?? ''),
          sources: data.sources,
        }]);
      } else {
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: 'Sorry, I encountered an error answering your question. Please check your API keys or try again.'
        }]);
      }
    } catch (err) {
      console.error(err);
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: 'Failed to connect to the AI service.'
      }]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <main style={{ maxWidth: '800px', margin: '40px auto', padding: '20px', fontFamily: 'sans-serif' }}>
      <h1>Coachlock — Deadlock Hero AI</h1>
      <p>Ask questions about hero builds, counters, and abilities based on your curated notes.</p>

      <div style={{ border: '1px solid #ccc', borderRadius: '8px', padding: '16px', minHeight: '400px', maxHeight: '500px', overflowY: 'auto', marginBottom: '20px', background: '#f9f9f9' }}>
        {messages.map((m, i) => (
          <div key={i} style={{ margin: '14px 0', textAlign: m.role === 'user' ? 'right' : 'left' }}>
            <div style={{
              display: 'inline-block',
              padding: '12px 16px',
              borderRadius: '12px',
              background: m.role === 'user' ? '#0070f3' : '#e5e5e5',
              color: m.role === 'user' ? '#fff' : '#000',
              maxWidth: '80%',
              textAlign: 'left',
              wordBreak: 'break-word'
            }}>
              <div style={{ whiteSpace: 'pre-wrap' }}>{m.content}</div>
              {m.sources && m.sources.length > 0 && (
                <div style={{ marginTop: '8px', fontSize: '12px', opacity: 0.8, borderTop: '1px solid rgba(0,0,0,0.1)', paddingTop: '4px' }}>
                  Sources: {m.sources.map(s => s.hero || s.topic).filter(Boolean).join(', ')}
                </div>
              )}
            </div>
          </div>
        ))}
        {loading && (
          <div style={{ textAlign: 'left', margin: '14px 0' }}>
            <span style={{ display: 'inline-block', padding: '12px 16px', borderRadius: '12px', background: '#e5e5e5', color: '#666' }}>
              Coachlock is thinking...
            </span>
          </div>
        )}
      </div>

      <form onSubmit={handleSubmit} style={{ display: 'flex', gap: '10px' }}>
        <input
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="e.g., How do I counter Haze's ult?"
          style={{ flex: 1, padding: '14px', borderRadius: '8px', border: '1px solid #ccc', fontSize: '16px' }}
        />
        <button type="submit" disabled={loading} style={{ padding: '14px 24px', background: '#0070f3', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '16px', opacity: loading ? 0.7 : 1 }}>
          {loading ? 'Asking...' : 'Ask'}
        </button>
      </form>
    </main>
  );
}
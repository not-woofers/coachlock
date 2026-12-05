"use client";

import React, { useState } from 'react';

type Tab = 'chat' | 'analyze';

export default function Home() {
  const [activeTab, setActiveTab] = useState<Tab>('chat');

  // Chat state
  const [query, setQuery] = useState('');
  const [messages, setMessages] = useState<Array<{ role: string, content: string; sources?: Array<{ hero?: string, topic?: string }>; isError?: boolean }>>([
    { role: 'assistant', content: 'Hello! I am Coachlock, your Deadlock AI assistant. Ask me anything about hero builds, counters, abilities, or strategy!' }
  ]);
  const [loading, setLoading] = useState(false);

  // Match analysis state
  const [matchId, setMatchId] = useState('');
  const [analysisQuestion, setAnalysisQuestion] = useState('');
  const [analysisResult, setAnalysisResult] = useState<string | null>(null);
  const [analysisSources, setAnalysisSources] = useState<Array<{ match_id?: string; phase?: string; timestamp?: string; heroes_involved?: string[] }>>([]);
  const [analysisLoading, setAnalysisLoading] = useState(false);

  const handleChatSubmit = async (e: React.FormEvent) => {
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
          content: data.content,
          sources: data.sources,
        }]);
      } else {
        const errorType = data.error ? ` [${data.error}]` : '';
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: `⚠️ API error (HTTP ${res.status})${errorType}:\n${data.content || 'No details returned'}`,
          isError: true,
        }]);
      }
    } catch (err) {
      console.error(err);
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: `⚠️ Network error — could not reach /api/chat:\n${err instanceof Error ? err.message : String(err)}`,
        isError: true,
      }]);
    } finally {
      setLoading(false);
    }
  };

  const handleAnalysisSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!matchId.trim() || analysisLoading) return;

    const question = analysisQuestion.trim() || 'Analyze this match';
    setAnalysisLoading(true);
    setAnalysisResult(null);

    try {
      const res = await fetch('/api/analyze-match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          matchId: matchId.trim(),
          question,
        }),
      });

      const data = await res.json();

      if (res.ok) {
        setAnalysisResult(data.content);
        setAnalysisSources(data.sources || []);
      } else {
        setAnalysisResult(`Error: ${data.content || 'Unknown error'}`);
      }
    } catch (err) {
      console.error(err);
      setAnalysisResult('Failed to connect to the AI service.');
    } finally {
      setAnalysisLoading(false);
    }
  };

  return (
    <main style={{ maxWidth: '900px', margin: '0 auto', padding: '20px', fontFamily: 'system-ui, sans-serif' }}>
      <header style={{ marginBottom: '32px', textAlign: 'center' }}>
        <h1 style={{ margin: 0, fontSize: '2.5rem', fontWeight: 700 }}>Coachlock</h1>
        <p style={{ margin: '8px 0 0', color: '#666', fontSize: '1.1rem' }}>Deadlock AI Coach — Hero Guides & Match Analysis</p>
      </header>

      <nav style={{ display: 'flex', gap: '8px', marginBottom: '24px', borderBottom: '1px solid #e5e5e5', paddingBottom: '8px' }}>
        <button
          onClick={() => setActiveTab('chat')}
          style={{
            flex: 1,
            padding: '12px 16px',
            border: 'none',
            background: activeTab === 'chat' ? '#0070f3' : 'transparent',
            color: activeTab === 'chat' ? '#fff' : '#333',
            borderRadius: '8px',
            fontSize: '1rem',
            fontWeight: 600,
            cursor: 'pointer',
            transition: 'all 0.15s ease',
          }}
        >
          💬 Hero Chat
        </button>
        <button
          onClick={() => setActiveTab('analyze')}
          style={{
            flex: 1,
            padding: '12px 16px',
            border: 'none',
            background: activeTab === 'analyze' ? '#0070f3' : 'transparent',
            color: activeTab === 'analyze' ? '#fff' : '#333',
            borderRadius: '8px',
            fontSize: '1rem',
            fontWeight: 600,
            cursor: 'pointer',
            transition: 'all 0.15s ease',
          }}
        >
          📊 Match Analysis
        </button>
      </nav>

      {activeTab === 'chat' && (
        <ChatInterface
          query={query}
          setQuery={setQuery}
          messages={messages}
          setMessages={setMessages}
          loading={loading}
          handleSubmit={handleChatSubmit}
        />
      )}

      {activeTab === 'analyze' && (
        <AnalysisInterface
          matchId={matchId}
          setMatchId={setMatchId}
          analysisQuestion={analysisQuestion}
          setAnalysisQuestion={setAnalysisQuestion}
          analysisResult={analysisResult}
          analysisSources={analysisSources}
          analysisLoading={analysisLoading}
          handleSubmit={handleAnalysisSubmit}
        />
      )}
    </main>
  );
}

function ChatInterface({
  query,
  setQuery,
  messages,
  setMessages,
  loading,
  handleSubmit,
}: {
  query: string;
  setQuery: (v: string) => void;
  messages: Array<{ role: string, content: string; sources?: Array<{ hero?: string, topic?: string }>; isError?: boolean }>;
  setMessages: React.Dispatch<React.SetStateAction<Array<{ role: string, content: string; sources?: Array<{ hero?: string, topic?: string }>; isError?: boolean }>>>;
  loading: boolean;
  handleSubmit: (e: React.FormEvent) => void;
}) {
  return (
    <div>
      <div style={{ border: '1px solid #e5e5e5', borderRadius: '12px', padding: '16px', minHeight: '400px', maxHeight: '500px', overflowY: 'auto', background: '#fafafa' }}>
        {messages.map((m, i) => (
          <div key={i} style={{ margin: '14px 0', textAlign: m.role === 'user' ? 'right' : 'left' }}>
            <div style={{
              display: 'inline-block',
              padding: '12px 16px',
              borderRadius: '16px',
              background: m.role === 'user' ? '#0070f3' : m.isError ? '#fdecea' : '#fff',
              color: m.role === 'user' ? '#fff' : m.isError ? '#8b1a12' : '#111',
              maxWidth: '85%',
              textAlign: 'left',
              wordBreak: 'break-word',
              boxShadow: m.role === 'user' ? 'none' : '0 1px 3px rgba(0,0,0,0.08)',
              border: m.role === 'user' ? 'none' : m.isError ? '1px solid #f5c6c0' : '1px solid #eee',
            }}>
              <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.5, fontFamily: m.isError ? 'monospace' : undefined, fontSize: m.isError ? '13px' : undefined }}>{m.content}</div>
              {m.sources && m.sources.length > 0 && (
                <div style={{ marginTop: '8px', fontSize: '12px', opacity: 0.7, borderTop: '1px solid rgba(0,0,0,0.08)', paddingTop: '8px' }}>
                  Sources: {m.sources.map(s => s.hero || s.topic).filter(Boolean).join(', ')}
                </div>
              )}
            </div>
          </div>
        ))}
        {loading && (
          <div style={{ textAlign: 'left', margin: '14px 0' }}>
            <span style={{ display: 'inline-block', padding: '12px 16px', borderRadius: '16px', background: '#fff', color: '#666', border: '1px solid #eee' }}>
              Coachlock is thinking...
            </span>
          </div>
        )}
      </div>

      <form onSubmit={handleSubmit} style={{ display: 'flex', gap: '10px', marginTop: '16px' }}>
        <input
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="e.g., How do I counter Haze's ult? What should Abrams build first?"
          style={{ flex: 1, padding: '14px', borderRadius: '8px', border: '1px solid #ddd', fontSize: '16px', boxSizing: 'border-box' }}
        />
        <button
          type="submit"
          disabled={loading}
          style={{
            padding: '14px 24px',
            background: '#0070f3',
            color: '#fff',
            border: 'none',
            borderRadius: '8px',
            cursor: loading ? 'not-allowed' : 'pointer',
            fontSize: '16px',
            fontWeight: 600,
            opacity: loading ? 0.6 : 1,
            transition: 'opacity 0.15s ease',
          }}
        >
          {loading ? 'Asking...' : 'Ask'}
        </button>
      </form>
    </div>
  );
}

function AnalysisInterface({
  matchId,
  setMatchId,
  analysisQuestion,
  setAnalysisQuestion,
  analysisResult,
  analysisSources,
  analysisLoading,
  handleSubmit,
}: {
  matchId: string;
  setMatchId: (v: string) => void;
  analysisQuestion: string;
  setAnalysisQuestion: (v: string) => void;
  analysisResult: string | null;
  analysisSources: Array<{ match_id?: string; phase?: string; timestamp?: string; heroes_involved?: string[] }>;
  analysisLoading: boolean;
  handleSubmit: (e: React.FormEvent) => void;
}) {
  return (
    <div>
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px', marginBottom: '24px' }}>
        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: '200px' }}>
            <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, marginBottom: '6px', color: '#333' }}>
              Match ID
            </label>
            <input
              type="text"
              value={matchId}
              onChange={e => setMatchId(e.target.value)}
              placeholder="e.g., match_123456"
              style={{
                width: '100%',
                padding: '12px 14px',
                borderRadius: '8px',
                border: '1px solid #ddd',
                fontSize: '16px',
                boxSizing: 'border-box',
              }}
            />
            <p style={{ margin: '6px 0 0', fontSize: '13px', color: '#888' }}>
              Must match a match file in /matches directory that has been ingested
            </p>
          </div>
          <div style={{ flex: 2, minWidth: '250px' }}>
            <label style={{ display: 'block', fontSize: '14px', fontWeight: 600, marginBottom: '6px', color: '#333' }}>
              Question (optional)
            </label>
            <input
              type="text"
              value={analysisQuestion}
              onChange={e => setAnalysisQuestion(e.target.value)}
              placeholder="e.g., Why did Radiant lose the 12min teamfight? What items should Infernus have built?"
              style={{
                width: '100%',
                padding: '12px 14px',
                borderRadius: '8px',
                border: '1px solid #ddd',
                fontSize: '16px',
                boxSizing: 'border-box',
              }}
            />
            <p style={{ margin: '6px 0 0', fontSize: '13px', color: '#888' }}>
              Leave blank for a full match analysis
            </p>
          </div>
        </div>
        <button
          type="submit"
          disabled={analysisLoading || !matchId.trim()}
          style={{
            alignSelf: 'flex-start',
            padding: '14px 28px',
            background: '#0070f3',
            color: '#fff',
            border: 'none',
            borderRadius: '8px',
            cursor: analysisLoading || !matchId.trim() ? 'not-allowed' : 'pointer',
            fontSize: '16px',
            fontWeight: 600,
            opacity: analysisLoading || !matchId.trim() ? 0.6 : 1,
            transition: 'opacity 0.15s ease',
          }}
        >
          {analysisLoading ? 'Analyzing...' : 'Analyze Match'}
        </button>
      </form>

      {analysisResult && (
        <div style={{
          border: '1px solid #e5e5e5',
          borderRadius: '12px',
          padding: '20px',
          background: '#fafafa',
          minHeight: '300px',
          maxHeight: '550px',
          overflowY: 'auto',
        }}>
          <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.7, fontSize: '15px', color: '#111' }}>
            {analysisResult}
          </div>
          {analysisSources.length > 0 && (
            <div style={{ marginTop: '20px', paddingTop: '16px', borderTop: '1px solid #eee' }}>
              <div style={{ fontSize: '13px', fontWeight: 600, color: '#666', marginBottom: '8px' }}>
                Sources Used:
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', fontSize: '12px', color: '#888' }}>
                {analysisSources.map((s, i) => (
                  <span key={i} style={{ background: '#fff', padding: '4px 10px', borderRadius: '12px', border: '1px solid #eee' }}>
                    {s.timestamp ? `[${s.timestamp}] ` : ''}
                    {s.phase || 'event'}
                    {s.heroes_involved && s.heroes_involved.length > 0 && (
                      <span style={{ marginLeft: '6px' }}>{s.heroes_involved.join(', ')}</span>
                    )}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
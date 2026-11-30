import React, { useState } from 'react';

export default function Home() {
  const [query, setQuery] = useState('');
  const [messages, setMessages] = useState<Array<{ role: string, content: string }>>([]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    
    // Add user message
    setMessages(prev => [...prev, { role: 'user', content: query }]);
    const currentQuery = query;
    setQuery('');

    // Simulate AI response for MVP staging
    setTimeout(() => {
      setMessages(prev => [...prev, { 
        role: 'assistant', 
        content: `Here is what I found regarding "${currentQuery}" in the curated Deadlock staging docs.` 
      }]);
    }, 500);
  };

  return (
    <main style={{\{ maxWidth: '800px', margin: '40px auto', padding: '20px', fontFamily: 'sans-serif' \}}}>
      <h1>Coachlock — Deadlock Hero AI</h1>
      <p>Ask questions about hero builds, counters, and abilities based on your curated notes.</p>
      
      <div style={{\{ border: '1px solid #ccc', borderRadius: '8px', padding: '16px', minHeight: '300px', marginBottom: '20px', background: '#f9f9f9' \}}}>
        {\{messages.length === 0 ? (
          <p style={{\{ color: '#666', textAlign: 'center', marginTop: '120px' \}}}>Ask a question to start coaching...</p>
        ) : (
          messages.map((m, i) => (
            <div key=\{i\} style={{\{ margin: '12px 0', textAlign: m.role === 'user' ? 'right' : 'left' \}}}>
              <span style={{\{ 
                display: 'inline-block', 
                padding: '10px 14px', 
                borderRadius: '8px', 
                background: m.role === 'user' ? '#0070f3' : '#e5e5e5',
                color: m.role === 'user' ? '#fff' : '#000',
                maxWidth: '75%',
                textAlign: 'left'
              \}}>
                \{m.content\}
              </span>
            </div>
          ))
        )}\}
      </div>

      <form onSubmit=\{handleSubmit\} style={{\{ display: 'flex', gap: '10px' \}}}>
        <input 
          type="text" 
          value=\{query\} 
          onChange=\{e => setQuery(e.target.value)\} 
          placeholder="e.g., How do I counter Haze's ult?" 
          style={{\{ flex: 1, padding: '12px', borderRadius: '6px', border: '1px solid #ccc' \}}}
        />
        <button type="submit" style={{\{ padding: '12px 24px', background: '#0070f3', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer' \}}}>Ask</button>
      </form>
    </main>
  );
}

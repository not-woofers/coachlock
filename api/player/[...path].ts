// Vercel Serverless Function Entry Point for Player Pipeline
// This wraps the Flask app from player_data_pipeline.py

import { VercelRequest, VercelResponse } from '@vercel/node';
import { spawn } from 'child_process';
import path from 'path';

let cachedServer: any = null;

async function startPythonServer() {
  if (cachedServer) return cachedServer;

  const pythonPath = process.env.PYTHON_PATH || 'python3';
  const scriptPath = path.join(process.cwd(), 'scripts', 'player_data_pipeline.py');

  return new Promise((resolve, reject) => {
    const proc = spawn('python3', [scriptPath], {
      env: { ...process.env, PYTHONPATH: process.cwd() },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    proc.stdout?.on('data', (data) => console.log(`[Python] ${data}`));
    proc.stderr?.on('data', (data) => console.error(`[Python Err] ${data}`));

    // Wait for server to start
    setTimeout(() => {
      cachedServer = proc;
      resolve(proc);
    }, 3000);
  });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    await startPythonServer();

    // Forward request to Flask server running on localhost:8000
    const targetUrl = `http://localhost:8000${req.url}`;

    const response = await fetch(targetUrl, {
      method: req.method,
      headers: {
        ...req.headers,
        host: 'localhost:8000',
      } as any,
      body: req.method !== 'GET' && req.method !== 'HEAD' ? JSON.stringify(req.body) : undefined,
    });

    const data = await response.text();
    res.status(response.status).send(data);
  } catch (error: any) {
    console.error('Proxy error:', error);
    res.status(500).json({ error: 'Python server error', details: error.message });
  }
}
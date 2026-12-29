import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createCertificate } from './certificate.js';
import { MappingSession } from './session.js';
import { renderPrintableMapHtml } from './map-render.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const CLIENT_DIR = path.join(__dirname, 'client');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

export function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const entries of Object.values(interfaces)) {
    for (const info of entries || []) {
      if (info.family === 'IPv4' && !info.internal) {
        addresses.push(info.address);
      }
    }
  }
  return addresses;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > 1024 * 1024) {
      throw new Error('Request body too large.');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

async function serveFile(res, filePath) {
  const ext = path.extname(filePath);
  const content = await fs.readFile(filePath);
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  res.end(content);
}

/**
 * Serves the same pages over http and https. Browsers let a page read the
 * battery only over https (or on localhost), so devices join over https.
 */
export function createServer({
  session = new MappingSession(),
  certificate = createCertificate(getLanAddresses()),
} = {}) {
  const deviceUrls = (scheme, server) =>
    getLanAddresses().map((ip) => `${scheme}://${ip}:${server.address().port}/device`);

  const handleRequest = async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;

      // Pages
      if (req.method === 'GET' && pathname === '/') {
        return await serveFile(res, path.join(PUBLIC_DIR, 'host.html'));
      }
      if (req.method === 'GET' && pathname === '/device') {
        return await serveFile(res, path.join(PUBLIC_DIR, 'device.html'));
      }
      if (req.method === 'GET' && pathname === '/map') {
        const html = renderPrintableMapHtml(session.getMap());
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      // Static assets
      if (req.method === 'GET' && pathname === '/client/device-agent.js') {
        return await serveFile(res, path.join(CLIENT_DIR, 'device-agent.js'));
      }
      if (req.method === 'GET' && ['/styles.css', '/host.js', '/device.js'].includes(pathname)) {
        return await serveFile(res, path.join(PUBLIC_DIR, pathname.slice(1)));
      }

      // API routes
      if (req.method === 'GET' && pathname === '/api/state') {
        return sendJson(res, 200, {
          ...session.getState(),
          lanDeviceUrls: deviceUrls('https', secureServer),
          lanManualUrls: deviceUrls('http', server),
        });
      }

      if (req.method === 'GET' && pathname === '/api/map') {
        return sendJson(res, 200, session.getMap());
      }

      if (req.method === 'POST' && pathname === '/api/devices') {
        const body = await readJsonBody(req);
        const device = session.registerDevice(body);
        return sendJson(res, 200, { device });
      }

      if (req.method === 'POST' && pathname === '/api/reports') {
        const body = await readJsonBody(req);
        const events = Array.isArray(body.events) ? body.events : [body];
        const result = session.ingestReports(events);
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/run/acknowledge-safety') {
        return sendJson(res, 200, session.acknowledgeSafety());
      }

      if (req.method === 'POST' && pathname === '/api/run/start') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, session.startRun(body));
      }

      if (req.method === 'POST' && pathname === '/api/run/breaker-on') {
        return sendJson(res, 200, session.markBreakerOn());
      }

      if (req.method === 'POST' && pathname === '/api/run/next-breaker') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, session.nextBreaker(body));
      }

      if (req.method === 'POST' && pathname === '/api/run/finish') {
        return sendJson(res, 200, session.finishRun());
      }

      if (req.method === 'POST' && pathname === '/api/run/reset') {
        session.reset();
        return sendJson(res, 200, session.getState());
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, 400, { error: err.message || 'Request failed' });
    }
  };

  const server = http.createServer(handleRequest);
  const secureServer = https.createServer(certificate, handleRequest);
  return { server, secureServer, session, certificate };
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

export async function startServer({
  port = 3000,
  httpsPort = port === 0 ? 0 : port + 443,
  host = '0.0.0.0',
  session,
} = {}) {
  const instance = createServer({ session });
  const { server, secureServer } = instance;
  try {
    await listen(server, port, host);
    await listen(secureServer, httpsPort, host);
  } catch (err) {
    server.close();
    throw err;
  }
  const actualPort = server.address().port;
  const actualHttpsPort = secureServer.address().port;
  return {
    ...instance,
    port: actualPort,
    httpsPort: actualHttpsPort,
    baseUrl: `http://127.0.0.1:${actualPort}`,
    secureUrl: `https://127.0.0.1:${actualHttpsPort}`,
    close: () => Promise.all([close(server), close(secureServer)]),
  };
}

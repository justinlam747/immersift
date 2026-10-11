import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { randomBytes, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { WebSocket, WebSocketServer } from 'ws';
import type { Express, Response } from 'express';
import express from 'express';
import { MAX_PAIRED_PHONES, desktopSignalSchema, phoneMessageSchema, phoneStateSchema, type PhoneEvent, type PhonePairing } from '../src/core/phoneProtocol';
import { AppError } from './storage';

interface Session extends PhonePairing { phone?: WebSocket; viewers: Set<Response>; lastSeq: number; lastTime: number; handSeq: number; handTime: number }
export class PhoneRelay {
  private sessions = new Map<string, Session>();
  private server = createServer(async (req, res) => {
    let url: URL;
    try { url = new URL(req.url ?? '/', 'http://localhost'); }
    catch { res.writeHead(400).end(); return; }
    const session = this.findCode(url.searchParams.get('code'));
    if (req.method !== 'GET' || url.pathname !== '/receiver' || req.headers.origin || !session) {
      res.writeHead(404).end(); return;
    }
    try {
      const html = await readFile(new URL('../public/phone-receiver.html', import.meta.url));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(html);
    } catch { res.writeHead(503).end(); }
  });
  private sockets = new WebSocketServer({ noServer: true, maxPayload: 70_000, perMessageDeflate: false });
  private timer?: ReturnType<typeof setInterval>;
  private port = 0;
  constructor() {
    let attempts = 0, windowStart = Date.now();
    this.server.on('upgrade', (req, socket, head) => {
      if (Date.now() - windowStart > 60_000) { attempts = 0; windowStart = Date.now(); }
      let url: URL;
      try { url = new URL(req.url ?? '/', 'http://localhost'); }
      catch { socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); return; }
      const session = this.findCode(url.searchParams.get('code'));
      // This dedicated listener exposes no project files or paid-provider API.
      if (++attempts > 30 || req.headers.origin || url.pathname !== '/phone' || !session || session.phone) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
      this.sockets.handleUpgrade(req, socket, head, phone => {
        session.phone = phone; session.lastSeq = -1; session.lastTime = -1; session.handSeq = -1; session.handTime = -1;
        session.expiresAt = Date.now() + 60 * 60_000;
        this.emit(session, { type: 'connection', connected: true });
        phone.send(JSON.stringify({ type: 'connected' }));
        let count = 0, start = Date.now();
        phone.on('message', (data, binary) => {
          if (Date.now() - start > 1000) { count = 0; start = Date.now(); }
          if (binary || ++count > 90 || this.sessions.get(session.id) !== session) { phone.close(1008, 'Invalid stream'); return; }
          try {
            const message = phoneMessageSchema.parse(JSON.parse(data.toString()));
            if (message.type !== 'signal' && data.toString().length > (message.type === 'hands' ? 8192 : 4096)) { phone.close(1008, 'Message too large'); return; }
            if (message.type === 'pose') {
              if (message.seq <= session.lastSeq || message.time <= session.lastTime) return;
              session.lastSeq = message.seq; session.lastTime = message.time;
            }
            if (message.type === 'hands') {
              if (message.seq <= session.handSeq || message.time <= session.handTime) return;
              session.handSeq = message.seq; session.handTime = message.time;
            }
            this.emit(session, message);
          } catch { phone.close(1008, 'Invalid pose'); }
        });
        phone.on('error', () => phone.terminate());
        phone.on('close', () => {
          if (session.phone !== phone) return;
          session.phone = undefined;
          if (this.sessions.get(session.id) === session) this.emit(session, { type: 'connection', connected: false });
        });
      });
    });
  }
  async listen(port = 3003, host = '0.0.0.0') {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => { this.server.removeListener('error', reject); resolve(); });
    });
    this.port = (this.server.address() as { port: number }).port;
    this.timer = setInterval(() => {
      for (const session of this.sessions.values()) {
        if (Date.now() > session.expiresAt) this.end(session.id);
        else session.viewers.forEach(res => res.write(': heartbeat\n\n'));
      }
    }, 1000);
    this.timer.unref();
    return this.port;
  }
  pair(replaceId?: string): PhonePairing {
    if (replaceId) this.end(replaceId);
    for (const session of this.sessions.values()) if (Date.now() > session.expiresAt) this.end(session.id);
    if (this.sessions.size >= MAX_PAIRED_PHONES) throw new AppError(409, 'PHONE_SESSIONS_FULL', `Disconnect a phone before adding another. Up to ${MAX_PAIRED_PHONES} phones can be paired.`);
    // Enumeration order is not reachability: Windows often lists WSL before Wi-Fi.
    // Keep every adapter selectable, but prefer LAN over link-local and virtual links.
    const hosts = [...new Set(Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
      (entries ?? []).filter(net => !net.internal && net.family === 'IPv4').map(net => ({ address: net.address,
        priority: /vethernet|wsl|hyper-v|vmware|virtualbox|docker|loopback|^veth|^virbr|^utun|^tun\d|^tap\d|^wg\d|tailscale|zerotier/i.test(name)
          ? 2 : net.address.startsWith('169.254.') ? 1 : 0,
      }))).sort((a, b) => a.priority - b.priority).map(net => net.address))];
    let code: string;
    do { code = String(randomInt(10_000_000, 100_000_000)); } while (this.findCode(code));
    const session: Session = { id: randomBytes(24).toString('hex'), code,
      addresses: hosts.map(host => `${host}:${this.port}`), expiresAt: Date.now() + 10 * 60_000, viewers: new Set(), lastSeq: -1, lastTime: -1, handSeq: -1, handTime: -1 };
    this.sessions.set(session.id, session);
    return { id: session.id, code: session.code, addresses: session.addresses, expiresAt: session.expiresAt };
  }
  private require(id: string) {
    const session = this.sessions.get(id);
    if (!session || Date.now() > session.expiresAt) throw new AppError(404, 'PHONE_SESSION_ENDED', 'Pair the phone again.');
    return session;
  }
  private findCode(code: string | null) {
    if (!code) return undefined;
    return [...this.sessions.values()].find(session => session.code === code && Date.now() <= session.expiresAt);
  }
  private emit(session: Session, event: PhoneEvent) {
    const message = `data: ${JSON.stringify(event)}\n\n`;
    session.viewers.forEach(res => { if (res.writableLength > 64_000) { res.end(); session.viewers.delete(res); } else res.write(message); });
  }
  routes(app: Express) {
    app.post('/api/phone/session', (_req, res) => res.status(201).json(this.pair()));
    app.get('/api/phone/:id/events', (req, res) => {
      const session = this.require(req.params.id);
      if (session.viewers.size >= 2) throw new AppError(409, 'PHONE_VIEWERS_FULL', 'This phone session is already open.');
      res.setHeader('Content-Type', 'text/event-stream'); res.setHeader('X-Accel-Buffering', 'no'); res.flushHeaders();
      res.write(`data: ${JSON.stringify({ type: 'connection', connected: !!session.phone })}\n\n`);
      session.viewers.add(res); req.on('close', () => session.viewers.delete(res));
    });
    app.post('/api/phone/:id/preview', express.raw({ type: 'image/jpeg', limit: '250kb' }), (req, res) => {
      const phone = this.require(req.params.id).phone;
      if (Buffer.isBuffer(req.body) && phone?.readyState === WebSocket.OPEN && phone.bufferedAmount < 250_000) phone.send(req.body, { binary: true });
      res.sendStatus(204);
    });
    app.post('/api/phone/:id/signal', express.json({ limit: '70kb' }), (req, res) => {
      const phone = this.require(req.params.id).phone;
      const parsed = desktopSignalSchema.safeParse(req.body);
      if (!parsed.success) throw new AppError(400, 'INVALID_PHONE_SIGNAL', 'Invalid preview signaling message.');
      if (phone?.readyState !== WebSocket.OPEN) throw new AppError(409, 'PHONE_DISCONNECTED', 'Reconnect the phone.');
      if (phone.bufferedAmount > 250_000) throw new AppError(429, 'PHONE_BUSY', 'Phone connection is congested. Retry preview.');
      phone.send(JSON.stringify(parsed.data)); res.sendStatus(204);
    });
    app.post('/api/phone/:id/state', express.json({ limit: '4kb' }), (req, res) => {
      const phone = this.require(req.params.id).phone;
      const parsed = phoneStateSchema.safeParse(req.body);
      if (!parsed.success) throw new AppError(400, 'INVALID_PHONE_STATE', 'Invalid phone state.');
      if (phone?.readyState === WebSocket.OPEN) phone.send(JSON.stringify({ type: 'state', ...parsed.data }));
      res.sendStatus(204);
    });
    app.delete('/api/phone/:id', (req, res) => { this.require(req.params.id); this.end(req.params.id); res.sendStatus(204); });
  }
  end(id?: string) {
    const sessions = id ? [this.sessions.get(id)].filter((session): session is Session => !!session) : [...this.sessions.values()];
    for (const session of sessions) {
      this.emit(session, { type: 'ended' }); this.sessions.delete(session.id);
      session.viewers.forEach(res => res.end()); session.viewers.clear(); session.phone?.terminate();
    }
  }
  async close() {
    this.end(); clearInterval(this.timer); this.sockets.close();
    if (this.server.listening) await new Promise<void>(resolve => this.server.close(() => resolve()));
  }
}

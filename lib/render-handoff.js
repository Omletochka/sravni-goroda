'use strict';
// Opt-in bridge for Render's start-new-before-stop-old deployment sequence.
// It NEVER removes/steals a database lock, loads state without the lock, or saves standby state.
const http = require('node:http');
const {setTimeout: delay} = require('node:timers/promises');
const VERSION = '3.4.0-test.2';
const PAGE = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="5"><title>Сайт обновляется</title><style>body{font:17px system-ui,sans-serif;max-width:620px;margin:15vh auto;padding:24px;background:#101521;color:#eef0f7}h1{font-size:30px}p{line-height:1.7;color:#b7c1d4}</style><h1>Сайт обновляется</h1><p>Ждём безопасного завершения предыдущего экземпляра. Страница обновится автоматически. Обычно это занимает около одной–двух минут.</p><p>Пока новая версия не получила доступ к базе, игровые действия недоступны.</p></html>';

async function startHandoff({
  createApplication,
  applicationOptions = {},
  port = Number(process.env.PORT) || 3000,
  host = '0.0.0.0',
  waitTimeoutMs = 240000,
  retryMs = 1500,
  logger = console,
} = {}) {
  if (typeof createApplication !== 'function') throw new Error('Application factory is required.');
  if (!(applicationOptions.databaseUrl ?? process.env.DATABASE_URL)) throw new Error('Render handoff requires PostgreSQL.');
  if (!Number.isFinite(waitTimeoutMs) || waitTimeoutMs <= 0 || !Number.isFinite(retryMs) || retryMs <= 0) throw new Error('Invalid startup timeout.');
  const abort = new AbortController();
  let phase = 'starting', service, stopping = false, closePromise;
  const server = http.createServer((req, res) => {
    const pathname = req.url.split('?')[0];
    // This is explicitly a process-liveness probe, NOT a database-readiness probe.
    // Render must route to the new process before it sends SIGTERM to the old owner.
    if (pathname === '/livez') {
      const live = !stopping && (phase === 'waiting_for_database' || phase === 'ready');
      res.writeHead(live ? 200 : 503, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify({ok:live,ready:phase === 'ready' && !stopping,phase,version:VERSION,storage:'postgres'}));
      return;
    }
    if (service && phase === 'ready' && !stopping) {
      if (pathname === '/readyz') req.url = '/healthz';
      service.app(req, res);
      return;
    }
    const json = pathname === '/healthz' || pathname === '/readyz' || pathname === '/api' || pathname.startsWith('/api/');
    res.writeHead(503, {
      'Content-Type':json ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
      'Cache-Control':'no-store', 'Retry-After':'5', 'X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      'Referrer-Policy':'no-referrer',
    });
    res.end(json ? JSON.stringify({ok:false,ready:false,phase,version:VERSION,storage:'postgres',error:'Сайт обновляется. Дождитесь готовности базы и повторите действие.'}) : PAGE);
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  const waitingUpgrade = (_req, socket) => {
    if (!service || phase !== 'ready' || stopping) socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: 5\r\nContent-Length: 0\r\n\r\n');
  };
  server.on('upgrade', waitingUpgrade);
  await new Promise((resolve, reject) => {
    const fail = e => { server.removeListener('listening', done); reject(e); };
    const done = () => { server.removeListener('error', fail); resolve(); };
    server.once('error', fail); server.once('listening', done); server.listen(port, host);
  });
  logger.log(`Render handoff: listening on port ${server.address().port}; /livez is liveness, /healthz is database readiness.`);
  const started = Date.now();
  const ready = (async () => {
    let announced = false;
    try {
      for (;;) {
        if (stopping) { const e = new Error('Startup stopped.'); e.code = 'SG_STARTUP_STOPPED'; throw e; }
        if (Date.now() - started >= waitTimeoutMs) { const e = new Error('Previous database owner did not stop in time. Check duplicate services.'); e.code = 'SG_HANDOFF_TIMEOUT'; throw e; }
        try {
          // openStore must first acquire the SAME existing session advisory lock.
          // Only the successful owner is allowed to load or initialize the real application.
          service = await createApplication({...applicationOptions, httpServer:server});
          if (stopping) { const e = new Error('Startup stopped.'); e.code = 'SG_STARTUP_STOPPED'; throw e; }
          phase = 'ready';
          server.removeListener('upgrade', waitingUpgrade);
          logger.log('Render handoff: database lock acquired; persisted state loaded; game is ready.');
          return service;
        } catch (e) {
          if (e.code !== 'SG_STORE_BUSY' || stopping) throw e;
          phase = 'waiting_for_database';
          if (!announced) { logger.log('Render handoff: previous owner is still running; waiting without reading or writing game state.'); announced = true; }
          await delay(retryMs, undefined, {signal:abort.signal});
        }
      }
    } catch (e) {
      if (!stopping) {
        phase = 'failed';
        logger.error(e.code === 'SG_HANDOFF_TIMEOUT' ? 'Render handoff timed out: another database owner is still running. Stop duplicate services; do not remove the lock.' : 'Render handoff startup failed; check database/configuration. No lock was bypassed.');
        // Do not expose connection strings or driver error details in HTTP or these logs.
        server.close(() => {});
        server.closeIdleConnections();
      }
      throw e;
    }
  })();
  // Callers can await ready; this also prevents unhandled rejections during shutdown.
  ready.catch(() => {});
  function close() {
    if (closePromise) return closePromise;
    stopping = true; phase = 'stopping'; abort.abort();
    closePromise = (async () => {
      await ready.catch(() => {});
      if (service) await service.close();
      else {
        await new Promise(resolve => { if (!server.listening) return resolve(); server.close(resolve); server.closeIdleConnections(); });
      }
    })();
    return closePromise;
  }
  return {server,ready,close,storage:'postgres',get phase(){return phase;}};
}
module.exports = {startHandoff};

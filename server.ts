import 'dotenv/config';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { closePool } from './src/db/index.ts';
import apiV1Router from './src/server/routes.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  const allowedOrigins = new Set(
    (
      process.env.CORS_ALLOWED_ORIGINS ??
      (IS_PRODUCTION
        ? ''
        : 'http://localhost:3000,http://127.0.0.1:3000,http://localhost:3001,http://127.0.0.1:3001,http://localhost:3002,http://127.0.0.1:3002,http://localhost:8080,http://127.0.0.1:8080,http://localhost:8081,http://127.0.0.1:8081')
    )
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean)
  );

  // Baseline security headers & explicit CORS allowlist
  app.use((req, res, next) => {
    const requestOrigin = req.headers.origin;
    if (requestOrigin && allowedOrigins.has(requestOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', requestOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    if (req.method === 'OPTIONS') {
      if (requestOrigin && !allowedOrigins.has(requestOrigin)) {
        return res.status(403).json({
          error: { code: 'CORS_ORIGIN_DENIED', message: 'Origin is not allowlisted.' },
        });
      }
      return res.status(204).end();
    }
    const startedAt = Date.now();
    res.on('finish', () => {
      if (req.path.startsWith('/api/')) {
        console.log(
          JSON.stringify({
            level: 'info',
            event: 'http_request',
            method: req.method,
            path: req.originalUrl.split('?')[0],
            status: res.statusCode,
            durationMs: Date.now() - startedAt,
          })
        );
      }
    });
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  // Favicon - return 204 to avoid 404 noise
  app.get('/favicon.ico', (_req, res) => res.status(204).end());

  // Mount versioned Phase 1 REST API
  app.use('/api/v1', apiV1Router);

  // Predictable JSON 404 for unknown API paths
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: {
        code: 'ENDPOINT_NOT_FOUND',
        message: 'The requested API endpoint does not exist.',
      },
    });
  });

  if (!IS_PRODUCTION) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Centralized unhandled error fallback (never expose stack traces)
  app.use(
    (
      err: Error & { code?: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({
          error: {
            code: 'FILE_TOO_LARGE',
            message: 'Uploaded file exceeds the 5 MB security limit.',
          },
        });
      }
      console.error('Unhandled Express error:', err);
      return res.status(500).json({
        error: {
          code: 'UNHANDLED_SERVER_ERROR',
          message: 'An unexpected server error occurred.',
        },
      });
    }
  );

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Ezeyhostel ERP server listening on http://0.0.0.0:${PORT}`);
  });

  const gracefulShutdown = async (signal: string) => {
    console.log(JSON.stringify({ level: 'info', event: 'server_shutdown', signal }));
    httpServer.close(async () => {
      await closePool();
      process.exit(0);
    });
    setTimeout(async () => {
      await closePool();
      process.exit(1);
    }, 5000).unref();
  };

  process.once('SIGTERM', () => void gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => void gracefulShutdown('SIGINT'));
}

startServer().catch((error) => {
  console.error('Fatal server boot error:', error);
  process.exit(1);
});

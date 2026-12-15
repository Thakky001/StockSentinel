/**
 * Express application setup for StockSentinel backend.
 *
 * Configures:
 *   - JSON body parser
 *   - CORS (origins from CORS_ORIGIN env var, defaults to localhost:5173)
 *   - Route mounting: /api/screener, /api/stock, /api/notifications
 *   - 404 handler
 *   - Generic error handler middleware (returns ApiResponse<never> shape)
 */

import express, { Application, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

import screenerRouter from './routes/screener';
import stockRouter from './routes/stock';
import notificationsRouter from './routes/notifications';
import trackerRouter from './routes/tracker';
import { query } from './db/pool';
import { computeFreshness } from './utils/freshness';

// Load .env from the project root (one directory up from backend/)
dotenv.config({ path: '../.env' });

const app: Application = express();

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------
// Support comma-separated origins in CORS_ORIGIN, wildcard '*', or auto-allow onrender.com
const rawOrigins = process.env.CORS_ORIGIN ?? '*';
const allowedOrigins = rawOrigins
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. curl, Postman, server-to-server)
      if (!origin) return callback(null, true);
      // Allow if wildcard, matches allowedOrigins, ends with onrender.com, or is in production
      if (
        allowedOrigins.includes('*') ||
        allowedOrigins.includes(origin) ||
        origin.endsWith('.onrender.com') ||
        origin.startsWith('http://localhost')
      ) {
        return callback(null, true);
      }
      callback(new Error(`CORS: Origin '${origin}' is not allowed.`));
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true,
  }),
);

// ---------------------------------------------------------------------------
// Body Parsers
// ---------------------------------------------------------------------------
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));

// ---------------------------------------------------------------------------
// Health Check (unauthenticated, bypasses CORS for load-balancer probes)
// ---------------------------------------------------------------------------
app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ---------------------------------------------------------------------------
// Deep Health Check — verifies DB reachability and scan-data freshness.
// Returns 503 (degraded) when PostgreSQL cannot be reached.
// ---------------------------------------------------------------------------
app.get('/health/detail', async (_req: Request, res: Response) => {
  const startedAt = Date.now();
  let dbConnected = false;
  let dbLatencyMs: number | null = null;
  let dbError: string | null = null;
  let latestScanDate: string | null = null;
  let signalsOnLatestDate = 0;

  try {
    const result = await query<{ scan_date: string | null; signal_count: string }>(
      `SELECT
         to_char(MAX(scan_date), 'YYYY-MM-DD') AS scan_date,
         (SELECT COUNT(*) FROM screener_signals s2
           WHERE s2.scan_date = (SELECT MAX(scan_date) FROM screener_signals))::int AS signal_count
       FROM screener_signals`,
    );
    dbConnected = true;
    dbLatencyMs = Date.now() - startedAt;
    latestScanDate = result.rows[0]?.scan_date ?? null;
    signalsOnLatestDate = parseInt(result.rows[0]?.signal_count ?? '0', 10);
  } catch (err) {
    dbError = err instanceof Error ? err.message : String(err);
  }

  const freshness = latestScanDate ? computeFreshness(latestScanDate) : null;
  const status = !dbConnected ? 'degraded' : freshness?.is_stale ? 'stale' : 'ok';

  res.status(dbConnected ? 200 : 503).json({
    status,
    timestamp: new Date().toISOString(),
    database: {
      connected: dbConnected,
      latency_ms: dbLatencyMs,
      error: dbError,
    },
    latest_scan: freshness
      ? { ...freshness, signals: signalsOnLatestDate }
      : null,
  });
});

// ---------------------------------------------------------------------------
// API Routes
// ---------------------------------------------------------------------------
app.use('/api/screener', screenerRouter);
app.use('/api/stock', stockRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/tracker', trackerRouter);

// ---------------------------------------------------------------------------
// Static Frontend Serving (Production / Docker / Render)
// ---------------------------------------------------------------------------
const frontendDist = path.resolve(__dirname, '../../frontend/dist');
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get('*', (req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api') || req.path === '/health') return next();
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
}

// ---------------------------------------------------------------------------
// 404 Handler — catches all unmatched routes
// ---------------------------------------------------------------------------
app.use((_req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    error: {
      code: 'NOT_FOUND',
      message: 'The requested endpoint does not exist.',
    },
  });
});

// ---------------------------------------------------------------------------
// Global Error Handler
// ---------------------------------------------------------------------------
// Must have exactly 4 parameters so Express recognises it as an error handler
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  // CORS policy violations (thrown by the CORS middleware callback)
  if (err instanceof Error && err.message.startsWith('CORS:')) {
    res.status(403).json({
      success: false,
      error: { code: 'CORS_FORBIDDEN', message: err.message },
    });
    return;
  }

  // Log unexpected errors server-side
  console.error('[ErrorHandler]', err);

  const message =
    err instanceof Error ? err.message : 'An unexpected internal server error occurred.';

  res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message,
    },
  });
});

export default app;

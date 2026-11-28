import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { getDb } from './server/db.ts';
import { buildApiRouter } from './server/routes.ts';
import { startBackgroundWorker, stopBackgroundWorker } from './server/services/worker.ts';

async function startServer() {
  // Initialize SQLite database & integrity protection
  getDb();
  startBackgroundWorker();

  const app = express();
  const PORT = Number(process.env.PORT || 3000);

  app.set('trust proxy', 1);

  // Strict payload bounds (50MB for multi-file folder uploads)
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // Internal API Gateway
  app.use('/api', buildApiRouter());

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`UNIFIED7 Sovereign Runtime listening on http://0.0.0.0:${PORT}`);
  });

  const shutdown = () => {
    stopBackgroundWorker();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('UNIFIED7 failed to start:', err);
  process.exit(1);
});

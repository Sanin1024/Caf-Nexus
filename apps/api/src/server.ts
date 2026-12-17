import cors from 'cors';
import express, {
  type ErrorRequestHandler,
  type Request,
  type Response
} from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { prisma } from './lib/prisma.js';
import { authRouter } from './modules/auth/auth.routes.js';
import {
  requireAuth,
  requireRoles
} from './modules/auth/auth.middleware.js';
import { deviceAdminRouter } from './modules/devices/device-admin.routes.js';
import { branchAdminRouter } from './modules/branches/branch-admin.routes.js';

const app = express();

app.disable('x-powered-by');
app.use(helmet());
app.use(cors({ origin: env.CORS_ORIGINS }));
app.use(express.json({ limit: '1mb' }));

app.get('/api/v1/health/live', (_request, response) => {
  response.status(200).json({
    status: 'ok',
    service: 'cafenexus-api',
    timestamp: new Date().toISOString()
  });
});

app.get('/api/v1/health/ready', async (_request, response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;

    response.status(200).json({
      status: 'ok',
      service: 'cafenexus-api',
      database: 'connected',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('Database readiness check failed:', error);

    response.status(503).json({
      status: 'error',
      service: 'cafenexus-api',
      database: 'unavailable'
    });
  }
});

app.use('/api/v1/auth', authRouter);

app.use(
  '/api/v1/admin/devices',
  requireAuth,
  requireRoles('SUPER_ADMIN'),
  deviceAdminRouter
);
app.use('/api/v1/admin/branches', branchAdminRouter);

app.get('/api/v1/health', async (_request, response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;

    response.status(200).json({
      status: 'ok',
      service: 'cafenexus-api',
      database: 'connected',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('Health check failed:', error);

    response.status(503).json({
      status: 'error',
      service: 'cafenexus-api',
      database: 'unavailable'
    });
  }
});

app.use((_request, response) => {
  response.status(404).json({
    error: 'NOT_FOUND',
    message: 'The requested endpoint does not exist.'
  });
});

const errorHandler: ErrorRequestHandler = (
  error,
  _request: Request,
  response: Response,
  _next
) => {
  console.error(error);

  const errorType =
    typeof error === 'object' && error !== null && 'type' in error
      ? String(error.type)
      : '';

  if (errorType === 'entity.parse.failed') {
    response.status(400).json({
      error: 'INVALID_JSON',
      message: 'The request body contains invalid JSON.'
    });
    return;
  }

  if (errorType === 'entity.too.large') {
    response.status(413).json({
      error: 'PAYLOAD_TOO_LARGE',
      message: 'The request body exceeds the 1 MB limit.'
    });
    return;
  }

  response.status(500).json({
    error: 'INTERNAL_SERVER_ERROR',
    message: 'An unexpected error occurred.'
  });
};

app.use(errorHandler);

const server = app.listen(env.PORT, env.HOST, () => {
  console.log(`CaféNexus API listening on http://${env.HOST}:${env.PORT}`);
});

let isShuttingDown = false;

const shutdown = (): void => {
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.log('Closing the CaféNexus API server...');

  server.close(error => {
    if (error) {
      console.error('API shutdown failed:', error);
      process.exitCode = 1;
    }

    void prisma.$disconnect().catch(disconnectError => {
      console.error('Database disconnection failed:', disconnectError);
      process.exitCode = 1;
    });
  });
};

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

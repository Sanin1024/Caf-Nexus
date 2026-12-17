import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from './auth.middleware.js';
import {
  createAccessToken,
  createSessionWithRefreshToken,
  hashIdentifier,
  hashOpaqueToken,
  hashPassword,
  safeSecretEqual,
  verifyPassword
} from './auth.service.js';

export const authRouter = Router();

const bootstrapLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 3,
  standardHeaders: true,
  legacyHeaders: false
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false
});

const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false
});

const DeviceSchema = z.object({
  installationId: z.string().min(32).max(256),
  deviceName: z.string().trim().min(1).max(120),
  platform: z.enum(['ANDROID', 'IOS'])
});

const BootstrapSchema = z.object({
  email: z.string().trim().email().max(320).transform(v => v.toLowerCase()),
  fullName: z.string().trim().min(2).max(120),
  password: z.string().min(12).max(128),
  device: DeviceSchema
});

const LoginSchema = z.object({
  email: z.string().trim().email().max(320).transform(v => v.toLowerCase()),
  password: z.string().min(1).max(128),
  device: DeviceSchema
});

const RefreshSchema = z.object({
  refreshToken: z.string().min(40).max(256)
});

async function revokeSession(sessionId: string, reason: string): Promise<void> {
  const now = new Date();

  await prisma.$transaction(async tx => {
    await tx.refreshSession.updateMany({
      where: {
        id: sessionId,
        revokedAt: null
      },
      data: {
        revokedAt: now,
        revokeReason: reason
      }
    });

    await tx.refreshToken.updateMany({
      where: {
        sessionId,
        revokedAt: null
      },
      data: { revokedAt: now }
    });
  });
}

function publicUser(user: {
  id: string;
  email: string;
  fullName: string;
  role: string;
  branchId: string | null;
}) {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    branchId: user.branchId
  };
}


// Public setup status: reveals only whether initial setup is required.
authRouter.get('/setup-status', async (_request, response) => {
  const userCount = await prisma.user.count();

  response.status(200).json({
    setupRequired: userCount === 0
  });
});

// One-time bootstrap. Automatically disabled after the first user exists.
authRouter.post('/bootstrap', bootstrapLimiter, async (request, response) => {
  const suppliedSecret = request.get('x-bootstrap-secret') ?? '';

  if (!safeSecretEqual(suppliedSecret, env.BOOTSTRAP_SECRET)) {
    response.status(403).json({
      error: 'INVALID_BOOTSTRAP_SECRET'
    });
    return;
  }

  const parsed = BootstrapSchema.safeParse(request.body);

  if (!parsed.success) {
    response.status(400).json({
      error: 'VALIDATION_ERROR',
      details: parsed.error.issues
    });
    return;
  }

  const input = parsed.data;
  const passwordHash = await hashPassword(input.password);
  const installationIdHash = hashIdentifier(input.device.installationId);

  const result = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(71820432)::text AS lock_acquired`;

    if (await tx.user.count() > 0) {
      return null;
    }

    const user = await tx.user.create({
      data: {
        email: input.email,
        fullName: input.fullName,
        passwordHash,
        role: 'SUPER_ADMIN',
        status: 'ACTIVE'
      }
    });

    const device = await tx.device.create({
      data: {
        installationIdHash,
        deviceName: input.device.deviceName,
        platform: input.device.platform,
        status: 'ACTIVE',
        attestation: 'UNSUPPORTED',
        approvedAt: new Date(),
        userId: user.id
      }
    });

    const tokens = await createSessionWithRefreshToken(
      tx,
      user.id,
      device.id
    );

    await tx.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() }
    });

    await tx.auditLog.create({
      data: {
        action: 'SUPER_ADMIN_BOOTSTRAPPED',
        entityType: 'User',
        entityId: user.id,
        actorUserId: user.id,
        newValues: {
          role: 'SUPER_ADMIN',
          deviceId: device.id
        },
        ipAddress: request.ip ?? null,
        userAgent: request.get('user-agent') ?? null
      }
    });

    return {
      user,
      device,
      ...tokens
    };
  });

  if (!result) {
    response.status(409).json({
      error: 'BOOTSTRAP_ALREADY_COMPLETED'
    });
    return;
  }

  const accessToken = await createAccessToken(
    result.user.id,
    result.sessionId,
    result.device.id
  );

  response.status(201).json({
    message: 'Super Admin account created.',
    accessToken,
    refreshToken: result.refreshToken,
    expiresIn: 900,
    deviceId: result.device.id,
    user: publicUser(result.user)
  });
});

// Login. New devices are registered as pending and require Super Admin approval.
authRouter.post('/login', loginLimiter, async (request, response) => {
  const parsed = LoginSchema.safeParse(request.body);

  if (!parsed.success) {
    response.status(400).json({
      error: 'VALIDATION_ERROR',
      details: parsed.error.issues
    });
    return;
  }

  const input = parsed.data;

  const user = await prisma.user.findUnique({
    where: { email: input.email }
  });

  if (
    !user ||
    user.status !== 'ACTIVE' ||
    !(await verifyPassword(input.password, user.passwordHash))
  ) {
    response.status(401).json({
      error: 'INVALID_CREDENTIALS'
    });
    return;
  }

  const installationIdHash = hashIdentifier(input.device.installationId);

  let device = await prisma.device.findUnique({
    where: { installationIdHash }
  });

  if (!device) {
    try {
      device = await prisma.device.create({
        data: {
          installationIdHash,
          deviceName: input.device.deviceName,
          platform: input.device.platform,
          status: 'PENDING',
          attestation: 'UNSUPPORTED',
          userId: user.id
        }
      });

      await prisma.auditLog.create({
        data: {
          action: 'DEVICE_REGISTRATION_REQUESTED',
          entityType: 'Device',
          entityId: device.id,
          actorUserId: user.id,
          branchId: user.branchId,
          newValues: {
            platform: device.platform,
            deviceName: device.deviceName
          },
          ipAddress: request.ip ?? null,
          userAgent: request.get('user-agent') ?? null
        }
      });
    } catch (error) {
      device = await prisma.device.findUnique({
        where: { installationIdHash }
      });

      if (!device) {
        throw error;
      }
    }
  }

  if (device.userId !== user.id) {
    response.status(403).json({
      error: 'DEVICE_ALREADY_ASSIGNED'
    });
    return;
  }

  if (device.status === 'PENDING') {
    response.status(403).json({
      error: 'DEVICE_PENDING_APPROVAL',
      deviceId: device.id
    });
    return;
  }

  if (device.status !== 'ACTIVE') {
    response.status(403).json({
      error: 'DEVICE_REVOKED'
    });
    return;
  }

  const result = await prisma.$transaction(async tx => {
    const tokens = await createSessionWithRefreshToken(
      tx,
      user.id,
      device.id
    );

    const updatedUser = await tx.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() }
    });

    await tx.device.update({
      where: { id: device.id },
      data: { lastSeenAt: new Date() }
    });

    await tx.auditLog.create({
      data: {
        action: 'USER_LOGIN',
        entityType: 'User',
        entityId: user.id,
        actorUserId: user.id,
        branchId: user.branchId,
        ipAddress: request.ip ?? null,
        userAgent: request.get('user-agent') ?? null
      }
    });

    return {
      ...tokens,
      user: updatedUser
    };
  });

  const accessToken = await createAccessToken(
    user.id,
    result.sessionId,
    device.id
  );

  response.status(200).json({
    accessToken,
    refreshToken: result.refreshToken,
    expiresIn: 900,
    user: publicUser(result.user)
  });
});

// Refresh-token rotation with reuse detection.
authRouter.post('/refresh', refreshLimiter, async (request, response) => {
  const parsed = RefreshSchema.safeParse(request.body);

  if (!parsed.success) {
    response.status(400).json({
      error: 'VALIDATION_ERROR'
    });
    return;
  }

  const currentHash = hashOpaqueToken(parsed.data.refreshToken);

  const record = await prisma.refreshToken.findUnique({
    where: { tokenHash: currentHash },
    include: {
      session: {
        include: {
          user: true,
          device: true
        }
      }
    }
  });

  if (!record) {
    response.status(401).json({
      error: 'INVALID_REFRESH_TOKEN'
    });
    return;
  }

  if (record.usedAt) {
    await revokeSession(record.sessionId, 'REFRESH_TOKEN_REUSE');

    await prisma.auditLog.create({
      data: {
        action: 'REFRESH_TOKEN_REUSE_DETECTED',
        entityType: 'RefreshSession',
        entityId: record.sessionId,
        actorUserId: record.session.userId,
        branchId: record.session.user.branchId
      }
    });

    response.status(401).json({
      error: 'REFRESH_TOKEN_REUSE_DETECTED',
      message: 'The session has been revoked. Please sign in again.'
    });
    return;
  }

  const now = new Date();
  const { session } = record;

  if (
    record.revokedAt ||
    record.expiresAt <= now ||
    session.revokedAt ||
    session.expiresAt <= now
  ) {
    response.status(401).json({
      error: 'REFRESH_SESSION_EXPIRED_OR_REVOKED'
    });
    return;
  }

  if (
    session.device.status !== 'ACTIVE' ||
    session.user.status !== 'ACTIVE'
  ) {
    await revokeSession(session.id, 'ACCOUNT_OR_DEVICE_UNAVAILABLE');

    response.status(401).json({
      error: 'ACCOUNT_OR_DEVICE_UNAVAILABLE'
    });
    return;
  }

  const nextRefreshToken = randomBytes(48).toString('base64url');
  const nextTokenHash = hashOpaqueToken(nextRefreshToken);

  const rotationSucceeded = await prisma.$transaction(async tx => {
    const claimed = await tx.refreshToken.updateMany({
      where: {
        id: record.id,
        usedAt: null,
        revokedAt: null,
        expiresAt: { gt: now }
      },
      data: { usedAt: now }
    });

    if (claimed.count !== 1) {
      return false;
    }

    const nextToken = await tx.refreshToken.create({
      data: {
        sessionId: session.id,
        tokenHash: nextTokenHash,
        expiresAt: session.expiresAt
      }
    });

    await tx.refreshToken.update({
      where: { id: record.id },
      data: { replacedById: nextToken.id }
    });

    await tx.refreshSession.update({
      where: { id: session.id },
      data: { lastUsedAt: now }
    });

    return true;
  });

  if (!rotationSucceeded) {
    // Another transaction may have successfully rotated this token.
    // Do not revoke the winning transaction's session on a claim conflict.
    response.status(409).json({
      error: 'REFRESH_TOKEN_ROTATION_CONFLICT',
      message: 'Another request has already rotated this refresh token. Use the newest token or sign in again.'
    });
    return;
  }

  const accessToken = await createAccessToken(
    session.userId,
    session.id,
    session.deviceId
  );

  response.status(200).json({
    accessToken,
    refreshToken: nextRefreshToken,
    expiresIn: 900
  });
});

// Logout revokes the current device session and its refresh tokens.
authRouter.post('/logout', requireAuth, async (request, response) => {
  const auth = request.auth;

  if (!auth) {
    response.status(401).json({ error: 'AUTHENTICATION_REQUIRED' });
    return;
  }

  await revokeSession(auth.sessionId, 'USER_LOGOUT');

  await prisma.auditLog.create({
    data: {
      action: 'USER_LOGOUT',
      entityType: 'RefreshSession',
      entityId: auth.sessionId,
      actorUserId: auth.userId,
      branchId: auth.branchId
    }
  });

  response.status(204).send();
});

// Current authenticated user.
authRouter.get('/me', requireAuth, async (request, response) => {
  const auth = request.auth;

  if (!auth) {
    response.status(401).json({ error: 'AUTHENTICATION_REQUIRED' });
    return;
  }

  const user = await prisma.user.findUnique({
    where: { id: auth.userId },
    select: {
      id: true,
      email: true,
      fullName: true,
      role: true,
      status: true,
      branchId: true,
      branch: {
        select: {
          id: true,
          code: true,
          name: true
        }
      }
    }
  });

  if (!user) {
    response.status(404).json({ error: 'USER_NOT_FOUND' });
    return;
  }

  response.status(200).json({ user });
});

import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';

function containsDatabaseError(error: unknown, expected: string): boolean {
  const pending: unknown[] = [error];
  const visited = new Set<object>();

  while (pending.length > 0) {
    const current = pending.pop();

    if (typeof current === 'string') {
      if (current.includes(expected)) return true;
      continue;
    }

    if (typeof current !== 'object' || current === null) {
      continue;
    }

    if (visited.has(current)) continue;
    visited.add(current);

    if (current instanceof Error) {
      if (current.message.includes(expected)) return true;
      if (current.cause !== undefined) pending.push(current.cause);
    }

    try {
      if (JSON.stringify(current).includes(expected)) return true;
    } catch {
      // Continue inspecting enumerable properties.
    }

    pending.push(...Object.values(current as Record<string, unknown>));
  }

  return false;
}

export const deviceAdminRouter = Router();

const DeviceStatusSchema = z.enum(['PENDING', 'ACTIVE', 'REVOKED']);

deviceAdminRouter.get('/', async (request, response) => {
  const parsedStatus = DeviceStatusSchema.safeParse(request.query.status);

  const statusFilter = parsedStatus.success
    ? { status: parsedStatus.data }
    : {};

  const devices = await prisma.device.findMany({
    where: statusFilter,
    take: 100,
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      deviceName: true,
      platform: true,
      status: true,
      attestation: true,
      approvedAt: true,
      revokedAt: true,
      lastSeenAt: true,
      createdAt: true,
      user: {
        select: {
          id: true,
          fullName: true,
          email: true,
          role: true,
          branchId: true
        }
      }
    }
  });

  const activeCount = await prisma.device.count({
    where: { status: 'ACTIVE' }
  });

  response.status(200).json({
    activeDevices: activeCount,
    maximumDevices: 10,
    availableSlots: Math.max(0, 10 - activeCount),
    devices
  });
});

deviceAdminRouter.post('/:deviceId/approve', async (request, response) => {
  const parsedId = z.string().uuid().safeParse(request.params.deviceId);

  if (!parsedId.success) {
    response.status(400).json({ error: 'INVALID_DEVICE_ID' });
    return;
  }

  const actor = request.auth;

  if (!actor) {
    response.status(401).json({ error: 'AUTHENTICATION_REQUIRED' });
    return;
  }

  const resultPromise = prisma.$transaction(async tx => {
    const device = await tx.device.findUnique({
      where: { id: parsedId.data },
      include: { user: true }
    });

    if (!device) {
      return { kind: 'not-found' as const };
    }

    if (device.status === 'ACTIVE') {
      return { kind: 'already-active' as const };
    }

    if (device.status === 'REVOKED') {
      return { kind: 'revoked' as const };
    }

    if (device.user.status !== 'ACTIVE') {
      return { kind: 'user-unavailable' as const };
    }

    const activeCount = await tx.device.count({
      where: { status: 'ACTIVE' }
    });

    if (activeCount >= 10) {
      return { kind: 'limit-reached' as const };
    }

    const updated = await tx.device.update({
      where: { id: device.id },
      data: {
        status: 'ACTIVE',
        approvedAt: new Date(),
        revokedAt: null
      }
    });

    await tx.auditLog.create({
      data: {
        action: 'DEVICE_APPROVED',
        entityType: 'Device',
        entityId: device.id,
        actorUserId: actor.userId,
        branchId: device.user.branchId,
        oldValues: { status: device.status },
        newValues: { status: 'ACTIVE' }
      }
    });

    return {
      kind: 'approved' as const,
      device: updated
    };
  });

  const result = await resultPromise.catch(error => {
    if (containsDatabaseError(error, 'GLOBAL_ACTIVE_DEVICE_LIMIT_REACHED')) {
      return { kind: 'limit-reached' as const };
    }

    throw error;
  });

  if (result.kind === 'not-found') {
    response.status(404).json({ error: 'DEVICE_NOT_FOUND' });
    return;
  }

  if (result.kind === 'already-active') {
    response.status(200).json({ message: 'Device is already active.' });
    return;
  }

  if (result.kind === 'revoked') {
    response.status(409).json({ error: 'REVOKED_DEVICE_CANNOT_BE_APPROVED' });
    return;
  }

  if (result.kind === 'user-unavailable') {
    response.status(409).json({ error: 'DEVICE_OWNER_UNAVAILABLE' });
    return;
  }

  if (result.kind === 'limit-reached') {
    response.status(409).json({
      error: 'GLOBAL_DEVICE_LIMIT_REACHED',
      maximumDevices: 10
    });
    return;
  }

  response.status(200).json({
    message: 'Device approved.',
    device: result.device
  });
});

deviceAdminRouter.post('/:deviceId/revoke', async (request, response) => {
  const parsedId = z.string().uuid().safeParse(request.params.deviceId);

  if (!parsedId.success) {
    response.status(400).json({ error: 'INVALID_DEVICE_ID' });
    return;
  }

  const actor = request.auth;

  if (!actor) {
    response.status(401).json({ error: 'AUTHENTICATION_REQUIRED' });
    return;
  }

  const result = await prisma.$transaction(async tx => {
    const device = await tx.device.findUnique({
      where: { id: parsedId.data }
    });

    if (!device) {
      return { kind: 'not-found' as const };
    }

    if (device.status === 'REVOKED') {
      return { kind: 'already-revoked' as const };
    }

    const now = new Date();

    const sessions = await tx.refreshSession.findMany({
      where: { deviceId: device.id },
      select: { id: true }
    });

    const sessionIds = sessions.map(session => session.id);

    if (sessionIds.length > 0) {
      await tx.refreshToken.updateMany({
        where: {
          sessionId: { in: sessionIds },
          revokedAt: null
        },
        data: { revokedAt: now }
      });

      await tx.refreshSession.updateMany({
        where: {
          id: { in: sessionIds },
          revokedAt: null
        },
        data: {
          revokedAt: now,
          revokeReason: 'DEVICE_REVOKED'
        }
      });
    }

    const updated = await tx.device.update({
      where: { id: device.id },
      data: {
        status: 'REVOKED',
        revokedAt: now
      }
    });

    await tx.auditLog.create({
      data: {
        action: 'DEVICE_REVOKED',
        entityType: 'Device',
        entityId: device.id,
        actorUserId: actor.userId,
        oldValues: { status: device.status },
        newValues: { status: 'REVOKED' }
      }
    });

    return {
      kind: 'revoked' as const,
      device: updated
    };
  });



  if (result.kind === 'not-found') {
    response.status(404).json({ error: 'DEVICE_NOT_FOUND' });
    return;
  }

  if (result.kind === 'already-revoked') {
    response.status(200).json({ message: 'Device is already revoked.' });
    return;
  }

  response.status(200).json({
    message: 'Device revoked. Its active sessions have been invalidated.',
    device: result.device
  });
});

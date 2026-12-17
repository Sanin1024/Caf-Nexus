import type { RequestHandler } from 'express';
import { jwtVerify } from 'jose';
import { env } from '../../config/env.js';
import { prisma } from '../../lib/prisma.js';
import type { AppRole } from './auth.types.js';
import { JWT_KEY } from './auth.service.js';

export const requireAuth: RequestHandler = async (
  request,
  response,
  next
) => {
  const authorization = request.get('authorization');

  if (!authorization?.startsWith('Bearer ')) {
    response.status(401).json({
      error: 'AUTHENTICATION_REQUIRED'
    });
    return;
  }

  const accessToken = authorization.slice(7);

  let payload;

  try {
    const verified = await jwtVerify(accessToken, JWT_KEY, {
      issuer: 'cafenexus-api',
      audience: 'cafenexus-mobile',
      algorithms: ['HS256']
    });

    payload = verified.payload;
  } catch {
    response.status(401).json({
      error: 'INVALID_OR_EXPIRED_ACCESS_TOKEN'
    });
    return;
  }

  const userId = payload.sub;
  const sessionId = payload.sid;
  const deviceId = payload.did;

  if (
    typeof userId !== 'string' ||
    typeof sessionId !== 'string' ||
    typeof deviceId !== 'string'
  ) {
    response.status(401).json({
      error: 'INVALID_ACCESS_TOKEN'
    });
    return;
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: userId }
    });

    if (!user || user.status !== 'ACTIVE') {
      response.status(401).json({
        error: 'ACCOUNT_UNAVAILABLE'
      });
      return;
    }

    const session = await prisma.refreshSession.findFirst({
      where: {
        id: sessionId,
        userId,
        deviceId,
        revokedAt: null,
        expiresAt: { gt: new Date() }
      },
      select: { id: true }
    });

    const device = await prisma.device.findFirst({
      where: {
        id: deviceId,
        userId,
        status: 'ACTIVE'
      },
      select: { id: true }
    });

    if (!session || !device) {
      response.status(401).json({
        error: 'SESSION_OR_DEVICE_REVOKED'
      });
      return;
    }

    request.auth = {
      userId: user.id,
      deviceId,
      sessionId,
      role: user.role as AppRole,
      branchId: user.branchId,
      fullName: user.fullName,
      email: user.email
    };

    next();
  } catch (error) {
    next(error);
  }
};

export function requireRoles(...allowedRoles: AppRole[]): RequestHandler {
  return (request, response, next) => {
    if (!request.auth) {
      response.status(401).json({
        error: 'AUTHENTICATION_REQUIRED'
      });
      return;
    }

    if (!allowedRoles.includes(request.auth.role)) {
      response.status(403).json({
        error: 'INSUFFICIENT_PERMISSIONS'
      });
      return;
    }

    next();
  };
}

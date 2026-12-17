import {
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual
} from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { SignJWT } from 'jose';
import { env } from '../../config/env.js';

const JWT_KEY = new TextEncoder().encode(env.JWT_SECRET);
const KEY_LENGTH = 64;
const SCRYPT_OPTIONS = {
  N: 32768,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024
};

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LENGTH, SCRYPT_OPTIONS, (error, key) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(key as Buffer);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derivedKey = await deriveKey(password, salt);

  return [
    'scrypt',
    String(SCRYPT_OPTIONS.N),
    String(SCRYPT_OPTIONS.r),
    String(SCRYPT_OPTIONS.p),
    salt.toString('base64url'),
    derivedKey.toString('base64url')
  ].join('$');
}

export async function verifyPassword(
  password: string,
  storedHash: string
): Promise<boolean> {
  const parts = storedHash.split('$');

  if (
    parts.length !== 6 ||
    parts[0] !== 'scrypt' ||
    parts[1] !== '32768' ||
    parts[2] !== '8' ||
    parts[3] !== '1' ||
    !parts[4] ||
    !parts[5]
  ) {
    return false;
  }

  try {
    const salt = Buffer.from(parts[4], 'base64url');
    const expected = Buffer.from(parts[5], 'base64url');

    if (salt.length !== 16 || expected.length !== KEY_LENGTH) {
      return false;
    }

    const actual = await deriveKey(password, salt);

    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function hashIdentifier(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function safeSecretEqual(
  supplied: string,
  expected: string
): boolean {
  const suppliedBuffer = Buffer.from(supplied, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');

  if (suppliedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return timingSafeEqual(suppliedBuffer, expectedBuffer);
}

export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export async function createSessionWithRefreshToken(
  tx: Prisma.TransactionClient,
  userId: string,
  deviceId: string
): Promise<{ sessionId: string; refreshToken: string }> {
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const refreshToken = randomBytes(48).toString('base64url');

  const session = await tx.refreshSession.create({
    data: {
      userId,
      deviceId,
      expiresAt
    }
  });

  await tx.refreshToken.create({
    data: {
      sessionId: session.id,
      tokenHash: hashOpaqueToken(refreshToken),
      expiresAt
    }
  });

  return {
    sessionId: session.id,
    refreshToken
  };
}

export async function createAccessToken(
  userId: string,
  sessionId: string,
  deviceId: string
): Promise<string> {
  return new SignJWT({
    sid: sessionId,
    did: deviceId,
    ver: 1
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(userId)
    .setIssuer('cafenexus-api')
    .setAudience('cafenexus-mobile')
    .setIssuedAt()
    .setExpirationTime('15m')
    .sign(JWT_KEY);
}

export { JWT_KEY };

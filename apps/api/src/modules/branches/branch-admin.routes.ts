import { Router, type Request } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import {
  requireAuth,
  requireRoles
} from '../auth/auth.middleware.js';

export const branchAdminRouter = Router();

// Apply protection to every route, including GET routes.
branchAdminRouter.use(requireAuth, requireRoles('SUPER_ADMIN'));

const TimezoneSchema = z.string().trim().max(64).refine(timezone => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}, 'Invalid time zone.');

const BranchCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(2)
  .max(20)
  .regex(/^[A-Z0-9][A-Z0-9_-]*$/);

const BranchCreateSchema = z.object({
  code: BranchCodeSchema,
  name: z.string().trim().min(2).max(120),
  address: z.string().trim().max(2000).nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  timezone: TimezoneSchema.optional()
}).strict();

const BranchUpdateSchema = z.object({
  code: BranchCodeSchema.optional(),
  name: z.string().trim().min(2).max(120).optional(),
  address: z.string().trim().max(2000).nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  timezone: TimezoneSchema.optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional()
}).strict().refine(
  value => Object.values(value).some(item => item !== undefined),
  { message: 'At least one branch field must be supplied.' }
);

const BranchQuerySchema = z.object({
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25)
}).strict();

const BranchIdSchema = z.string().uuid();

function collectDatabaseErrorDetails(error: unknown): {
  codes: Set<string>;
  messages: string[];
} {
  const codes = new Set<string>();
  const messages: string[] = [];
  const pending: unknown[] = [error];
  const visited = new Set<object>();

  while (pending.length > 0) {
    const current = pending.pop();

    if (typeof current === 'string') {
      messages.push(current);
      continue;
    }

    if (typeof current !== 'object' || current === null) {
      continue;
    }

    if (visited.has(current)) {
      continue;
    }

    visited.add(current);

    if (current instanceof Error) {
      messages.push(current.message);
    }

    for (const [key, value] of Object.entries(current)) {
      const normalizedKey = key.toLowerCase();

      if (
        ['code', 'sqlstate', 'sql_state', 'originalcode'].includes(normalizedKey) &&
        typeof value === 'string'
      ) {
        codes.add(value.toUpperCase());
      }

      if (typeof value === 'string') {
        messages.push(value);
      } else if (typeof value === 'object' && value !== null) {
        pending.push(value);
      }
    }

    if (current instanceof Error && current.cause !== undefined) {
      pending.push(current.cause);
    }
  }

  return { codes, messages };
}

function isUniqueConstraintError(error: unknown): boolean {
  const details = collectDatabaseErrorDetails(error);

  return details.codes.has('P2002') ||
    details.codes.has('23505');
}

function isTransactionConflictError(error: unknown): boolean {
  const details = collectDatabaseErrorDetails(error);
  const knownCodes = ['P2034', '40001', '40P01'];

  if (knownCodes.some(code => details.codes.has(code))) {
    return true;
  }

  return /serialization failure|could not serialize access|write conflict|deadlock detected/i
    .test(details.messages.join(' '));
}

function branchAuditRequestData(request: Request) {
  return {
    actorUserId: request.auth?.userId ?? null,
    ipAddress: request.ip?.slice(0, 45) ?? null,
    userAgent: request.get('user-agent')?.slice(0, 512) ?? null
  };
}

branchAdminRouter.get('/', async (request, response) => {
  const parsedQuery = BranchQuerySchema.safeParse(request.query);

  if (!parsedQuery.success) {
    response.status(400).json({
      error: 'INVALID_BRANCH_QUERY',
      issues: parsedQuery.error.issues
    });
    return;
  }

  const { status, q, page, pageSize } = parsedQuery.data;

  const where = {
    ...(status !== undefined ? { status } : {}),
    ...(q !== undefined
      ? {
          OR: [
            { code: { contains: q, mode: 'insensitive' as const } },
            { name: { contains: q, mode: 'insensitive' as const } }
          ]
        }
      : {})
  };

  const [branches, totalCount] = await prisma.$transaction([
    prisma.branch.findMany({
      where,
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: [{ name: 'asc' }, { code: 'asc' }],
      select: {
        id: true,
        code: true,
        name: true,
        address: true,
        phone: true,
        timezone: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: { users: true }
        }
      }
    }),
    prisma.branch.count({ where })
  ]);

  response.status(200).json({
    count: totalCount,
    totalCount,
    page,
    pageSize,
    totalPages: Math.ceil(totalCount / pageSize),
    branches
  });
});

branchAdminRouter.post('/', async (request, response) => {
  const parsed = BranchCreateSchema.safeParse(request.body);

  if (!parsed.success) {
    response.status(400).json({
      error: 'INVALID_BRANCH_DATA',
      issues: parsed.error.issues
    });
    return;
  }

  const actor = request.auth;

  if (!actor) {
    response.status(401).json({ error: 'AUTHENTICATION_REQUIRED' });
    return;
  }

  const input = parsed.data;

  const branchData = {
    code: input.code,
    name: input.name,
    ...(input.address !== undefined ? { address: input.address } : {}),
    ...(input.phone !== undefined ? { phone: input.phone } : {}),
    ...(input.timezone !== undefined ? { timezone: input.timezone } : {})
  };

  try {
    const branch = await prisma.$transaction(async tx => {
      const created = await tx.branch.create({
        data: {
          ...branchData,
          status: 'ACTIVE'
        }
      });

      await tx.auditLog.create({
        data: {
          action: 'BRANCH_CREATED',
          entityType: 'Branch',
          entityId: created.id,
          branchId: created.id,
          ...branchAuditRequestData(request),
          newValues: {
            code: created.code,
            name: created.name,
            address: created.address,
            phone: created.phone,
            timezone: created.timezone,
            status: created.status
          }
        }
      });

      return created;
    });

    response.status(201).json({
      message: 'Branch created.',
      branch
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      response.status(409).json({
        error: 'BRANCH_CODE_ALREADY_EXISTS'
      });
      return;
    }

    throw error;
  }
});

branchAdminRouter.get('/:branchId', async (request, response) => {
  const parsedId = BranchIdSchema.safeParse(request.params.branchId);

  if (!parsedId.success) {
    response.status(400).json({ error: 'INVALID_BRANCH_ID' });
    return;
  }

  const branch = await prisma.branch.findUnique({
    where: { id: parsedId.data },
    select: {
      id: true,
      code: true,
      name: true,
      address: true,
      phone: true,
      timezone: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      _count: {
        select: { users: true }
      }
    }
  });

  if (!branch) {
    response.status(404).json({ error: 'BRANCH_NOT_FOUND' });
    return;
  }

  response.status(200).json({ branch });
});

branchAdminRouter.patch('/:branchId', async (request, response) => {
  const parsedId = BranchIdSchema.safeParse(request.params.branchId);

  if (!parsedId.success) {
    response.status(400).json({ error: 'INVALID_BRANCH_ID' });
    return;
  }

  const parsedData = BranchUpdateSchema.safeParse(request.body);

  if (!parsedData.success) {
    response.status(400).json({
      error: 'INVALID_BRANCH_DATA',
      issues: parsedData.error.issues
    });
    return;
  }

  const actor = request.auth;

  if (!actor) {
    response.status(401).json({ error: 'AUTHENTICATION_REQUIRED' });
    return;
  }

  const changes = parsedData.data;

  const updateData = {
    ...(changes.code !== undefined ? { code: changes.code } : {}),
    ...(changes.name !== undefined ? { name: changes.name } : {}),
    ...(changes.address !== undefined ? { address: changes.address } : {}),
    ...(changes.phone !== undefined ? { phone: changes.phone } : {}),
    ...(changes.timezone !== undefined ? { timezone: changes.timezone } : {}),
    ...(changes.status !== undefined ? { status: changes.status } : {})
  };

  try {
    const result = await prisma.$transaction(
      async tx => {
        const existing = await tx.branch.findUnique({
          where: { id: parsedId.data }
        });

        if (!existing) {
          return { kind: 'not-found' as const };
        }

        const updated = await tx.branch.update({
          where: { id: existing.id },
          data: updateData
        });

        const fields = Object.keys(updateData) as Array<
          keyof typeof updateData
        >;

        const oldValues = Object.fromEntries(
          fields.map(field => [field, existing[field] ?? null])
        );

        const newValues = Object.fromEntries(
          fields.map(field => [field, updated[field] ?? null])
        );

        await tx.auditLog.create({
          data: {
            action: 'BRANCH_UPDATED',
            entityType: 'Branch',
            entityId: updated.id,
            branchId: updated.id,
            ...branchAuditRequestData(request),
            oldValues,
            newValues
          }
        });

        return {
          kind: 'updated' as const,
          branch: updated
        };
      },
      {
        isolationLevel: 'Serializable'
      }
    );

    if (result.kind === 'not-found') {
      response.status(404).json({ error: 'BRANCH_NOT_FOUND' });
      return;
    }

    response.status(200).json({
      message: 'Branch updated.',
      branch: result.branch
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      response.status(409).json({
        error: 'BRANCH_CODE_ALREADY_EXISTS'
      });
      return;
    }

    if (isTransactionConflictError(error)) {
      response.status(409).json({
        error: 'BRANCH_UPDATE_CONFLICT',
        message: 'The branch changed during this update. Reload it and retry.'
      });
      return;
    }

    throw error;
  }
});
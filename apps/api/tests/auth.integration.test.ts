import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';

import { prisma } from '../src/lib/prisma.js';
import { hashIdentifier, hashPassword } from '../src/modules/auth/auth.service.js';

let apiProcess: ChildProcess | undefined;
let apiOrigin = '';
let serverOutput = '';

async function getFreePort(): Promise<number> {
  const listener = createServer();

  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => resolve());
  });

  const address = listener.address();

  if (!address || typeof address === 'string') {
    throw new Error('Could not allocate an API test port.');
  }

  const port = address.port;

  await new Promise<void>((resolve, reject) => {
    listener.close(error => error ? reject(error) : resolve());
  });

  return port;
}

async function startApi(): Promise<void> {
  const port = await getFreePort();

  apiOrigin = `http://127.0.0.1:${port}/api/v1`;

  apiProcess = spawn(
    process.execPath,
    ['--import', 'tsx', 'src/server.ts'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: String(port),
        CORS_ORIGINS: ''
      },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );

  apiProcess.stdout?.on('data', chunk => {
    serverOutput += chunk.toString();
    serverOutput = serverOutput.slice(-12000);
  });

  apiProcess.stderr?.on('data', chunk => {
    serverOutput += chunk.toString();
    serverOutput = serverOutput.slice(-12000);
  });

  for (let attempt = 0; attempt < 60; attempt++) {
    if (apiProcess.exitCode !== null) {
      throw new Error(`Test API exited unexpectedly:\n${serverOutput}`);
    }

    try {
      const response = await fetch(`${apiOrigin}/health/ready`);

      if (response.ok) {
        return;
      }
    } catch {
      // The server may still be starting.
    }

    await delay(500);
  }

  throw new Error(`Test API startup timed out:\n${serverOutput}`);
}

async function apiRequest(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {}
): Promise<{ response: Response; payload: any }> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const response = await fetch(`${apiOrigin}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined
      ? undefined
      : JSON.stringify(options.body)
  });

  const payload = response.status === 204
    ? null
    : await response.json().catch(() => null);

  return { response, payload };
}

async function createPendingDevice(userId: string, name: string) {
  const installationId = randomUUID();

  const device = await prisma.device.create({
    data: {
      installationIdHash: hashIdentifier(installationId),
      deviceName: name,
      platform: 'ANDROID',
      status: 'PENDING',
      attestation: 'UNSUPPORTED',
      userId
    }
  });

  return {
    id: device.id,
    installationId
  };
}

before(async () => {
  await startApi();
});

after(async () => {
  try {
    if (apiProcess && apiProcess.exitCode === null) {
      const exited = new Promise<void>(resolve => {
        apiProcess!.once('exit', () => resolve());
      });

      apiProcess.kill('SIGTERM');

      await Promise.race([exited, delay(5000)]);

      if (apiProcess.exitCode === null) {
        apiProcess.kill('SIGKILL');
      }
    }
  } finally {
    await prisma.$disconnect();
  }
});

test('CaféNexus authentication, device approval, limits and audit protections', async () => {
  assert.ok(process.env.DATABASE_URL?.includes('cafenexus_test'));
  assert.ok(process.env.BOOTSTRAP_SECRET);
  assert.ok(process.env.JWT_SECRET);

  const health = await apiRequest('/health/ready');
  assert.equal(health.response.status, 200);
  assert.equal(health.payload.database, 'connected');

  const setupBefore = await apiRequest('/auth/setup-status');
  assert.equal(setupBefore.response.status, 200);
  assert.equal(setupBefore.payload.setupRequired, true);

  const unauthenticatedMe = await apiRequest('/auth/me');
  assert.equal(unauthenticatedMe.response.status, 401);

  const unauthenticatedDevices = await apiRequest('/admin/devices');
  assert.equal(unauthenticatedDevices.response.status, 401);

  const installationId = randomUUID();

  const bootstrapBody = {
    email: 'integration-admin@cafenexus.test',
    fullName: 'CaféNexus Integration Admin',
    password: 'Integration-Test-Password-2026!',
    device: {
      installationId,
      deviceName: 'Integration Test Android',
      platform: 'ANDROID'
    }
  };

  const invalidBootstrap = await apiRequest('/auth/bootstrap', {
    method: 'POST',
    headers: {
      'x-bootstrap-secret': 'incorrect-test-secret'
    },
    body: bootstrapBody
  });

  assert.equal(invalidBootstrap.response.status, 403);

  const bootstrap = await apiRequest('/auth/bootstrap', {
    method: 'POST',
    headers: {
      'x-bootstrap-secret': process.env.BOOTSTRAP_SECRET!
    },
    body: bootstrapBody
  });

  const bootstrapDiagnostics = serverOutput
    .replaceAll(process.env.DATABASE_URL ?? '', '[REDACTED_DATABASE_URL]')
    .replaceAll(process.env.JWT_SECRET ?? '', '[REDACTED_JWT_SECRET]')
    .replaceAll(process.env.BOOTSTRAP_SECRET ?? '', '[REDACTED_BOOTSTRAP_SECRET]');

  assert.equal(
    bootstrap.response.status,
    201,
    `Bootstrap failed. HTTP ${bootstrap.response.status}. Response: ${JSON.stringify(bootstrap.payload)}\nAPI diagnostics:\n${bootstrapDiagnostics}`
  );
  assert.equal(bootstrap.payload.user.role, 'SUPER_ADMIN');

  const userId = bootstrap.payload.user.id;
  const firstDeviceId = bootstrap.payload.deviceId;
  const originalAccessToken = bootstrap.payload.accessToken;
  const originalRefreshToken = bootstrap.payload.refreshToken;

  assert.ok(userId);
  assert.ok(firstDeviceId);
  assert.ok(originalAccessToken);
  assert.ok(originalRefreshToken);

  const setupAfter = await apiRequest('/auth/setup-status');
  assert.equal(setupAfter.payload.setupRequired, false);

  const profile = await apiRequest('/auth/me', {
    token: originalAccessToken
  });

  assert.equal(profile.response.status, 200);
  assert.equal(profile.payload.user.id, userId);
  assert.equal(profile.payload.user.role, 'SUPER_ADMIN');

  const adminDeviceList = await apiRequest('/admin/devices', {
    token: originalAccessToken
  });

  assert.equal(adminDeviceList.response.status, 200);
  assert.equal(adminDeviceList.payload.activeDevices, 1);
  assert.equal(adminDeviceList.payload.maximumDevices, 10);

  const initialAudit = await prisma.auditLog.findFirst({
    where: {
      action: 'SUPER_ADMIN_BOOTSTRAPPED',
      entityId: userId
    }
  });

  assert.ok(initialAudit, 'Bootstrap audit record must exist.');

  await assert.rejects(
    prisma.auditLog.update({
      where: { id: initialAudit.id },
      data: { reason: 'Unauthorized test mutation' }
    }),
    /AUDIT_LOG_RECORDS_ARE_IMMUTABLE/
  );

  await assert.rejects(
    prisma.auditLog.delete({
      where: { id: initialAudit.id }
    }),
    /AUDIT_LOG_RECORDS_ARE_IMMUTABLE/
  );

  const rotated = await apiRequest('/auth/refresh', {
    method: 'POST',
    body: { refreshToken: originalRefreshToken }
  });

  assert.equal(rotated.response.status, 200);
  assert.ok(rotated.payload.accessToken);
  assert.ok(rotated.payload.refreshToken);

  const reusedRefresh = await apiRequest('/auth/refresh', {
    method: 'POST',
    body: { refreshToken: originalRefreshToken }
  });

  assert.equal(reusedRefresh.response.status, 401);
  assert.equal(reusedRefresh.payload.error, 'REFRESH_TOKEN_REUSE_DETECTED');

  const refreshAfterRevocation = await apiRequest('/auth/refresh', {
    method: 'POST',
    body: { refreshToken: rotated.payload.refreshToken }
  });

  assert.equal(refreshAfterRevocation.response.status, 401);

  const revokedAccess = await apiRequest('/auth/me', {
    token: originalAccessToken
  });

  assert.equal(revokedAccess.response.status, 401);

  const firstLogin = await apiRequest('/auth/login', {
    method: 'POST',
    body: {
      ...bootstrapBody
    }
  });

  assert.equal(firstLogin.response.status, 200);
  assert.ok(firstLogin.payload.accessToken);

  const logout = await apiRequest('/auth/logout', {
    method: 'POST',
    token: firstLogin.payload.accessToken
  });

  assert.equal(logout.response.status, 204);

  const profileAfterLogout = await apiRequest('/auth/me', {
    token: firstLogin.payload.accessToken
  });

  assert.equal(profileAfterLogout.response.status, 401);

  const adminLogin = await apiRequest('/auth/login', {
    method: 'POST',
    body: bootstrapBody
  });

  assert.equal(adminLogin.response.status, 200);

  const adminToken = adminLogin.payload.accessToken;

  const pendingInstallationId = randomUUID();

  const pendingLogin = await apiRequest('/auth/login', {
    method: 'POST',
    body: {
      email: bootstrapBody.email,
      password: bootstrapBody.password,
      device: {
        installationId: pendingInstallationId,
        deviceName: 'Unapproved Test Device',
        platform: 'ANDROID'
      }
    }
  });

  assert.equal(pendingLogin.response.status, 403);
  assert.equal(pendingLogin.payload.error, 'DEVICE_PENDING_APPROVAL');
  assert.ok(pendingLogin.payload.deviceId);

  const candidateDevices = [{
    id: pendingLogin.payload.deviceId,
    installationId: pendingInstallationId
  }];

  for (let index = 0; index < 8; index++) {
    candidateDevices.push(
      await createPendingDevice(userId, `Approved Test Device ${index + 1}`)
    );
  }

  assert.equal(candidateDevices.length, 9);

  for (const candidate of candidateDevices) {
    const approval = await apiRequest(
      `/admin/devices/${candidate.id}/approve`,
      {
        method: 'POST',
        token: adminToken
      }
    );

    assert.equal(
      approval.response.status,
      200,
      `Device approval failed for ${candidate.id}: ${JSON.stringify(approval.payload)}`
    );
  }

  const atLimit = await apiRequest('/admin/devices?status=ACTIVE', {
    token: adminToken
  });

  assert.equal(atLimit.response.status, 200);
  assert.equal(atLimit.payload.activeDevices, 10);
  assert.equal(atLimit.payload.availableSlots, 0);

  const capacityDevice = await createPendingDevice(
    userId,
    'Device Beyond Global Limit'
  );

  const blockedApproval = await apiRequest(
    `/admin/devices/${capacityDevice.id}/approve`,
    {
      method: 'POST',
      token: adminToken
    }
  );

  assert.equal(blockedApproval.response.status, 409);
  assert.equal(blockedApproval.payload.error, 'GLOBAL_DEVICE_LIMIT_REACHED');

  await assert.rejects(
    prisma.device.create({
      data: {
        installationIdHash: hashIdentifier(randomUUID()),
        deviceName: 'Database Trigger Limit Probe',
        platform: 'ANDROID',
        status: 'ACTIVE',
        attestation: 'UNSUPPORTED',
        userId
      }
    }),
    /GLOBAL_ACTIVE_DEVICE_LIMIT_REACHED/
  );

  const revokedCandidate = candidateDevices[0];

  const revoke = await apiRequest(
    `/admin/devices/${revokedCandidate.id}/revoke`,
    {
      method: 'POST',
      token: adminToken
    }
  );

  assert.equal(revoke.response.status, 200);

  const revokedDeviceLogin = await apiRequest('/auth/login', {
    method: 'POST',
    body: {
      email: bootstrapBody.email,
      password: bootstrapBody.password,
      device: {
        installationId: revokedCandidate.installationId,
        deviceName: 'Revoked Test Device',
        platform: 'ANDROID'
      }
    }
  });

  assert.equal(revokedDeviceLogin.response.status, 403);
  assert.equal(revokedDeviceLogin.payload.error, 'DEVICE_REVOKED');

  const reopenedSlot = await apiRequest(
    `/admin/devices/${capacityDevice.id}/approve`,
    {
      method: 'POST',
      token: adminToken
    }
  );

  assert.equal(reopenedSlot.response.status, 200);

  const finalDeviceList = await apiRequest('/admin/devices?status=ACTIVE', {
    token: adminToken
  });

  assert.equal(finalDeviceList.response.status, 200);
  assert.equal(finalDeviceList.payload.activeDevices, 10);
  assert.equal(finalDeviceList.payload.availableSlots, 0);

  // Verify that non-admin users cannot access device administration.
  const releaseForStaff = await apiRequest(
    `/admin/devices/${candidateDevices[1].id}/revoke`,
    {
      method: 'POST',
      token: adminToken
    }
  );

  assert.equal(releaseForStaff.response.status, 200);

  const staffPassword = 'Staff-Integration-Password-2026!';
  const staffUser = await prisma.user.create({
    data: {
      email: 'integration-staff@cafenexus.test',
      fullName: 'Integration Staff',
      passwordHash: await hashPassword(staffPassword),
      role: 'STAFF',
      status: 'ACTIVE'
    }
  });

  const staffInstallationId = randomUUID();

  await prisma.device.create({
    data: {
      installationIdHash: hashIdentifier(staffInstallationId),
      deviceName: 'Integration Staff Device',
      platform: 'ANDROID',
      status: 'ACTIVE',
      attestation: 'UNSUPPORTED',
      userId: staffUser.id
    }
  });

  const staffLogin = await apiRequest('/auth/login', {
    method: 'POST',
    body: {
      email: staffUser.email,
      password: staffPassword,
      device: {
        installationId: staffInstallationId,
        deviceName: 'Integration Staff Device',
        platform: 'ANDROID'
      }
    }
  });

  assert.equal(staffLogin.response.status, 200);

  const staffToken = staffLogin.payload.accessToken;
  assert.ok(staffToken);

  const staffDeviceList = await apiRequest('/admin/devices', {
    token: staffToken
  });

  assert.equal(staffDeviceList.response.status, 403);
  assert.equal(staffDeviceList.payload.error, 'INSUFFICIENT_PERMISSIONS');

  const staffRevokeAttempt = await apiRequest(
    `/admin/devices/${candidateDevices[2].id}/revoke`,
    {
      method: 'POST',
      token: staffToken
    }
  );

  assert.equal(staffRevokeAttempt.response.status, 403);

  const protectedDevice = await prisma.device.findUnique({
    where: { id: candidateDevices[2].id }
  });

  assert.equal(protectedDevice?.status, 'ACTIVE');

  console.log('PASS: STAFF cannot list or revoke registered devices');

  // Exercise simultaneous approvals against the global ten-device limit.
  const releaseForRace = await apiRequest(
    `/admin/devices/${candidateDevices[2].id}/revoke`,
    {
      method: 'POST',
      token: adminToken
    }
  );

  assert.equal(releaseForRace.response.status, 200);

  const raceCandidates = await Promise.all([
    createPendingDevice(userId, 'Concurrent Approval Candidate A'),
    createPendingDevice(userId, 'Concurrent Approval Candidate B')
  ]);

  const raceResponses = await Promise.all(
    raceCandidates.map(candidate =>
      apiRequest(`/admin/devices/${candidate.id}/approve`, {
        method: 'POST',
        token: adminToken
      })
    )
  );

  const successfulApprovals = raceResponses.filter(
    result => result.response.status === 200
  );

  const rejectedApprovals = raceResponses.filter(
    result => result.response.status === 409
  );

  assert.equal(
    successfulApprovals.length,
    1,
    `Exactly one simultaneous approval must succeed. Results: ${JSON.stringify(
      raceResponses.map(result => ({
        status: result.response.status,
        payload: result.payload
      }))
    )}`
  );

  assert.equal(
    rejectedApprovals.length,
    1,
    `Exactly one simultaneous approval must be rejected with HTTP 409. Results: ${JSON.stringify(
      raceResponses.map(result => ({
        status: result.response.status,
        payload: result.payload
      }))
    )}`
  );

  const raceDeviceStates = await prisma.device.findMany({
    where: {
      id: { in: raceCandidates.map(candidate => candidate.id) }
    },
    select: { id: true, status: true }
  });

  assert.equal(
    raceDeviceStates.filter(device => device.status === 'ACTIVE').length,
    1
  );

  assert.equal(
    raceDeviceStates.filter(device => device.status === 'PENDING').length,
    1
  );

  const raceFinalCount = await prisma.device.count({
    where: { status: 'ACTIVE' }
  });

  assert.equal(raceFinalCount, 10);

  console.log('PASS: Concurrent device approvals preserve the global ten-device limit');
  const unauthenticatedBranches = await apiRequest('/admin/branches');

  assert.equal(unauthenticatedBranches.response.status, 401);

  const anonymousBranchCreate = await apiRequest('/admin/branches', {
    method: 'POST',
    body: { code: 'CNX-ANON', name: 'Anonymous Branch' }
  });
  assert.equal(anonymousBranchCreate.response.status, 401);

  const anonymousBranchUpdate = await apiRequest(
    '/admin/branches/00000000-0000-4000-8000-000000000001',
    { method: 'PATCH', body: { name: 'Anonymous Update' } }
  );
  assert.equal(anonymousBranchUpdate.response.status, 401);

  const staffBranchList = await apiRequest('/admin/branches', {
    token: staffToken
  });

  assert.equal(staffBranchList.response.status, 403);
  assert.equal(staffBranchList.payload.error, 'INSUFFICIENT_PERMISSIONS');

  const staffBranchCreate = await apiRequest('/admin/branches', {
    method: 'POST',
    token: staffToken,
    body: { code: 'CNX-STAFF', name: 'Staff Branch' }
  });
  assert.equal(staffBranchCreate.response.status, 403);

  const staffBranchUpdate = await apiRequest(
    '/admin/branches/00000000-0000-4000-8000-000000000001',
    {
      method: 'PATCH',
      token: staffToken,
      body: { name: 'Staff Update' }
    }
  );
  assert.equal(staffBranchUpdate.response.status, 403);

  const invalidBranchCreate = await apiRequest('/admin/branches', {
    method: 'POST',
    token: adminToken,
    body: {
      code: 'X',
      name: ''
    }
  });

  assert.equal(invalidBranchCreate.response.status, 400);

  const invalidTimezoneCreate = await apiRequest('/admin/branches', {
    method: 'POST',
    token: adminToken,
    body: {
      code: 'CNX-BAD-TZ',
      name: 'Invalid Timezone Branch',
      timezone: 'abc'
    }
  });
  assert.equal(invalidTimezoneCreate.response.status, 400);

  const unknownCreateField = await apiRequest('/admin/branches', {
    method: 'POST',
    token: adminToken,
    body: {
      code: 'CNX-UNKNOWN',
      name: 'Unknown Field Branch',
      statu: 'INACTIVE'
    }
  });
  assert.equal(unknownCreateField.response.status, 400);

  const branchCreate = await apiRequest('/admin/branches', {
    method: 'POST',
    token: adminToken,
    body: {
      code: 'cnx-test-001',
      name: 'Integration Test Branch',
      address: 'Test Address',
      phone: '9876543210',
      timezone: 'Asia/Kolkata'
    }
  });

  assert.equal(
    branchCreate.response.status,
    201,
    `Branch creation failed: ${JSON.stringify(branchCreate.payload)}`
  );

  assert.equal(branchCreate.payload.branch.code, 'CNX-TEST-001');
  assert.equal(branchCreate.payload.branch.status, 'ACTIVE');

  const branchId = branchCreate.payload.branch.id;

  assert.ok(branchId);

  const duplicateBranchCreate = await apiRequest('/admin/branches', {
    method: 'POST',
    token: adminToken,
    body: {
      code: 'CNX-TEST-001',
      name: 'Duplicate Test Branch'
    }
  });

  assert.equal(duplicateBranchCreate.response.status, 409);
  assert.equal(
    duplicateBranchCreate.payload.error,
    'BRANCH_CODE_ALREADY_EXISTS'
  );

  const branchDetail = await apiRequest(`/admin/branches/${branchId}`, {
    token: adminToken
  });

  assert.equal(branchDetail.response.status, 200);
  assert.equal(branchDetail.payload.branch.id, branchId);
  assert.equal(branchDetail.payload.branch._count.users, 0);

  const invalidBranchId = await apiRequest('/admin/branches/not-a-uuid', {
    token: adminToken
  });

  assert.equal(invalidBranchId.response.status, 400);

  const invalidTimezoneUpdate = await apiRequest(`/admin/branches/${branchId}`, {
    method: 'PATCH',
    token: adminToken,
    body: { timezone: 'abc' }
  });
  assert.equal(invalidTimezoneUpdate.response.status, 400);

  const unknownUpdateField = await apiRequest(`/admin/branches/${branchId}`, {
    method: 'PATCH',
    token: adminToken,
    body: {
      name: 'Must Not Be Applied',
      statu: 'INACTIVE'
    }
  });
  assert.equal(unknownUpdateField.response.status, 400);

  const unchangedBranch = await apiRequest(`/admin/branches/${branchId}`, {
    token: adminToken
  });
  assert.equal(unchangedBranch.response.status, 200);
  assert.equal(unchangedBranch.payload.branch.name, 'Integration Test Branch');
  assert.equal(unchangedBranch.payload.branch.status, 'ACTIVE');

  const branchUpdate = await apiRequest(`/admin/branches/${branchId}`, {
    method: 'PATCH',
    token: adminToken,
    body: {
      name: 'Updated Integration Branch',
      status: 'INACTIVE'
    }
  });

  assert.equal(branchUpdate.response.status, 200);
  assert.equal(branchUpdate.payload.branch.name, 'Updated Integration Branch');
  assert.equal(branchUpdate.payload.branch.status, 'INACTIVE');

  const inactiveBranches = await apiRequest('/admin/branches?status=INACTIVE', {
    token: adminToken
  });

  assert.equal(inactiveBranches.response.status, 200);
  assert.ok(
    inactiveBranches.payload.branches.some(
      (branch: { id: string }) => branch.id === branchId
    )
  );

  const activeBranches = await apiRequest('/admin/branches?status=ACTIVE', {
    token: adminToken
  });

  assert.equal(activeBranches.response.status, 200);
  assert.equal(
    activeBranches.payload.branches.some(
      (branch: { id: string }) => branch.id === branchId
    ),
    false
  );

  const invalidBranchUpdate = await apiRequest(`/admin/branches/${branchId}`, {
    method: 'PATCH',
    token: adminToken,
    body: {}
  });

  assert.equal(invalidBranchUpdate.response.status, 400);

  const branchReactivation = await apiRequest(`/admin/branches/${branchId}`, {
    method: 'PATCH',
    token: adminToken,
    body: {
      status: 'ACTIVE'
    }
  });

  assert.equal(branchReactivation.response.status, 200);
  assert.equal(branchReactivation.payload.branch.status, 'ACTIVE');

  const branchAudit = await prisma.auditLog.findMany({
    where: {
      entityType: 'Branch',
      entityId: branchId
    },
    orderBy: { createdAt: 'asc' }
  });

  assert.equal(branchAudit.length, 3);
  assert.equal(branchAudit[0].action, 'BRANCH_CREATED');
  assert.equal(branchAudit[1].action, 'BRANCH_UPDATED');
  assert.equal(branchAudit[2].action, 'BRANCH_UPDATED');

  const createdAuditValues = branchAudit[0].newValues as unknown as Record<string, unknown>;
  assert.equal(createdAuditValues.code, 'CNX-TEST-001');
  assert.equal(createdAuditValues.name, 'Integration Test Branch');
  assert.equal(createdAuditValues.status, 'ACTIVE');

  const updateOldValues = branchAudit[1].oldValues as unknown as Record<string, unknown>;
  const updateNewValues = branchAudit[1].newValues as unknown as Record<string, unknown>;
  assert.equal(updateOldValues.name, 'Integration Test Branch');
  assert.equal(updateOldValues.status, 'ACTIVE');
  assert.equal(updateNewValues.name, 'Updated Integration Branch');
  assert.equal(updateNewValues.status, 'INACTIVE');

  const reactivationOldValues = branchAudit[2].oldValues as unknown as Record<string, unknown>;
  const reactivationNewValues = branchAudit[2].newValues as unknown as Record<string, unknown>;
  assert.equal(reactivationOldValues.status, 'INACTIVE');
  assert.equal(reactivationNewValues.status, 'ACTIVE');

  const paginatedBranches = await apiRequest('/admin/branches?page=1&pageSize=1', {
    token: adminToken
  });
  assert.equal(paginatedBranches.response.status, 200);
  assert.equal(paginatedBranches.payload.page, 1);
  assert.equal(paginatedBranches.payload.pageSize, 1);
  assert.ok(paginatedBranches.payload.branches.length <= 1);
  assert.ok(paginatedBranches.payload.totalCount >= 1);

  const invalidPagination = await apiRequest('/admin/branches?pageSize=101', {
    token: adminToken
  });
  assert.equal(invalidPagination.response.status, 400);

  const concurrentBranchUpdates = await Promise.all([
    apiRequest(`/admin/branches/${branchId}`, {
      method: 'PATCH',
      token: adminToken,
      body: { name: 'Concurrent Branch Update A' }
    }),
    apiRequest(`/admin/branches/${branchId}`, {
      method: 'PATCH',
      token: adminToken,
      body: { name: 'Concurrent Branch Update B' }
    })
  ]);

  const concurrentStatuses = concurrentBranchUpdates.map(item => item.response.status);

  assert.ok(
    concurrentStatuses.every(status => status === 200 || status === 409),
    `Unexpected concurrent update responses: ${concurrentStatuses.join(', ')}`
  );
  assert.ok(
    concurrentStatuses.includes(200),
    `At least one concurrent update should succeed: ${concurrentStatuses.join(', ')}`
  );

  for (const item of concurrentBranchUpdates) {
    if (item.response.status === 409) {
      assert.equal(item.payload.error, 'BRANCH_UPDATE_CONFLICT');
    }
  }

  console.log('PASS: Branch routes reject unauthenticated and non-admin requests');
  console.log('PASS: Invalid IANA time zones and unknown body fields rejected');
  console.log('PASS: Duplicate branch code returns HTTP 409');
  console.log('PASS: Branch audit records contain correct old and new values');
  console.log('PASS: Branch-list pagination and bounds');
  console.log(`PASS: Concurrent branch update responses: ${concurrentStatuses.join(', ')}`);

  console.log('PASS: Super Admin branch creation and duplicate-code protection');
  console.log('PASS: Branch detail, validation and status filtering');
  console.log('PASS: Branch update, deactivation and reactivation');
  console.log('PASS: Branch audit logging and role authorization');
  const finalSetup = await apiRequest('/auth/setup-status');
  assert.equal(finalSetup.payload.setupRequired, false);

  console.log('PASS: API readiness and setup status');
  console.log('PASS: Unauthenticated route protection');
  console.log('PASS: Bootstrap secret validation and one-time bootstrap');
  console.log('PASS: Super Admin profile and administration access');
  console.log('PASS: Audit-log update and deletion protection');
  console.log('PASS: Refresh-token rotation and reuse revocation');
  console.log('PASS: Login and logout session invalidation');
  console.log('PASS: New-device pending approval workflow');
  console.log('PASS: Nine device approvals within the global limit');
  console.log('PASS: Eleventh active device rejected by API');
  console.log('PASS: Eleventh active device rejected by PostgreSQL trigger');
  console.log('PASS: Device revocation and slot reuse');
});
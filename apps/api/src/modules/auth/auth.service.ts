import crypto from 'node:crypto';
import argon2 from 'argon2';
import { env } from '../../config/env.js';
import { getPool, withTransaction } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { toMysqlUtc, toUtcDate } from '../../lib/time.js';
import { signAccessToken, type UserRole } from '../../middleware/auth.js';

/**
 * Normalizes phone inputs into a consistent E.164-compatible string.
 * 10-digit Indian mobile numbers starting with 6-9 normalize to +91XXXXXXXXXX.
 */
export function normalizePhoneNumber(rawPhone: string): string {
  const trimmed = rawPhone.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');

  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    return `+91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('0') && /^[6-9]\d{9}$/.test(digits.slice(1))) {
    return `+91${digits.slice(1)}`;
  }
  if (hasPlus && digits.length >= 10 && digits.length <= 15) {
    return `+${digits}`;
  }
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]\d{9}$/.test(digits.slice(2))) {
    return `+${digits}`;
  }

  throw new AppError(
    400,
    'INVALID_PHONE',
    'Enter a valid 10-digit mobile number or international format (e.g. +91 98200 12345).',
  );
}

export interface PublicUser {
  id: number;
  email: string;
  role: UserRole;
  fullName: string;
  phone: string | null;
  doctorId: number | null;
}

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  user: PublicUser;
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export function hashRefreshToken(rawToken: string): string {
  return crypto.createHmac('sha256', env.REFRESH_TOKEN_SECRET).update(rawToken).digest('hex');
}

export function hashInvitationToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function getRefreshExpiresAt(): Date {
  return new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
}

interface UserRow {
  id: number | string;
  email: string;
  password_hash: string;
  role: UserRole;
  full_name: string;
  phone: string | null;
  is_active: number;
  doctor_id: number | string | null;
}

function mapUserRow(row: UserRow): PublicUser {
  return {
    id: Number(row.id),
    email: row.email,
    role: row.role,
    fullName: row.full_name,
    phone: row.phone,
    doctorId: row.doctor_id ? Number(row.doctor_id) : null,
  };
}

export async function registerPatient(input: {
  email: string;
  password: string;
  fullName: string;
  phone: string;
}): Promise<AuthResult> {
  const email = input.email.trim().toLowerCase();
  const normalizedPhone = normalizePhoneNumber(input.phone);
  const passwordHash = await hashPassword(input.password);
  const rawRefresh = generateOpaqueToken();
  const refreshHash = hashRefreshToken(rawRefresh);
  const refreshExpires = getRefreshExpiresAt();

  return withTransaction(async (client) => {
    const { rows: existing } = await client.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1 LIMIT 1',
      [email],
    );
    if (existing.length > 0) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }

    const { rows: userRows } = await client.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, role, full_name, phone, is_active)
       VALUES ($1, $2, 'PATIENT', $3, $4, 1)
       RETURNING id`,
      [email, passwordHash, input.fullName.trim(), normalizedPhone],
    );

    const userId = Number(userRows[0]!.id);
    const { rows: sessionRows } = await client.query<{ id: string }>(
      `INSERT INTO refresh_sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [userId, refreshHash, toMysqlUtc(refreshExpires)],
    );
    const sessionId = Number(sessionRows[0]!.id);

    const user: PublicUser = {
      id: userId,
      email,
      role: 'PATIENT',
      fullName: input.fullName.trim(),
      phone: normalizedPhone,
      doctorId: null,
    };

    const accessToken = signAccessToken({ userId, role: 'PATIENT', doctorId: null, sessionId });
    return { accessToken, refreshToken: rawRefresh, user };
  });
}

// Constant-time Argon2id fallback hash used when an unknown email attempts login
const DUMMY_ARGON2_HASH =
  '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHRmb3J0aW1pbmdwcm90ZWN0aW9u$f7qJ2pS9x0J8K1Y9fQ8lP9X8jQ1Y0xK2w8yP9Q0X1Y2';

export async function loginUser(input: {
  email: string;
  password: string;
}): Promise<AuthResult> {
  const email = input.email.trim().toLowerCase();
  const pool = getPool();

  const { rows } = await pool.query<UserRow>(
    `SELECT u.id, u.email, u.password_hash, u.role, u.full_name, u.phone, u.is_active,
            dp.id AS doctor_id
     FROM users u
     LEFT JOIN doctor_profiles dp ON dp.user_id = u.id
     WHERE u.email = $1
     LIMIT 1`,
    [email],
  );

  const row = rows[0];
  const valid = await verifyPassword(row?.password_hash ?? DUMMY_ARGON2_HASH, input.password);
  if (!row || !valid || !row.is_active) {
    logger.warn('Failed login attempt', { userId: row ? Number(row.id) : null });
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const user = mapUserRow(row);
  const rawRefresh = generateOpaqueToken();
  const refreshHash = hashRefreshToken(rawRefresh);
  const refreshExpires = getRefreshExpiresAt();

  const { rows: sessionRows } = await pool.query<{ id: string }>(
    `INSERT INTO refresh_sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, $3)
     RETURNING id`,
    [user.id, refreshHash, toMysqlUtc(refreshExpires)],
  );
  const sessionId = Number(sessionRows[0]!.id);

  if (user.role === 'ADMIN') {
    logger.info('Admin login succeeded', { userId: user.id, sessionId });
  }

  const accessToken = signAccessToken({
    userId: user.id,
    role: user.role,
    doctorId: user.doctorId,
    sessionId,
  });

  return { accessToken, refreshToken: rawRefresh, user };
}

interface RefreshRow {
  id: number | string;
  user_id: number | string;
  expires_at: Date | string;
  revoked_at: Date | string | null;
}

export async function refreshAuthSession(rawRefreshToken: string): Promise<AuthResult> {
  const tokenHash = hashRefreshToken(rawRefreshToken);

  const outcome = await withTransaction(async (client) => {
    const { rows } = await client.query<RefreshRow>(
      `SELECT id, user_id, expires_at, revoked_at
       FROM refresh_sessions
       WHERE token_hash = $1
       LIMIT 1
       FOR UPDATE`,
      [tokenHash],
    );

    const session = rows[0];
    if (!session) {
      return { kind: 'INVALID' as const };
    }

    if (session.revoked_at !== null) {
      // Reuse of a rotated/revoked token: commit revocation of all active sessions for this user
      await client.query(
        'UPDATE refresh_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
        [session.user_id],
      );
      logger.warn('Refresh token reuse detected; revoked all sessions', {
        userId: Number(session.user_id),
      });
      return { kind: 'REUSED' as const };
    }

    if (toUtcDate(session.expires_at).getTime() <= Date.now()) {
      await client.query('UPDATE refresh_sessions SET revoked_at = NOW() WHERE id = $1', [session.id]);
      return { kind: 'EXPIRED' as const };
    }

    const { rows: userRows } = await client.query<UserRow>(
      `SELECT u.id, u.email, u.password_hash, u.role, u.full_name, u.phone, u.is_active,
              dp.id AS doctor_id
       FROM users u
       LEFT JOIN doctor_profiles dp ON dp.user_id = u.id
       WHERE u.id = $1
       LIMIT 1`,
      [session.user_id],
    );

    const userRow = userRows[0];
    if (!userRow || !userRow.is_active) {
      return { kind: 'UNAVAILABLE' as const };
    }

    const nextRawRefresh = generateOpaqueToken();
    const nextHash = hashRefreshToken(nextRawRefresh);
    const nextExpires = getRefreshExpiresAt();

    const { rows: insertRows } = await client.query<{ id: string }>(
      `INSERT INTO refresh_sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [userRow.id, nextHash, toMysqlUtc(nextExpires)],
    );
    const nextSessionId = Number(insertRows[0]!.id);

    await client.query(
      `UPDATE refresh_sessions
       SET revoked_at = NOW(), replaced_by_session_id = $1
       WHERE id = $2`,
      [nextSessionId, session.id],
    );

    const user = mapUserRow(userRow);
    const accessToken = signAccessToken({
      userId: user.id,
      role: user.role,
      doctorId: user.doctorId,
      sessionId: nextSessionId,
    });

    return { kind: 'OK' as const, result: { accessToken, refreshToken: nextRawRefresh, user } };
  });

  if (outcome.kind === 'INVALID') {
    throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Session is invalid or expired');
  }
  if (outcome.kind === 'REUSED') {
    throw new AppError(401, 'REFRESH_TOKEN_REUSED', 'Session has been revoked');
  }
  if (outcome.kind === 'EXPIRED') {
    throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Session has expired');
  }
  if (outcome.kind === 'UNAVAILABLE') {
    throw new AppError(401, 'UNAUTHORIZED', 'Account is unavailable');
  }
  return outcome.result;
}

export async function logoutSession(rawRefreshToken: string | undefined): Promise<void> {
  if (!rawRefreshToken) return;
  const tokenHash = hashRefreshToken(rawRefreshToken);
  const pool = getPool();
  await pool.query(
    'UPDATE refresh_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL',
    [tokenHash],
  );
}

export async function getUserProfile(userId: number): Promise<PublicUser> {
  const pool = getPool();
  const { rows } = await pool.query<UserRow>(
    `SELECT u.id, u.email, u.password_hash, u.role, u.full_name, u.phone, u.is_active,
            dp.id AS doctor_id
     FROM users u
     LEFT JOIN doctor_profiles dp ON dp.user_id = u.id
     WHERE u.id = $1 AND u.is_active = 1
     LIMIT 1`,
    [userId],
  );
  const row = rows[0];
  if (!row) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }
  return mapUserRow(row);
}

interface InvitationRow {
  id: number | string;
  email: string;
  full_name: string;
  specialty_id: number | string;
  specialty_name: string;
  qualification: string;
  consultation_room: string;
  expires_at: Date | string;
  accepted_at: Date | string | null;
  revoked_at: Date | string | null;
}

export async function validateDoctorInvitation(rawToken: string) {
  const tokenHash = hashInvitationToken(rawToken);
  const pool = getPool();

  const { rows } = await pool.query<InvitationRow>(
    `SELECT di.id, di.email, di.full_name, di.specialty_id, s.name AS specialty_name,
            di.qualification, di.consultation_room, di.expires_at, di.accepted_at, di.revoked_at
     FROM doctor_invitations di
     JOIN specialties s ON s.id = di.specialty_id
     WHERE di.token_hash = $1
     LIMIT 1`,
    [tokenHash],
  );

  const inv = rows[0];
  if (!inv) {
    throw new AppError(404, 'INVITATION_INVALID', 'Invitation link is invalid');
  }
  if (inv.revoked_at !== null) {
    throw new AppError(410, 'INVITATION_REVOKED', 'This invitation has been revoked');
  }
  if (inv.accepted_at !== null) {
    throw new AppError(409, 'INVITATION_ACCEPTED', 'This invitation has already been accepted');
  }
  if (toUtcDate(inv.expires_at).getTime() <= Date.now()) {
    throw new AppError(410, 'INVITATION_EXPIRED', 'This invitation has expired');
  }

  return {
    email: inv.email,
    fullName: inv.full_name,
    specialtyName: inv.specialty_name,
    qualification: inv.qualification,
    consultationRoom: inv.consultation_room,
    expiresAt: toUtcDate(inv.expires_at).toISOString(),
  };
}

export async function acceptDoctorInvitation(input: {
  token: string;
  password: string;
  phone?: string;
  bio?: string;
}): Promise<AuthResult> {
  const tokenHash = hashInvitationToken(input.token);
  const passwordHash = await hashPassword(input.password);
  const rawRefresh = generateOpaqueToken();
  const refreshHash = hashRefreshToken(rawRefresh);
  const refreshExpires = getRefreshExpiresAt();

  return withTransaction(async (client) => {
    const { rows } = await client.query<InvitationRow>(
      `SELECT di.id, di.email, di.full_name, di.specialty_id, s.name AS specialty_name,
              di.qualification, di.consultation_room, di.expires_at, di.accepted_at, di.revoked_at
       FROM doctor_invitations di
       JOIN specialties s ON s.id = di.specialty_id
       WHERE di.token_hash = $1
       LIMIT 1
       FOR UPDATE OF di`,
      [tokenHash],
    );

    const inv = rows[0];
    if (!inv) {
      throw new AppError(404, 'INVITATION_INVALID', 'Invitation link is invalid');
    }
    if (inv.revoked_at !== null) {
      throw new AppError(410, 'INVITATION_REVOKED', 'This invitation has been revoked');
    }
    if (inv.accepted_at !== null) {
      throw new AppError(409, 'INVITATION_ACCEPTED', 'This invitation has already been accepted');
    }
    if (toUtcDate(inv.expires_at).getTime() <= Date.now()) {
      throw new AppError(410, 'INVITATION_EXPIRED', 'This invitation has expired');
    }

    const email = inv.email.toLowerCase();
    const { rows: existingUsers } = await client.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1 LIMIT 1',
      [email],
    );
    if (existingUsers.length > 0) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }

    const { rows: userRows } = await client.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, role, full_name, phone, is_active)
       VALUES ($1, $2, 'DOCTOR', $3, $4, 1)
       RETURNING id`,
      [email, passwordHash, inv.full_name, input.phone?.trim() || null],
    );
    const userId = Number(userRows[0]!.id);

    const { rows: docRows } = await client.query<{ id: string }>(
      `INSERT INTO doctor_profiles (user_id, specialty_id, qualification, consultation_room, bio, is_bookable)
       VALUES ($1, $2, $3, $4, $5, 1)
       RETURNING id`,
      [userId, inv.specialty_id, inv.qualification, inv.consultation_room, input.bio?.trim() || null],
    );
    const doctorId = Number(docRows[0]!.id);

    await client.query(
      'UPDATE doctor_invitations SET accepted_at = NOW() WHERE id = $1',
      [inv.id],
    );

    const { rows: sessionRows } = await client.query<{ id: string }>(
      `INSERT INTO refresh_sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [userId, refreshHash, toMysqlUtc(refreshExpires)],
    );

    const user: PublicUser = {
      id: userId,
      email,
      role: 'DOCTOR',
      fullName: inv.full_name,
      phone: input.phone?.trim() || null,
      doctorId,
    };

    const accessToken = signAccessToken({
      userId,
      role: 'DOCTOR',
      doctorId,
      sessionId: Number(sessionRows[0]!.id),
    });
    return { accessToken, refreshToken: rawRefresh, user };
  });
}

import crypto from 'node:crypto';
import argon2 from 'argon2';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { env } from '../../config/env.js';
import { getPool, withTransaction } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { toMysqlUtc, toUtcDate } from '../../lib/time.js';
import { signAccessToken, type UserRole } from '../../middleware/auth.js';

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

interface UserRow extends RowDataPacket {
  id: number;
  email: string;
  password_hash: string;
  role: UserRole;
  full_name: string;
  phone: string | null;
  is_active: number;
  doctor_id: number | null;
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
  phone?: string;
}): Promise<AuthResult> {
  const email = input.email.trim().toLowerCase();
  const passwordHash = await hashPassword(input.password);
  const rawRefresh = generateOpaqueToken();
  const refreshHash = hashRefreshToken(rawRefresh);
  const refreshExpires = getRefreshExpiresAt();

  return withTransaction(async (conn) => {
    const [existing] = await conn.query<RowDataPacket[]>(
      'SELECT id FROM users WHERE email = ? LIMIT 1',
      [email],
    );
    if (existing.length > 0) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }

    const [insertRes] = await conn.query<ResultSetHeader>(
      `INSERT INTO users (email, password_hash, role, full_name, phone, is_active)
       VALUES (?, ?, 'PATIENT', ?, ?, 1)`,
      [email, passwordHash, input.fullName.trim(), input.phone?.trim() || null],
    );

    const userId = Number(insertRes.insertId);
    const [sessionRes] = await conn.query<ResultSetHeader>(
      `INSERT INTO refresh_sessions (user_id, token_hash, expires_at)
       VALUES (?, ?, ?)`,
      [userId, refreshHash, toMysqlUtc(refreshExpires)],
    );
    const sessionId = Number(sessionRes.insertId);

    const user: PublicUser = {
      id: userId,
      email,
      role: 'PATIENT',
      fullName: input.fullName.trim(),
      phone: input.phone?.trim() || null,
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

  const [rows] = await pool.query<UserRow[]>(
    `SELECT u.id, u.email, u.password_hash, u.role, u.full_name, u.phone, u.is_active,
            dp.id AS doctor_id
     FROM users u
     LEFT JOIN doctor_profiles dp ON dp.user_id = u.id
     WHERE u.email = ?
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

  const [sessionRes] = await pool.query<ResultSetHeader>(
    `INSERT INTO refresh_sessions (user_id, token_hash, expires_at)
     VALUES (?, ?, ?)`,
    [user.id, refreshHash, toMysqlUtc(refreshExpires)],
  );
  const sessionId = Number(sessionRes.insertId);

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

interface RefreshRow extends RowDataPacket {
  id: number;
  user_id: number;
  expires_at: Date | string;
  revoked_at: Date | string | null;
}

export async function refreshAuthSession(rawRefreshToken: string): Promise<AuthResult> {
  const tokenHash = hashRefreshToken(rawRefreshToken);

  const outcome = await withTransaction(async (conn) => {
    const [rows] = await conn.query<RefreshRow[]>(
      `SELECT id, user_id, expires_at, revoked_at
       FROM refresh_sessions
       WHERE token_hash = ?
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
      await conn.query(
        'UPDATE refresh_sessions SET revoked_at = NOW(3) WHERE user_id = ? AND revoked_at IS NULL',
        [session.user_id],
      );
      logger.warn('Refresh token reuse detected; revoked all sessions', {
        userId: Number(session.user_id),
      });
      return { kind: 'REUSED' as const };
    }

    if (toUtcDate(session.expires_at).getTime() <= Date.now()) {
      await conn.query('UPDATE refresh_sessions SET revoked_at = NOW(3) WHERE id = ?', [session.id]);
      return { kind: 'EXPIRED' as const };
    }

    const [userRows] = await conn.query<UserRow[]>(
      `SELECT u.id, u.email, u.password_hash, u.role, u.full_name, u.phone, u.is_active,
              dp.id AS doctor_id
       FROM users u
       LEFT JOIN doctor_profiles dp ON dp.user_id = u.id
       WHERE u.id = ?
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

    const [insertRes] = await conn.query<ResultSetHeader>(
      `INSERT INTO refresh_sessions (user_id, token_hash, expires_at)
       VALUES (?, ?, ?)`,
      [userRow.id, nextHash, toMysqlUtc(nextExpires)],
    );

    await conn.query(
      `UPDATE refresh_sessions
       SET revoked_at = NOW(3), replaced_by_session_id = ?
       WHERE id = ?`,
      [insertRes.insertId, session.id],
    );

    const user = mapUserRow(userRow);
    const accessToken = signAccessToken({
      userId: user.id,
      role: user.role,
      doctorId: user.doctorId,
      sessionId: Number(insertRes.insertId),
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
    'UPDATE refresh_sessions SET revoked_at = NOW(3) WHERE token_hash = ? AND revoked_at IS NULL',
    [tokenHash],
  );
}

export async function getUserProfile(userId: number): Promise<PublicUser> {
  const pool = getPool();
  const [rows] = await pool.query<UserRow[]>(
    `SELECT u.id, u.email, u.password_hash, u.role, u.full_name, u.phone, u.is_active,
            dp.id AS doctor_id
     FROM users u
     LEFT JOIN doctor_profiles dp ON dp.user_id = u.id
     WHERE u.id = ? AND u.is_active = 1
     LIMIT 1`,
    [userId],
  );
  const row = rows[0];
  if (!row) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }
  return mapUserRow(row);
}

interface InvitationRow extends RowDataPacket {
  id: number;
  email: string;
  full_name: string;
  specialty_id: number;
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

  const [rows] = await pool.query<InvitationRow[]>(
    `SELECT di.id, di.email, di.full_name, di.specialty_id, s.name AS specialty_name,
            di.qualification, di.consultation_room, di.expires_at, di.accepted_at, di.revoked_at
     FROM doctor_invitations di
     JOIN specialties s ON s.id = di.specialty_id
     WHERE di.token_hash = ?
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

  return withTransaction(async (conn) => {
    const [rows] = await conn.query<InvitationRow[]>(
      `SELECT di.id, di.email, di.full_name, di.specialty_id, s.name AS specialty_name,
              di.qualification, di.consultation_room, di.expires_at, di.accepted_at, di.revoked_at
       FROM doctor_invitations di
       JOIN specialties s ON s.id = di.specialty_id
       WHERE di.token_hash = ?
       LIMIT 1
       FOR UPDATE`,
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
    const [existingUsers] = await conn.query<RowDataPacket[]>(
      'SELECT id FROM users WHERE email = ? LIMIT 1',
      [email],
    );
    if (existingUsers.length > 0) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }

    const [userRes] = await conn.query<ResultSetHeader>(
      `INSERT INTO users (email, password_hash, role, full_name, phone, is_active)
       VALUES (?, ?, 'DOCTOR', ?, ?, 1)`,
      [email, passwordHash, inv.full_name, input.phone?.trim() || null],
    );
    const userId = Number(userRes.insertId);

    const [docRes] = await conn.query<ResultSetHeader>(
      `INSERT INTO doctor_profiles (user_id, specialty_id, qualification, consultation_room, bio, is_bookable)
       VALUES (?, ?, ?, ?, ?, 1)`,
      [userId, inv.specialty_id, inv.qualification, inv.consultation_room, input.bio?.trim() || null],
    );
    const doctorId = Number(docRes.insertId);

    await conn.query(
      'UPDATE doctor_invitations SET accepted_at = NOW(3) WHERE id = ?',
      [inv.id],
    );

    const [sessionRes] = await conn.query<ResultSetHeader>(
      `INSERT INTO refresh_sessions (user_id, token_hash, expires_at)
       VALUES (?, ?, ?)`,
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
      sessionId: Number(sessionRes.insertId),
    });
    return { accessToken, refreshToken: rawRefresh, user };
  });
}

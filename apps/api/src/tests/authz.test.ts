import crypto from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { env, loadEnv } from '../config/env.js';
import { ensureSchemaInitialized, runMigrations } from '../db/migrate.js';
import { buildPgPoolConfig, closePool, createPool, getPool } from '../db/pool.js';
import { runSeed } from '../db/seed.js';
import { errorHandler } from '../middleware/errorHandler.js';
import { vercelApiHandler, vercelCronHandler } from '../vercelHandler.js';

const app = createApp();

async function loginAs(email: string, password: string) {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  const cookies = (res.headers['set-cookie'] as unknown as string[]) ?? [];
  return { token: res.body.accessToken as string, cookies, user: res.body.user };
}

function makeTestPhone(): string {
  return `+9197${String(crypto.randomInt(10000000, 99999999))}`;
}

async function registerPatient(input: {
  email: string;
  password: string;
  fullName: string;
  phone: string;
}) {
  return request(app).post('/api/v1/auth/register').send(input);
}

describe('MediBook authorization, ownership, and session matrix', () => {
  const runId = crypto.randomUUID().slice(0, 8);
  const p1Email = `authz.p1.${runId}@medibook.local`;
  const p2Email = `authz.p2.${runId}@medibook.local`;
  const doc1Email = `authz.d1.${runId}@medibook.local`;
  const doc2Email = `authz.d2.${runId}@medibook.local`;
  const createdUserEmails = [p1Email, p2Email, doc1Email, doc2Email];
  const createdPhones: string[] = [];

  let adminToken = '';
  let p1Token = '';
  let p2Token = '';
  let doc1Token = '';
  let doc2Token = '';
  let doc1Id = 0;
  let doc2Id = 0;
  let doc1ExceptionId = 0;
  let p1ApptId = 0;
  let doc1Slot2Id = 0;
  let doc1Slot3Id = 0;

  beforeAll(async () => {
    await runMigrations();
    await runSeed();

    const pool = getPool();
    const adminAuth = await loginAs('admin@medibook.local', 'AdminPassword123!');
    adminToken = adminAuth.token;

    const p1Phone = makeTestPhone();
    const p2Phone = makeTestPhone();
    createdPhones.push(p1Phone, p2Phone);

    const p1Res = await registerPatient({
      email: p1Email,
      password: 'TestPassword123!',
      fullName: 'Authz Patient One',
      phone: p1Phone,
    });
    expect(p1Res.status).toBe(201);
    expect(p1Res.body.user.role).toBe('PATIENT');
    p1Token = p1Res.body.accessToken as string;

    const p2Res = await registerPatient({
      email: p2Email,
      password: 'TestPassword123!',
      fullName: 'Authz Patient Two',
      phone: p2Phone,
    });
    expect(p2Res.status).toBe(201);
    p2Token = p2Res.body.accessToken as string;

    const specRes = await request(app).get('/api/v1/doctors/specialties');
    const specialtyId = specRes.body.specialties[0].id as number;

    const createDoc = async (email: string, name: string) => {
      const invRes = await request(app)
        .post('/api/v1/admin/doctors/invite')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          email,
          fullName: name,
          specialtyId,
          qualification: 'MBBS',
          consultationRoom: 'Room 501',
        });
      expect(invRes.status).toBe(201);

      const { rows: outbox } = await pool.query<{ payload_json: string | { inviteUrl: string } }>(
        'SELECT payload_json FROM email_outbox WHERE recipient_email = $1 ORDER BY id DESC LIMIT 1',
        [email],
      );
      const raw = outbox[0]!.payload_json;
      const payload = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const inviteToken = new URL(payload.inviteUrl).searchParams.get('token')!;

      const acc = await request(app)
        .post('/api/v1/auth/invitations/accept')
        .send({ token: inviteToken, password: 'TestPassword123!' });
      expect(acc.status).toBe(201);
      expect(acc.body.user.role).toBe('DOCTOR');

      const docToken = acc.body.accessToken as string;
      const docId = acc.body.user.doctorId as number;

      const weekly = await request(app)
        .put('/api/v1/availability/me/weekly')
        .set('Authorization', `Bearer ${docToken}`)
        .send({
          windows: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
            dayOfWeek,
            startLocalTime: '09:00',
            endLocalTime: '17:00',
          })),
        });
      expect(weekly.status).toBe(200);
      return { token: docToken, doctorId: docId };
    };

    const d1 = await createDoc(doc1Email, `Dr. Authz One ${runId}`);
    doc1Token = d1.token;
    doc1Id = d1.doctorId;

    const d2 = await createDoc(doc2Email, `Dr. Authz Two ${runId}`);
    doc2Token = d2.token;
    doc2Id = d2.doctorId;

    // Create an availability exception for doc1 on day +20 so doc1 still has open slots earlier
    const futureLeaveDate = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const exRes = await request(app)
      .post('/api/v1/availability/me/exceptions')
      .set('Authorization', `Bearer ${doc1Token}`)
      .send({ exceptionDate: futureLeaveDate, isAvailable: false, reason: 'Leave' });
    expect(exRes.status).toBe(201);

    const schedRes = await request(app)
      .get('/api/v1/availability/me')
      .set('Authorization', `Bearer ${doc1Token}`);
    expect(schedRes.status).toBe(200);
    doc1ExceptionId = schedRes.body.exceptions[0].id as number;

    // Book 1 appointment for patient 1 with doc1
    const slotsRes = await request(app).get(`/api/v1/doctors/${doc1Id}/slots`);
    expect(slotsRes.status).toBe(200);
    const s1 = slotsRes.body.slots[0].id as number;
    doc1Slot2Id = slotsRes.body.slots[1].id as number;
    doc1Slot3Id = slotsRes.body.slots[2].id as number;

    const bookRes = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${p1Token}`)
      .set('Idempotency-Key', `authz-init-${runId}`)
      .send({ slotId: s1, reason: 'Private patient note' });
    expect(bookRes.status).toBe(201);
    p1ApptId = bookRes.body.appointment.id as number;
  }, 30_000);

  afterAll(async () => {
    const pool = getPool();
    await pool.query(
      `UPDATE appointment_slots sl
       SET active_appointment_id = NULL
       FROM doctor_profiles dp
       JOIN users u ON u.id = dp.user_id
       WHERE dp.id = sl.doctor_id
         AND u.email = ANY($1::text[])`,
      [createdUserEmails],
    );
    await pool.query(
      `DELETE FROM appointment_events ae
       USING appointments a, users u
       WHERE a.id = ae.appointment_id
         AND u.id = a.patient_id
         AND u.email = ANY($1::text[])`,
      [createdUserEmails],
    );
    await pool.query(
      `DELETE FROM booking_requests br
       USING users u
       WHERE u.id = br.patient_id
         AND u.email = ANY($1::text[])`,
      [createdUserEmails],
    );
    await pool.query(
      `DELETE FROM appointments a
       USING users u
       WHERE u.id = a.patient_id
         AND u.email = ANY($1::text[])`,
      [createdUserEmails],
    );
    await pool.query('DELETE FROM email_outbox WHERE recipient_email = ANY($1::text[])', [createdUserEmails]);
    await pool.query('DELETE FROM doctor_invitations WHERE email = ANY($1::text[])', [createdUserEmails]);
    await pool.query('DELETE FROM phone_otp_challenges WHERE phone = ANY($1::text[])', [createdPhones]);
    await pool.query('DELETE FROM users WHERE email = ANY($1::text[])', [createdUserEmails]);
    await closePool();
  });

  it('denies signed-out users across all private routes and omits userId on public doctor routes', async () => {
    const privateGets = [
      '/api/v1/auth/me',
      '/api/v1/appointments/mine',
      '/api/v1/appointments/doctor/agenda',
      '/api/v1/availability/me',
      '/api/v1/admin/doctors',
      '/api/v1/admin/appointments',
    ];
    for (const path of privateGets) {
      const r = await request(app).get(path);
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('UNAUTHORIZED');
    }

    const privateWrites = [
      request(app).post('/api/v1/appointments').send({ slotId: doc1Slot2Id }),
      request(app).post(`/api/v1/appointments/${p1ApptId}/reschedule`).send({ newSlotId: doc1Slot2Id }),
      request(app).post(`/api/v1/appointments/${p1ApptId}/cancel`).send({}),
      request(app).post(`/api/v1/appointments/${p1ApptId}/outcome`).send({ outcome: 'COMPLETED' }),
      request(app).put('/api/v1/availability/me/weekly').send({ windows: [] }),
      request(app).post('/api/v1/availability/me/exceptions').send({ exceptionDate: '2026-12-20', isAvailable: false }),
      request(app).delete(`/api/v1/availability/me/exceptions/${doc1ExceptionId}`),
      request(app).post('/api/v1/admin/doctors/invite').send({ email: 'x@example.com', fullName: 'X', specialtyId: 1 }),
      request(app).patch(`/api/v1/admin/doctors/${doc1Id}`).send({ isBookable: false }),
      request(app).post(`/api/v1/admin/appointments/${p1ApptId}/cancel`).send({}),
    ];
    for (const res of await Promise.all(privateWrites)) {
      expect(res.status).toBe(401);
    }

    // Public endpoints work and do not leak users.id
    const docsRes = await request(app).get('/api/v1/doctors');
    expect(docsRes.status).toBe(200);
    expect(docsRes.body.doctors[0].userId).toBeUndefined();

    const docRes = await request(app).get(`/api/v1/doctors/${doc1Id}`);
    expect(docRes.status).toBe(200);
    expect(docRes.body.doctor.userId).toBeUndefined();

    // Invalid calendar date rejected
    const badDateRes = await request(app).get(`/api/v1/doctors/${doc1Id}/slots?date=2026-02-31`);
    expect(badDateRes.status).toBe(400);
  });

  it('blocks patients from admin, doctor, and other-patient routes without altering DB state', async () => {
    const pool = getPool();

    const adminGetDoctors = await request(app)
      .get('/api/v1/admin/doctors')
      .set('Authorization', `Bearer ${p1Token}`);
    expect(adminGetDoctors.status).toBe(403);
    expect(adminGetDoctors.body.doctors).toBeUndefined();

    const adminGetAppts = await request(app)
      .get('/api/v1/admin/appointments')
      .set('Authorization', `Bearer ${p1Token}`);
    expect(adminGetAppts.status).toBe(403);
    expect(adminGetAppts.body.appointments).toBeUndefined();

    const adminInvite = await request(app)
      .post('/api/v1/admin/doctors/invite')
      .set('Authorization', `Bearer ${p1Token}`)
      .send({ email: `denied.${runId}@medibook.local`, fullName: 'Blocked', specialtyId: 1 });
    expect(adminInvite.status).toBe(403);

    const adminPatchDoc = await request(app)
      .patch(`/api/v1/admin/doctors/${doc1Id}`)
      .set('Authorization', `Bearer ${p1Token}`)
      .send({ isBookable: false });
    expect(adminPatchDoc.status).toBe(403);

    const adminCancel = await request(app)
      .post(`/api/v1/admin/appointments/${p1ApptId}/cancel`)
      .set('Authorization', `Bearer ${p1Token}`)
      .send({});
    expect(adminCancel.status).toBe(403);

    const docAgenda = await request(app)
      .get('/api/v1/appointments/doctor/agenda')
      .set('Authorization', `Bearer ${p1Token}`);
    expect(docAgenda.status).toBe(403);

    const docOutcome = await request(app)
      .post(`/api/v1/appointments/${p1ApptId}/outcome`)
      .set('Authorization', `Bearer ${p1Token}`)
      .send({ outcome: 'COMPLETED' });
    expect(docOutcome.status).toBe(403);

    const docAvail = await request(app)
      .get('/api/v1/availability/me')
      .set('Authorization', `Bearer ${p1Token}`);
    expect(docAvail.status).toBe(403);

    // Patient 2 cannot read, reschedule, or cancel Patient 1's appointment
    const p2Mine = await request(app)
      .get('/api/v1/appointments/mine')
      .set('Authorization', `Bearer ${p2Token}`);
    expect(p2Mine.status).toBe(200);
    expect(p2Mine.body.appointments).toEqual([]);

    const p2Reschedule = await request(app)
      .post(`/api/v1/appointments/${p1ApptId}/reschedule`)
      .set('Authorization', `Bearer ${p2Token}`)
      .set('Idempotency-Key', `p2-resch-${runId}`)
      .send({ newSlotId: doc1Slot2Id });
    expect(p2Reschedule.status).toBe(403);

    const p2Cancel = await request(app)
      .post(`/api/v1/appointments/${p1ApptId}/cancel`)
      .set('Authorization', `Bearer ${p2Token}`)
      .send({});
    expect(p2Cancel.status).toBe(403);

    // DB state remained untouched
    const { rows: apptRows } = await pool.query<{ status: string }>('SELECT status FROM appointments WHERE id = $1', [
      p1ApptId,
    ]);
    expect(apptRows[0]!.status).toBe('CONFIRMED');
    const { rows: docRows } = await pool.query<{ is_bookable: number }>(
      'SELECT is_bookable FROM doctor_profiles WHERE id = $1',
      [doc1Id],
    );
    expect(Number(docRows[0]!.is_bookable)).toBe(1);
  });

  it('blocks doctors from admin routes, patient routes, and other doctors schedules/appointments', async () => {
    const pool = getPool();

    const adminChecks = [
      request(app).get('/api/v1/admin/doctors').set('Authorization', `Bearer ${doc1Token}`),
      request(app).get('/api/v1/admin/appointments').set('Authorization', `Bearer ${doc1Token}`),
      request(app)
        .post('/api/v1/admin/doctors/invite')
        .set('Authorization', `Bearer ${doc1Token}`)
        .send({ email: `docdenied.${runId}@medibook.local`, fullName: 'No', specialtyId: 1 }),
      request(app)
        .patch(`/api/v1/admin/doctors/${doc2Id}`)
        .set('Authorization', `Bearer ${doc1Token}`)
        .send({ isBookable: false }),
      request(app)
        .post(`/api/v1/admin/appointments/${p1ApptId}/cancel`)
        .set('Authorization', `Bearer ${doc1Token}`)
        .send({}),
    ];
    for (const r of await Promise.all(adminChecks)) {
      expect(r.status).toBe(403);
    }

    // Doctor cannot use patient endpoints
    const docBook = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${doc1Token}`)
      .set('Idempotency-Key', `doc-book-${runId}`)
      .send({ slotId: doc1Slot2Id });
    expect(docBook.status).toBe(403);

    const docCancel = await request(app)
      .post(`/api/v1/appointments/${p1ApptId}/cancel`)
      .set('Authorization', `Bearer ${doc1Token}`)
      .send({});
    expect(docCancel.status).toBe(403);

    // Doctor 2 cannot see Doctor 1's appointment in agenda, update outcome, or delete Doctor 1's exception
    const p1ApptDateRes = await request(app)
      .get('/api/v1/appointments/mine')
      .set('Authorization', `Bearer ${p1Token}`);
    const apptDate = p1ApptDateRes.body.appointments[0].localDate as string;

    const doc2Agenda = await request(app)
      .get(`/api/v1/appointments/doctor/agenda?date=${apptDate}`)
      .set('Authorization', `Bearer ${doc2Token}`);
    expect(doc2Agenda.status).toBe(200);
    expect(doc2Agenda.body.appointments.some((a: { id: number }) => a.id === p1ApptId)).toBe(false);

    const doc2Outcome = await request(app)
      .post(`/api/v1/appointments/${p1ApptId}/outcome`)
      .set('Authorization', `Bearer ${doc2Token}`)
      .send({ outcome: 'NO_SHOW' });
    expect(doc2Outcome.status).toBe(403);

    const doc2DelEx = await request(app)
      .delete(`/api/v1/availability/me/exceptions/${doc1ExceptionId}`)
      .set('Authorization', `Bearer ${doc2Token}`);
    expect(doc2DelEx.status).toBe(404);

    // Doctor 1's exception still exists in DB
    const { rows: exRows } = await pool.query('SELECT id FROM availability_exceptions WHERE id = $1', [
      doc1ExceptionId,
    ]);
    expect(exRows.length).toBe(1);
  });

  it('allows admin legitimate workflows and blocks admin from patient/doctor-only routes', async () => {
    const adminDoctors = await request(app)
      .get('/api/v1/admin/doctors')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminDoctors.status).toBe(200);

    const adminPatch = await request(app)
      .patch(`/api/v1/admin/doctors/${doc2Id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ consultationRoom: 'Room 509' });
    expect(adminPatch.status).toBe(200);
    expect(adminPatch.body.doctor.consultationRoom).toBe('Room 509');

    const adminAppts = await request(app)
      .get(`/api/v1/admin/appointments?doctorId=${doc1Id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminAppts.status).toBe(200);
    expect(adminAppts.body.appointments.some((a: { id: number }) => a.id === p1ApptId)).toBe(true);

    // Admin cannot book as patient or edit doctor schedule
    const adminBook = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', `adm-book-${runId}`)
      .send({ slotId: doc1Slot2Id });
    expect(adminBook.status).toBe(403);

    const adminAvail = await request(app)
      .get('/api/v1/availability/me')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminAvail.status).toBe(403);

    // Admin can cancel an appointment when necessary
    const bookForCancel = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${p1Token}`)
      .set('Idempotency-Key', `adm-can-prep-${runId}`)
      .send({ slotId: doc1Slot3Id });
    expect(bookForCancel.status).toBe(201);
    const cancelTargetId = bookForCancel.body.appointment.id as number;

    const adminCancel = await request(app)
      .post(`/api/v1/admin/appointments/${cancelTargetId}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Clinic schedule adjustment' });
    expect(adminCancel.status).toBe(200);
    expect(adminCancel.body.appointment.status).toBe('CANCELLED');
  });

  it('revokes access immediately on logout, refresh reuse, expiry, role change, and enforces production guards', async () => {
    const pool = getPool();
    const sessionEmail = `sess.${runId}@medibook.local`;
    const sessionPhone = makeTestPhone();
    createdUserEmails.push(sessionEmail);
    createdPhones.push(sessionPhone);

    const reg = await registerPatient({
      email: sessionEmail,
      password: 'TestPassword123!',
      fullName: 'Session Test',
      phone: sessionPhone,
    });
    expect(reg.status).toBe(201);
    const regCookies = (reg.headers['set-cookie'] as unknown as string[]) ?? [];
    const accessToken1 = reg.body.accessToken as string;

    // Valid before logout
    const okBeforeLogout = await request(app)
      .get('/api/v1/appointments/mine')
      .set('Authorization', `Bearer ${accessToken1}`);
    expect(okBeforeLogout.status).toBe(200);

    // Logout immediately invalidates both access token and refresh cookie
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', regCookies);
    expect(logoutRes.status).toBe(204);

    const afterLogoutBearer = await request(app)
      .get('/api/v1/appointments/mine')
      .set('Authorization', `Bearer ${accessToken1}`);
    expect(afterLogoutBearer.status).toBe(401);

    const afterLogoutRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', regCookies);
    expect(afterLogoutRefresh.status).toBe(401);

    // Login again, test refresh rotation + reuse detection
    const login2 = await loginAs(sessionEmail, 'TestPassword123!');
    const refreshOk = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', login2.cookies);
    expect(refreshOk.status).toBe(200);
    const rotatedCookies = (refreshOk.headers['set-cookie'] as unknown as string[]) ?? [];

    // Reusing old rotated refresh cookie revokes all sessions
    const reuseRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', login2.cookies);
    expect(reuseRes.status).toBe(401);
    expect(reuseRes.body.error.code).toBe('REFRESH_TOKEN_REUSED');

    const newSessionAfterReuse = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', rotatedCookies);
    expect(newSessionAfterReuse.status).toBe(401);

    // Role change in DB invalidates previously issued JWT immediately
    const login3 = await loginAs(sessionEmail, 'TestPassword123!');
    await pool.query("UPDATE users SET role = 'ADMIN' WHERE email = $1", [sessionEmail]);
    const staleRoleToken = await request(app)
      .get('/api/v1/appointments/mine')
      .set('Authorization', `Bearer ${login3.token}`);
    expect(staleRoleToken.status).toBe(401);

    const staleRoleAdmin = await request(app)
      .get('/api/v1/admin/doctors')
      .set('Authorization', `Bearer ${login3.token}`);
    expect(staleRoleAdmin.status).toBe(401);

    // Expired JWT rejected
    const expiredJwt = jwt.sign(
      { role: 'PATIENT', doctorId: null, sid: 1 },
      env.JWT_ACCESS_SECRET,
      {
        algorithm: 'HS256',
        issuer: 'medibook-api',
        audience: 'medibook-web',
        subject: String(login3.user.id),
        expiresIn: -10,
      },
    );
    const expRes = await request(app)
      .get('/api/v1/appointments/mine')
      .set('Authorization', `Bearer ${expiredJwt}`);
    expect(expRes.status).toBe(401);

    // Production guards: seed refuses NODE_ENV=production, loadEnv rejects placeholder secrets in production
    const prevNodeEnv = process.env.NODE_ENV;
    const prevAccess = process.env.JWT_ACCESS_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      process.env.JWT_ACCESS_SECRET = 'replace-with-32-plus-char-dev-access-secret-key';
      expect(() => loadEnv()).toThrow(/placeholder auth secrets/i);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.JWT_ACCESS_SECRET = prevAccess;
    }
  });

  it('handles Vercel API rewrites, cron authentication, and Vercel origin inference', async () => {
    const apiServer = http.createServer((req, res) => {
      void vercelApiHandler(req, res);
    });

    const rewrittenHealth = await request(apiServer).get('/api/index?__vpath=health/live');
    expect(rewrittenHealth.status).toBe(200);
    expect(rewrittenHealth.body.status).toBe('ok');

    const rewrittenQuery = await request(apiServer).get('/api/index?__vpath=doctors&q=Rohan');
    expect(rewrittenQuery.status).toBe(200);
    expect(Array.isArray(rewrittenQuery.body.doctors)).toBe(true);

    const cronServer = http.createServer((req, res) => {
      void vercelCronHandler(req, res);
    });

    const prevCronSecret = process.env.CRON_SECRET;
    try {
      process.env.CRON_SECRET = 'test-cron-secret-minimum-16-chars';

      const missingAuth = await request(cronServer).get('/api/cron');
      expect(missingAuth.status).toBe(401);

      const wrongAuth = await request(cronServer)
        .get('/api/cron')
        .set('Authorization', 'Bearer wrong-secret-value');
      expect(wrongAuth.status).toBe(401);

      const badMethod = await request(cronServer)
        .delete('/api/cron')
        .set('Authorization', 'Bearer test-cron-secret-minimum-16-chars');
      expect(badMethod.status).toBe(405);

      const validCron = await request(cronServer)
        .get('/api/cron')
        .set('Authorization', 'Bearer test-cron-secret-minimum-16-chars');
      expect(validCron.status).toBe(200);
      expect(validCron.body.ok).toBe(true);
    } finally {
      if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevCronSecret;
    }

    const prevVercel = process.env.VERCEL;
    const prevVercelEnv = process.env.VERCEL_ENV;
    const prevProdUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL;
    const prevAppOrigin = process.env.APP_ORIGIN;
    const prevCookieSecure = process.env.COOKIE_SECURE;
    try {
      process.env.VERCEL = '1';
      process.env.VERCEL_ENV = 'production';
      process.env.VERCEL_PROJECT_PRODUCTION_URL = 'medibook-clinic.vercel.app';
      process.env.APP_ORIGIN = 'http://localhost:5173';
      process.env.COOKIE_SECURE = 'false';
      const inferred = loadEnv();
      expect(inferred.APP_ORIGIN).toBe('https://medibook-clinic.vercel.app');
      expect(inferred.COOKIE_SECURE).toBe(true);

      const vercelPool = createPool();
      await vercelPool.end();
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercelEnv;
      if (prevProdUrl === undefined) delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
      else process.env.VERCEL_PROJECT_PRODUCTION_URL = prevProdUrl;
      if (prevAppOrigin === undefined) delete process.env.APP_ORIGIN;
      else process.env.APP_ORIGIN = prevAppOrigin;
      if (prevCookieSecure === undefined) delete process.env.COOKIE_SECURE;
      else process.env.COOKIE_SECURE = prevCookieSecure;
    }

    // TLS configuration for cloud PostgreSQL URLs and cold-start schema check
    const tlsCfg = buildPgPoolConfig(
      'postgresql://user:pass@cloud-db.example:5432/medibook?sslmode=require',
    );
    expect(tlsCfg.ssl).toEqual({ rejectUnauthorized: true });
    expect(tlsCfg.connectionString).toContain('cloud-db.example');

    await ensureSchemaInitialized();

    // Database unavailability maps safely to 503 without leaking SQL details
    let statusCode = 0;
    let payload: unknown = null;
    const mockRes = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(body: unknown) {
        payload = body;
        return this;
      },
    };
    errorHandler(
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' }),
      {} as never,
      mockRes as never,
      (() => {}) as never,
    );
    expect(statusCode).toBe(503);
    expect((payload as { error: { code: string } }).error.code).toBe('DATABASE_UNAVAILABLE');
  });
});

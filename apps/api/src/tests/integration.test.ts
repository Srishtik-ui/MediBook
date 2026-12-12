import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { env } from '../config/env.js';
import { runMigrations } from '../db/migrate.js';
import { closePool, getPool } from '../db/pool.js';
import { runSeed } from '../db/seed.js';
import { renderEmailTemplate } from '../workers/emailTemplates.js';
import { processSingleEmailJob, type EmailSender } from '../workers/emailWorker.js';

const app = createApp();

async function loginAs(email: string, password: string): Promise<{ token: string; cookies: string[] }> {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password });
  expect(res.status).toBe(200);
  const cookies = (res.headers['set-cookie'] as unknown as string[]) ?? [];
  return { token: res.body.accessToken as string, cookies };
}

function makeTestPhone(): string {
  return `+9198${String(crypto.randomInt(10000000, 99999999))}`;
}

async function registerPatient(input: {
  email: string;
  password: string;
  fullName: string;
  phone: string;
}) {
  return request(app).post('/api/v1/auth/register').send(input);
}

describe('MediBook API integration', () => {
  const runId = crypto.randomUUID().slice(0, 8);
  const p1Email = `test.p1.${runId}@medibook.local`;
  const p2Email = `test.p2.${runId}@medibook.local`;
  const doc1Email = `test.d1.${runId}@medibook.local`;
  const createdUserEmails = [p1Email, p2Email, doc1Email];
  const createdPhones: string[] = [];

  let adminToken = '';
  let doctor1Token = '';
  let doctor2Token = '';
  let patient1Token = '';
  let patient2Token = '';
  let doctor1Id = 0;

  beforeAll(async () => {
    await runMigrations();
    await runSeed();

    const adminAuth = await loginAs('admin@medibook.local', 'AdminPassword123!');
    adminToken = adminAuth.token;

    const d2Auth = await loginAs('dr.iyer@medibook.local', 'DoctorPassword123!');
    doctor2Token = d2Auth.token;

    // Register isolated test patients with mandatory phone
    const p1Phone = makeTestPhone();
    const p2Phone = makeTestPhone();
    createdPhones.push(p1Phone, p2Phone);

    const p1Res = await registerPatient({
      email: p1Email,
      password: 'TestPassword123!',
      fullName: 'Test Patient One',
      phone: p1Phone,
    });
    expect(p1Res.status).toBe(201);
    patient1Token = p1Res.body.accessToken as string;

    const p2Res = await registerPatient({
      email: p2Email,
      password: 'TestPassword123!',
      fullName: 'Test Patient Two',
      phone: p2Phone,
    });
    expect(p2Res.status).toBe(201);
    patient2Token = p2Res.body.accessToken as string;

    // Create an isolated test doctor with daily 09:00-17:00 hours
    const pool = getPool();
    const specRes = await request(app).get('/api/v1/doctors/specialties');
    const specialtyId = specRes.body.specialties[0].id as number;

    const invRes = await request(app)
      .post('/api/v1/admin/doctors/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: doc1Email,
        fullName: `Dr. Test ${runId}`,
        specialtyId,
        qualification: 'MBBS',
        consultationRoom: 'Room 999',
      });
    expect(invRes.status).toBe(201);

    const { rows: outboxRows } = await pool.query<{ payload_json: string | { inviteUrl: string } }>(
      'SELECT payload_json FROM email_outbox WHERE recipient_email = $1 ORDER BY id DESC LIMIT 1',
      [doc1Email],
    );
    const rawPayload = outboxRows[0]!.payload_json;
    const payload = typeof rawPayload === 'string' ? JSON.parse(rawPayload) : rawPayload;
    const inviteToken = new URL(payload.inviteUrl).searchParams.get('token')!;

    const accRes = await request(app)
      .post('/api/v1/auth/invitations/accept')
      .send({ token: inviteToken, password: 'TestPassword123!' });
    expect(accRes.status).toBe(201);
    doctor1Token = accRes.body.accessToken as string;
    doctor1Id = accRes.body.user.doctorId as number;

    const weeklyRes = await request(app)
      .put('/api/v1/availability/me/weekly')
      .set('Authorization', `Bearer ${doctor1Token}`)
      .send({
        windows: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
          dayOfWeek,
          startLocalTime: '09:00',
          endLocalTime: '17:00',
        })),
      });
    expect(weeklyRes.status).toBe(200);
  }, 30_000);

  afterAll(async () => {
    const pool = getPool();
    // Clean up only records created by this test run (preserve real users & appointments)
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
    await pool.query('DELETE FROM email_outbox WHERE recipient_email = ANY($1::text[])', [
      [...createdUserEmails, `retry.${runId}@medibook.local`],
    ]);
    await pool.query('DELETE FROM doctor_invitations WHERE email = ANY($1::text[])', [createdUserEmails]);
    await pool.query('DELETE FROM phone_otp_challenges WHERE phone = ANY($1::text[])', [createdPhones]);
    await pool.query('DELETE FROM users WHERE email = ANY($1::text[])', [createdUserEmails]);
    await closePool();
  });

  it('health endpoints report live and ready', async () => {
    const live = await request(app).get('/api/v1/health/live');
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('ok');

    const ready = await request(app).get('/api/v1/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('ready');
  });

  it('enforces idempotency on booking and rejects conflicting payloads', async () => {
    const docsRes = await request(app).get('/api/v1/doctors');
    expect(docsRes.status).toBe(200);
    expect(docsRes.body.doctors.length).toBeGreaterThan(0);
    expect(docsRes.body.doctors.every((d: { consultationFeeInr: number }) => d.consultationFeeInr === 500)).toBe(true);

    const badFeeRes = await request(app)
      .patch(`/api/v1/admin/doctors/${doctor1Id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ consultationFeeInr: 750 });
    expect(badFeeRes.status).toBe(400);

    const slotsRes = await request(app).get(`/api/v1/doctors/${doctor1Id}/slots`);
    expect(slotsRes.status).toBe(200);
    expect(slotsRes.body.doctor.consultationFeeInr).toBe(500);
    const slotId = slotsRes.body.slots[0].id as number;
    const key = `idem-book-${crypto.randomUUID()}`;

    const first = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${patient1Token}`)
      .set('Idempotency-Key', key)
      .send({ slotId, reason: 'Annual checkup', paymentMethod: 'CARD' });
    expect(first.status).toBe(201);
    expect(first.body.appointment.consultationFeeInr).toBe(500);
    expect(first.body.appointment.paymentStatus).toBe('PAID');
    expect(first.body.appointment.paymentMethod).toBe('CARD');
    expect(first.body.appointment.paymentReference).toMatch(/^MBPAY-/);
    const apptId = first.body.appointment.id;

    // Replay with exact same payload returns same appointment
    const retry = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${patient1Token}`)
      .set('Idempotency-Key', key)
      .send({ slotId, reason: 'Annual checkup', paymentMethod: 'CARD' });
    expect(retry.status).toBe(201);
    expect(retry.body.appointment.id).toBe(apptId);

    // Different payload with same key returns 409 IDEMPOTENCY_CONFLICT
    const conflict = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${patient1Token}`)
      .set('Idempotency-Key', key)
      .send({ slotId, reason: 'Different reason' });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

    // Only one outbox job created, matching subject, recipient, link, and excluding medical reason
    const pool = getPool();
    const { rows } = await pool.query<{
      template: string;
      recipient_email: string;
      subject: string;
      payload_json: string | Record<string, unknown>;
    }>(
      `SELECT template, recipient_email, subject, payload_json
       FROM email_outbox
       WHERE (payload_json->>'appointmentId')::bigint = $1`,
      [apptId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.template).toBe('APPOINTMENT_CONFIRMED');
    expect(rows[0]!.recipient_email).toBe(p1Email);
    expect(rows[0]!.subject).toBe('Appointment confirmed | MediBook');

    const payload =
      typeof rows[0]!.payload_json === 'string'
        ? (JSON.parse(rows[0]!.payload_json) as Record<string, unknown>)
        : rows[0]!.payload_json;
    expect(payload.reason).toBeUndefined();
    expect(payload.myAppointmentsUrl).toBe(`${env.APP_ORIGIN.replace(/\/+$/, '')}/patient`);

    const rendered = renderEmailTemplate(rows[0]!.template, payload);
    expect(rendered.text).toContain('Test Patient One');
    expect(rendered.text).toContain(`Dr. Test ${runId}`);
    expect(rendered.text).toContain('Asia/Kolkata');
    expect(rendered.text).toContain(`${env.APP_ORIGIN.replace(/\/+$/, '')}/patient`);
    expect(rendered.text).not.toContain('Annual checkup');
    expect(rendered.html).toContain('View My Appointments');
    expect(rendered.html).not.toContain('Annual checkup');
  });

  it('rejects client-supplied recipient email on booking requests', async () => {
    const slotsRes = await request(app).get(`/api/v1/doctors/${doctor1Id}/slots`);
    const slotId = slotsRes.body.slots[0].id as number;
    const pool = getPool();

    const res = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${patient1Token}`)
      .set('Idempotency-Key', `reject-email-${crypto.randomUUID()}`)
      .send({ slotId, recipientEmail: 'attacker@example.com' });
    expect(res.status).toBe(400);

    const { rows } = await pool.query(
      'SELECT id FROM email_outbox WHERE recipient_email = $1',
      ['attacker@example.com'],
    );
    expect(rows.length).toBe(0);
  });

  it('allows only one winner when two patients concurrently book the same slot', async () => {
    const pool = getPool();
    const slotsRes = await request(app).get(`/api/v1/doctors/${doctor1Id}/slots`);
    const slotId = slotsRes.body.slots[0].id as number;
    const { rows: beforeRows } = await pool.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM email_outbox WHERE recipient_email IN ($1, $2)',
      [p1Email, p2Email],
    );
    const countBefore = Number(beforeRows[0]!.cnt);

    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/v1/appointments')
        .set('Authorization', `Bearer ${patient1Token}`)
        .set('Idempotency-Key', `race-1-${crypto.randomUUID()}`)
        .send({ slotId, reason: 'Race A' }),
      request(app)
        .post('/api/v1/appointments')
        .set('Authorization', `Bearer ${patient2Token}`)
        .set('Idempotency-Key', `race-2-${crypto.randomUUID()}`)
        .send({ slotId, reason: 'Race B' }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    expect(loser.body.error.code).toBe('SLOT_UNAVAILABLE');

    // Only the winning booking inserts a confirmation email job
    const { rows: afterRows } = await pool.query<{ cnt: string | number }>(
      'SELECT COUNT(*) AS cnt FROM email_outbox WHERE recipient_email IN ($1, $2)',
      [p1Email, p2Email],
    );
    const countAfter = Number(afterRows[0]!.cnt);
    expect(countAfter - countBefore).toBe(1);
  });

  it('isolates doctor and patient authorization', async () => {
    const slotsRes = await request(app).get(`/api/v1/doctors/${doctor1Id}/slots`);
    const slot = slotsRes.body.slots[0];

    const bookRes = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${patient1Token}`)
      .set('Idempotency-Key', `authz-${crypto.randomUUID()}`)
      .send({ slotId: slot.id, reason: 'Checkup' });
    expect(bookRes.status).toBe(201);
    const apptId = bookRes.body.appointment.id as number;

    // Assigned doctor sees it in agenda
    const agendaRes = await request(app)
      .get(`/api/v1/appointments/doctor/agenda?date=${slot.localDate}`)
      .set('Authorization', `Bearer ${doctor1Token}`);
    expect(agendaRes.status).toBe(200);
    expect(agendaRes.body.appointments.some((a: { id: number }) => a.id === apptId)).toBe(true);

    // Different doctor cannot update outcome
    const wrongDocRes = await request(app)
      .post(`/api/v1/appointments/${apptId}/outcome`)
      .set('Authorization', `Bearer ${doctor2Token}`)
      .send({ outcome: 'COMPLETED' });
    expect(wrongDocRes.status).toBe(403);

    // Different patient cannot cancel
    const wrongPatientRes = await request(app)
      .post(`/api/v1/appointments/${apptId}/cancel`)
      .set('Authorization', `Bearer ${patient2Token}`)
      .send({});
    expect(wrongPatientRes.status).toBe(403);

    // Admin sees it in clinic table
    const adminRes = await request(app)
      .get(`/api/v1/admin/appointments?doctorId=${doctor1Id}&status=CONFIRMED`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.appointments.some((a: { id: number }) => a.id === apptId)).toBe(true);
  });

  it('handles reschedule atomically and preserves original on failure', async () => {
    const slotsRes = await request(app).get(`/api/v1/doctors/${doctor1Id}/slots`);
    const slotA = slotsRes.body.slots[0];
    const slotB = slotsRes.body.slots[1];
    const slotC = slotsRes.body.slots[2];

    // Patient 1 books slotA, Patient 2 books slotB
    const bookA = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${patient1Token}`)
      .set('Idempotency-Key', `resch-a-${crypto.randomUUID()}`)
      .send({ slotId: slotA.id });
    expect(bookA.status).toBe(201);
    const apptAId = bookA.body.appointment.id as number;

    await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${patient2Token}`)
      .set('Idempotency-Key', `resch-b-${crypto.randomUUID()}`)
      .send({ slotId: slotB.id });

    // Reschedule into occupied slotB fails and preserves apptA
    const failedReschedule = await request(app)
      .post(`/api/v1/appointments/${apptAId}/reschedule`)
      .set('Authorization', `Bearer ${patient1Token}`)
      .set('Idempotency-Key', `resch-fail-${crypto.randomUUID()}`)
      .send({ newSlotId: slotB.id });
    expect(failedReschedule.status).toBe(409);

    // Reschedule into open slotC succeeds and releases slotA
    const okReschedule = await request(app)
      .post(`/api/v1/appointments/${apptAId}/reschedule`)
      .set('Authorization', `Bearer ${patient1Token}`)
      .set('Idempotency-Key', `resch-ok-${crypto.randomUUID()}`)
      .send({ newSlotId: slotC.id });
    expect(okReschedule.status).toBe(200);
    expect(okReschedule.body.appointment.slotId).toBe(slotC.id);

    // slotA is now open again
    const afterSlots = await request(app).get(`/api/v1/doctors/${doctor1Id}/slots?date=${slotA.localDate}`);
    expect(afterSlots.body.slots.some((s: { id: number }) => s.id === slotA.id)).toBe(true);
  });

  it('cancelling releases slot and repeated cancellation does not affect new booking', async () => {
    const slotsRes = await request(app).get(`/api/v1/doctors/${doctor1Id}/slots`);
    const slotId = slotsRes.body.slots[0].id as number;

    const book1 = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${patient1Token}`)
      .set('Idempotency-Key', `can-1-${crypto.randomUUID()}`)
      .send({ slotId });
    expect(book1.status).toBe(201);
    const appt1Id = book1.body.appointment.id as number;

    const cancel1 = await request(app)
      .post(`/api/v1/appointments/${appt1Id}/cancel`)
      .set('Authorization', `Bearer ${patient1Token}`)
      .send({ reason: 'Cannot attend' });
    expect(cancel1.status).toBe(200);
    expect(cancel1.body.appointment.status).toBe('CANCELLED');

    // Patient 2 books the freed slot
    const book2 = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${patient2Token}`)
      .set('Idempotency-Key', `can-2-${crypto.randomUUID()}`)
      .send({ slotId });
    expect(book2.status).toBe(201);
    const appt2Id = book2.body.appointment.id as number;

    // Repeated cancellation of appt1 must NOT release the slot held by appt2
    const cancelRepeat = await request(app)
      .post(`/api/v1/appointments/${appt1Id}/cancel`)
      .set('Authorization', `Bearer ${patient1Token}`)
      .send({});
    expect(cancelRepeat.status).toBe(200);

    const pool = getPool();
    const { rows: slotRows } = await pool.query<{ active_appointment_id: number | string | null }>(
      'SELECT active_appointment_id FROM appointment_slots WHERE id = $1',
      [slotId],
    );
    const activeApptId = slotRows[0]?.active_appointment_id;
    expect(Number(activeApptId)).toBe(appt2Id);
  });

  it('rejects schedule change that conflicts with a future booking and lists affected bookings', async () => {
    const slotsRes = await request(app).get(`/api/v1/doctors/${doctor1Id}/slots`);
    const slot = slotsRes.body.slots[0];

    const bookRes = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${patient1Token}`)
      .set('Idempotency-Key', `sched-conf-${crypto.randomUUID()}`)
      .send({ slotId: slot.id });
    expect(bookRes.status).toBe(201);
    const apptId = bookRes.body.appointment.id as number;

    // Doctor tries to mark that date as unavailable (leave)
    const leaveRes = await request(app)
      .post('/api/v1/availability/me/exceptions')
      .set('Authorization', `Bearer ${doctor1Token}`)
      .send({
        exceptionDate: slot.localDate,
        isAvailable: false,
        reason: 'Conference',
      });
    expect(leaveRes.status).toBe(409);
    expect(leaveRes.body.error.code).toBe('SCHEDULE_CONFLICT');
    expect(leaveRes.body.error.details.affectedBookings.some((b: { appointmentId: number }) => b.appointmentId === apptId)).toBe(true);
  });

  it('retries transient email failures and recovers expired leases', async () => {
    const pool = getPool();
    const retryEmail = `retry.${runId}@medibook.local`;
    const slotsRes = await request(app).get(`/api/v1/doctors/${doctor1Id}/slots`);
    const slotId = slotsRes.body.slots[0].id as number;

    const bookRes = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${patient1Token}`)
      .set('Idempotency-Key', `smtp-retry-${crypto.randomUUID()}`)
      .send({ slotId });
    expect(bookRes.status).toBe(201);
    const apptId = bookRes.body.appointment.id as number;

    await pool.query(
      `UPDATE email_outbox
       SET recipient_email = $1, next_attempt_at_utc = NOW() - INTERVAL '1 day'
       WHERE (payload_json->>'appointmentId')::bigint = $2`,
      [retryEmail, apptId],
    );

    const failingSender: EmailSender = {
      sendMail: async () => {
        throw new Error('SMTP connection timeout');
      },
    };
    const okSender: EmailSender = {
      sendMail: async () => ({ messageId: 'ok' }),
    };

    // Attempt 1 fails -> RETRIED, appointment stays CONFIRMED
    const r1 = await processSingleEmailJob(failingSender, 'worker-test-1', 60);
    expect(r1).toBe('RETRIED');

    const { rows: apptRows } = await pool.query<{ status: string }>('SELECT status FROM appointments WHERE id = $1', [
      apptId,
    ]);
    expect(apptRows[0]!.status).toBe('CONFIRMED');

    // Simulate due retry time & crashed worker lease
    await pool.query(
      `UPDATE email_outbox
       SET status = 'PROCESSING',
           lease_owner = 'crashed-worker',
           lease_expires_at_utc = NOW() - INTERVAL '5 seconds',
           next_attempt_at_utc = NOW() - INTERVAL '1 day'
       WHERE recipient_email = $1`,
      [retryEmail],
    );

    // New worker reclaims expired lease and succeeds -> SENT with sent_at_utc recorded
    const r2 = await processSingleEmailJob(okSender, 'worker-test-2', 60);
    expect(r2).toBe('SENT');

    const { rows: sentRows } = await pool.query<{ status: string; sent_at_utc: Date | null }>(
      'SELECT status, sent_at_utc FROM email_outbox WHERE recipient_email = $1 LIMIT 1',
      [retryEmail],
    );
    const jobState = sentRows[0]!;
    expect(jobState.status).toBe('SENT');
    expect(jobState.sent_at_utc).not.toBeNull();
  });

  it('supports single-use doctor invitation onboarding and outcome marking after end time', async () => {
    const pool = getPool();
    const specRes = await request(app).get('/api/v1/doctors/specialties');
    const specialtyId = specRes.body.specialties[0].id as number;
    const inviteEmail = `dr.test.${crypto.randomUUID().slice(0, 8)}@medibook.local`;
    createdUserEmails.push(inviteEmail);

    const inviteRes = await request(app)
      .post('/api/v1/admin/doctors/invite')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: inviteEmail,
        fullName: 'Dr. Test Invited',
        specialtyId,
        qualification: 'MBBS',
        consultationRoom: 'Room 301',
      });
    expect(inviteRes.status).toBe(201);

    const { rows: outboxRows } = await pool.query<{ payload_json: string | { inviteUrl: string } }>(
      'SELECT payload_json FROM email_outbox WHERE recipient_email = $1 ORDER BY id DESC LIMIT 1',
      [inviteEmail],
    );
    const rawPayload = outboxRows[0]!.payload_json;
    const payload = typeof rawPayload === 'string' ? JSON.parse(rawPayload) : rawPayload;
    const inviteToken = new URL(payload.inviteUrl).searchParams.get('token')!;

    const validateRes = await request(app)
      .get(`/api/v1/auth/invitations/validate?token=${encodeURIComponent(inviteToken)}`);
    expect(validateRes.status).toBe(200);
    expect(validateRes.body.invitation.email).toBe(inviteEmail);

    const acceptRes = await request(app)
      .post('/api/v1/auth/invitations/accept')
      .send({ token: inviteToken, password: 'NewDoctorPassword123!' });
    expect(acceptRes.status).toBe(201);
    expect(acceptRes.body.user.role).toBe('DOCTOR');

    // Single-use token cannot be reused
    const reuseRes = await request(app)
      .post('/api/v1/auth/invitations/accept')
      .send({ token: inviteToken, password: 'NewDoctorPassword123!' });
    expect(reuseRes.status).toBe(409);

    // Outcome before end time is rejected, and allowed after end time
    const slotsRes = await request(app).get(`/api/v1/doctors/${doctor1Id}/slots`);
    const slot = slotsRes.body.slots[0];
    const bookRes = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${patient1Token}`)
      .set('Idempotency-Key', `outcome-${crypto.randomUUID()}`)
      .send({ slotId: slot.id });
    expect(bookRes.status).toBe(201);
    const apptId = bookRes.body.appointment.id as number;

    const earlyRes = await request(app)
      .post(`/api/v1/appointments/${apptId}/outcome`)
      .set('Authorization', `Bearer ${doctor1Token}`)
      .send({ outcome: 'COMPLETED' });
    expect(earlyRes.status).toBe(409);
    expect(earlyRes.body.error.code).toBe('APPOINTMENT_NOT_ENDED');

    await pool.query(
      "UPDATE appointments SET starts_at_utc = NOW() - INTERVAL '2 hours', ends_at_utc = NOW() - INTERVAL '1 hour' WHERE id = $1",
      [apptId],
    );

    const completeRes = await request(app)
      .post(`/api/v1/appointments/${apptId}/outcome`)
      .set('Authorization', `Bearer ${doctor1Token}`)
      .send({ outcome: 'COMPLETED' });
    expect(completeRes.status).toBe(200);
    expect(completeRes.body.appointment.status).toBe('COMPLETED');
  });

  it('enforces ECC security controls: headers, SameSite=Strict, origin checks, wildcard escaping, mass-assignment block, and active-user revocation', async () => {
    const pool = getPool();

    // 1. Security headers from Helmet
    const healthRes = await request(app).get('/api/v1/health/live');
    expect(healthRes.headers['x-frame-options']).toBe('DENY');
    expect(healthRes.headers['x-content-type-options']).toBe('nosniff');
    expect(healthRes.headers['content-security-policy']).toContain("frame-ancestors 'none'");

    // 2. Refresh cookie uses HttpOnly + SameSite=Strict, and disallowed Origin is blocked
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: p1Email, password: 'TestPassword123!' });
    expect(loginRes.status).toBe(200);
    const cookies = (loginRes.headers['set-cookie'] as unknown as string[]) ?? [];
    expect(cookies.some((c) => c.includes('HttpOnly') && c.includes('SameSite=Strict'))).toBe(true);

    const badOriginRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'https://evil.example')
      .set('Cookie', cookies);
    expect(badOriginRes.status).toBe(403);
    expect(badOriginRes.body.error.code).toBe('INVALID_ORIGIN');

    // 3. Mass-assignment rejected on signup
    const massAssignRes = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email: `mass.${runId}@medibook.local`,
        password: 'TestPassword123!',
        fullName: 'Attacker',
        role: 'ADMIN',
      });
    expect(massAssignRes.status).toBe(400);

    // 4. SQL LIKE wildcards in doctor search are escaped safely
    const wildcardRes = await request(app).get('/api/v1/doctors?q=%25');
    expect(wildcardRes.status).toBe(200);
    expect(wildcardRes.body.doctors).toEqual([]);

    // 5. Deactivated user loses API access immediately even with unexpired JWT
    const secEmail = `deact.${runId}@medibook.local`;
    const secPhone = makeTestPhone();
    createdUserEmails.push(secEmail);
    createdPhones.push(secPhone);
    const regSec = await registerPatient({
      email: secEmail,
      password: 'TestPassword123!',
      fullName: 'Deactivated User',
      phone: secPhone,
    });
    expect(regSec.status).toBe(201);
    const secToken = regSec.body.accessToken as string;

    await pool.query('UPDATE users SET is_active = 0 WHERE email = $1', [secEmail]);
    const blockedRes = await request(app)
      .get('/api/v1/appointments/mine')
      .set('Authorization', `Bearer ${secToken}`);
    expect(blockedRes.status).toBe(401);

    const disabledLoginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: secEmail, password: 'TestPassword123!' });
    expect(disabledLoginRes.status).toBe(401);
    expect(disabledLoginRes.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('requires valid mandatory phone number and normalizes Indian numbers on patient registration', async () => {
    const regEmail = `phone.${runId}@medibook.local`;
    const rawTenDigitPhone = `98${String(crypto.randomInt(10000000, 99999999))}`;
    const normalizedPhone = `+91${rawTenDigitPhone}`;
    createdUserEmails.push(regEmail);
    createdPhones.push(normalizedPhone);

    const missingPhone = await request(app).post('/api/v1/auth/register').send({
      email: regEmail,
      password: 'TestPassword123!',
      fullName: 'No Phone User',
    });
    expect(missingPhone.status).toBe(400);

    const invalidPhone = await request(app).post('/api/v1/auth/register').send({
      email: regEmail,
      password: 'TestPassword123!',
      fullName: 'Bad Phone User',
      phone: '12345',
    });
    expect(invalidPhone.status).toBe(400);

    const regOk = await request(app).post('/api/v1/auth/register').send({
      email: regEmail,
      password: 'TestPassword123!',
      fullName: 'Verified Phone User',
      phone: rawTenDigitPhone,
    });
    expect(regOk.status).toBe(201);
    expect(regOk.body.user.phone).toBe(normalizedPhone);

    const trunkEmail = `phone0.${runId}@medibook.local`;
    const trunkTenDigit = `97${String(crypto.randomInt(10000000, 99999999))}`;
    createdUserEmails.push(trunkEmail);
    createdPhones.push(`+91${trunkTenDigit}`);

    const regTrunkZero = await request(app).post('/api/v1/auth/register').send({
      email: trunkEmail,
      password: 'TestPassword123!',
      fullName: 'Trunk Zero Phone User',
      phone: `0${trunkTenDigit}`,
    });
    expect(regTrunkZero.status).toBe(201);
    expect(regTrunkZero.body.user.phone).toBe(`+91${trunkTenDigit}`);
  });
});

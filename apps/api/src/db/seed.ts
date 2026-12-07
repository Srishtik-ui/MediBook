import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env.js';
import { closePool, getPool, withTransaction } from './pool.js';
import { logger } from '../lib/logger.js';
import { hashPassword } from '../modules/auth/auth.service.js';
import { regenerateDoctorSlotsInTx } from '../modules/availability/slotGenerator.service.js';

interface SeedFixtures {
  specialties: Array<{ name: string; slug: string }>;
  admin: { email: string; password: string; fullName: string; phone: string };
  patients: Array<{ email: string; password: string; fullName: string; phone: string }>;
  doctors: Array<{
    email: string;
    password: string;
    fullName: string;
    phone: string;
    specialtySlug: string;
    qualification: string;
    consultationRoom: string;
    bio: string;
    isBookable: boolean;
    weeklyHours: Array<{ dayOfWeek: number; startLocalTime: string; endLocalTime: string }>;
  }>;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesPath = path.resolve(__dirname, '../../../../db/seed/fixtures.json');

export async function runSeed(): Promise<void> {
  if (env.NODE_ENV === 'production') {
    throw new Error('Development seed script cannot be executed when NODE_ENV=production');
  }

  const raw = await fs.readFile(fixturesPath, 'utf8');
  const fixtures = JSON.parse(raw) as SeedFixtures;
  const pool = getPool();

  // 1. Specialties
  const specialtyIdBySlug = new Map<string, number>();
  for (const spec of fixtures.specialties) {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO specialties (name, slug)
       VALUES ($1, $2)
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [spec.name, spec.slug],
    );
    specialtyIdBySlug.set(spec.slug, Number(rows[0]!.id));
  }

  // 2. Admin
  const adminHash = await hashPassword(fixtures.admin.password);
  await pool.query(
    `INSERT INTO users (email, password_hash, role, full_name, phone, is_active)
     VALUES ($1, $2, 'ADMIN', $3, $4, 1)
     ON CONFLICT (email) DO UPDATE SET
       password_hash = EXCLUDED.password_hash,
       full_name = EXCLUDED.full_name`,
    [fixtures.admin.email.toLowerCase(), adminHash, fixtures.admin.fullName, fixtures.admin.phone],
  );

  // 3. Patients
  for (const p of fixtures.patients) {
    const pHash = await hashPassword(p.password);
    await pool.query(
      `INSERT INTO users (email, password_hash, role, full_name, phone, is_active)
       VALUES ($1, $2, 'PATIENT', $3, $4, 1)
       ON CONFLICT (email) DO UPDATE SET full_name = EXCLUDED.full_name`,
      [p.email.toLowerCase(), pHash, p.fullName, p.phone],
    );
  }

  // 4. Doctors + weekly availability + 30-day slots
  for (const doc of fixtures.doctors) {
    const specialtyId = specialtyIdBySlug.get(doc.specialtySlug);
    if (!specialtyId) continue;

    const dHash = await hashPassword(doc.password);

    await withTransaction(async (client) => {
      const { rows: existingUser } = await client.query<{ id: string }>(
        'SELECT id FROM users WHERE email = $1 LIMIT 1',
        [doc.email.toLowerCase()],
      );

      let userId: number;
      if (existingUser.length > 0) {
        userId = Number(existingUser[0]!.id);
      } else {
        const { rows: uRes } = await client.query<{ id: string }>(
          `INSERT INTO users (email, password_hash, role, full_name, phone, is_active)
           VALUES ($1, $2, 'DOCTOR', $3, $4, 1)
           RETURNING id`,
          [doc.email.toLowerCase(), dHash, doc.fullName, doc.phone],
        );
        userId = Number(uRes[0]!.id);
      }

      const { rows: existingProfile } = await client.query<{ id: string }>(
        'SELECT id FROM doctor_profiles WHERE user_id = $1 LIMIT 1',
        [userId],
      );

      let doctorId: number;
      if (existingProfile.length > 0) {
        doctorId = Number(existingProfile[0]!.id);
      } else {
        const { rows: dpRes } = await client.query<{ id: string }>(
          `INSERT INTO doctor_profiles (user_id, specialty_id, qualification, consultation_room, bio, is_bookable)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [
            userId,
            specialtyId,
            doc.qualification,
            doc.consultationRoom,
            doc.bio,
            doc.isBookable ? 1 : 0,
          ],
        );
        doctorId = Number(dpRes[0]!.id);

        for (const w of doc.weeklyHours) {
          await client.query(
            `INSERT INTO weekly_availability (doctor_id, day_of_week, start_local_time, end_local_time, is_active)
             VALUES ($1, $2, $3, $4, 1)`,
            [doctorId, w.dayOfWeek, w.startLocalTime, w.endLocalTime],
          );
        }
      }

      await client.query('SELECT id FROM doctor_profiles WHERE id = $1 FOR UPDATE', [doctorId]);
      await regenerateDoctorSlotsInTx(client, doctorId, { rejectOnBookingConflict: false });
    });
  }

  logger.info('Development seed completed');
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  runSeed()
    .then(async () => {
      await closePool();
      process.exit(0);
    })
    .catch(async (err) => {
      logger.error('Seed failed', { error: err instanceof Error ? err.message : String(err) });
      await closePool();
      process.exit(1);
    });
}

import type { DbQueryClient } from './pool.js';

export const DEFAULT_SPECIALTIES = [
  { name: 'General Medicine', slug: 'general-medicine' },
  { name: 'Cardiology', slug: 'cardiology' },
  { name: 'Dermatology', slug: 'dermatology' },
  { name: 'Pediatrics', slug: 'pediatrics' },
  { name: 'Orthopedics', slug: 'orthopedics' },
] as const;

export async function ensureDefaultSpecialties(db: DbQueryClient): Promise<void> {
  for (const spec of DEFAULT_SPECIALTIES) {
    await db.query(
      `INSERT INTO specialties (name, slug)
       VALUES ($1, $2)
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name`,
      [spec.name, spec.slug],
    );
  }
}

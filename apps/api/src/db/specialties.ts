import type { PoolConnection, Pool } from 'mysql2/promise';

export const DEFAULT_SPECIALTIES = [
  { name: 'General Medicine', slug: 'general-medicine' },
  { name: 'Cardiology', slug: 'cardiology' },
  { name: 'Dermatology', slug: 'dermatology' },
  { name: 'Pediatrics', slug: 'pediatrics' },
  { name: 'Orthopedics', slug: 'orthopedics' },
] as const;

export async function ensureDefaultSpecialties(db: Pool | PoolConnection): Promise<void> {
  for (const spec of DEFAULT_SPECIALTIES) {
    await db.query(
      'INSERT INTO specialties (name, slug) VALUES (?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)',
      [spec.name, spec.slug],
    );
  }
}

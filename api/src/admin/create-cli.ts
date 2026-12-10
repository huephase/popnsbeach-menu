import argon2 from 'argon2';
import { loadConfig } from '../config.js';
import { createDb, createPool } from '../db/pool.js';
import { validateEmail } from '../validation/email.js';

async function main(): Promise<void> {
  const email = (process.env.ADMIN_EMAIL ?? '').trim();
  const password = process.env.ADMIN_PASSWORD ?? '';
  const totpSecret = (process.env.ADMIN_TOTP_SECRET ?? '').trim();

  const emailCheck = validateEmail(email);
  if (!emailCheck.ok) {
    throw new Error('ADMIN_EMAIL must be a valid email address');
  }
  if (password.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters');
  }

  const config = loadConfig();
  const pool = createPool(config.databaseUrl, { max: 2 });
  const db = createDb(pool);

  try {
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });

    await db
      .insertInto('admin_users')
      .values({
        email: emailCheck.value,
        password_hash: passwordHash,
        totp_secret: totpSecret.length > 0 ? totpSecret : null,
      })
      .onConflict((conflict) =>
        conflict.column('email').doUpdateSet({
          password_hash: passwordHash,
          totp_secret: totpSecret.length > 0 ? totpSecret : null,
          is_active: true,
        }),
      )
      .execute();

    console.log(JSON.stringify({ level: 'info', message: 'admin user upserted', email: emailCheck.value }));
  } finally {
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

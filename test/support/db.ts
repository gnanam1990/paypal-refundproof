import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { inject } from 'vitest';

declare module 'vitest' {
  export interface ProvidedContext {
    pgAdminUrl: string;
    pgTemplate: string;
  }
}

const BACKEND_WAIT_MS = 5_000;
const BACKEND_POLL_MS = 25;

/** Waits until no session is connected to `name`, for at most BACKEND_WAIT_MS. */
async function waitForNoBackends(admin: pg.Client, name: string): Promise<void> {
  const deadline = Date.now() + BACKEND_WAIT_MS;
  while (Date.now() < deadline) {
    const r = await admin.query<{ n: number }>(
      'select count(*)::int as n from pg_stat_activity where datname = $1',
      [name],
    );
    if (r.rows[0]?.n === 0) return;
    await new Promise((resolve) => setTimeout(resolve, BACKEND_POLL_MS));
  }
}

/** A fresh database cloned from the migrated template on the shared test cluster. */
export async function freshDatabase(): Promise<{ url: string; pool: pg.Pool; drop: () => Promise<void> }> {
  const admin = inject('pgAdminUrl');
  const name = `t_${randomBytes(6).toString('hex')}`;
  const c = new pg.Client({ connectionString: admin });
  await c.connect();
  await c.query(`create database ${name} template ${inject('pgTemplate')}`);
  await c.end();
  const url = admin.replace(/\/[^/]+$/, `/${name}`);
  const pool = new pg.Pool({ connectionString: url, max: 20 });
  return {
    url,
    pool,
    drop: async () => {
      // pool.end() resolves once the pool lets go of its clients, while their sockets may still be closing.
      // Forcing the drop then would kill those backends and surface 57P01 as an unhandled error, so wait for
      // them to leave first. `with (force)` stays as the fallback for anything still connected after that.
      await pool.end();
      const d = new pg.Client({ connectionString: admin });
      await d.connect();
      await waitForNoBackends(d, name);
      await d.query(`drop database if exists ${name} with (force)`);
      await d.end();
    },
  };
}

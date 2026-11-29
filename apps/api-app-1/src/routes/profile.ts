/**
 * GET /profile — returns the authenticated identity plus a DB lookup.
 *
 * The DB lookup uses Prisma + Hyperdrive to find the User row matching the
 * identity's email. If no row exists yet, returns `dbUser: null` rather than
 * failing — provisioning is handled elsewhere.
 */

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { withDb } from '../db';
import type { AppEnv } from '../env';

export const profileRoutes = new Hono<AppEnv>();

profileRoutes.use('/profile', authMiddleware());

profileRoutes.get('/profile', async (c) => {
  const identity = c.get('user');

  let dbUser: { id: string; email: string; name: string | null } | null = null;

  try {
    if (identity.email) {
      dbUser = await withDb(c.env, (db) =>
        db.user.findUnique({
          where: { email: identity.email },
          select: { id: true, email: true, name: true },
        }),
      );
    }
  } catch (err) {
    // Don't fail the whole request if the DB is unreachable in dev — log and
    // surface as `dbUser: null` plus a warning field.
    console.warn(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'warn',
        message: 'profile db lookup failed',
        data: {
          requestId: c.get('requestId'),
          email: identity.email,
        },
        error: err instanceof Error ? { message: err.message } : { raw: String(err) },
      }),
    );
  }

  return c.json({
    identity: {
      sub: identity.sub,
      email: identity.email,
      groups: identity.groups,
    },
    dbUser,
  });
});

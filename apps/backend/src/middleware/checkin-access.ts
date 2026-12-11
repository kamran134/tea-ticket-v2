import type { NextFunction, Request, Response } from 'express';
import { AppError, ErrorCodes, fail } from '../errors';
import { can, type Actor } from '../services/permissions';
import { findValidPass, type ValidCheckinPass } from '../services/checkin-pass';
import { requireAuth } from './auth';

/** Header the scanner sends when it works from a door-staff link instead of an admin login. */
export const CHECKIN_PASS_HEADER = 'x-checkin-pass';

/**
 * Who is checking guests in:
 *  - an admin with tickets.checkin — any event;
 *  - a door-staff link (CheckinPass) — its own event only.
 */
export type CheckinScope =
  | { kind: 'admin'; actor: Actor }
  | { kind: 'pass'; pass: ValidCheckinPass };

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      checkinScope?: CheckinScope;
    }
  }
}

/** Accepts either a door-staff link or an admin token with tickets.checkin. */
export async function requireCheckinAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
  const secret = req.header(CHECKIN_PASS_HEADER);
  if (secret) {
    let pass: ValidCheckinPass | null;
    try {
      pass = await findValidPass(secret);
    } catch {
      fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to resolve the check-in link');
      return;
    }
    if (!pass) {
      fail(res, 401, ErrorCodes.CHECKIN_PASS_INVALID, 'Ссылка контролёра недействительна или истекла');
      return;
    }
    req.checkinScope = { kind: 'pass', pass };
    next();
    return;
  }

  await requireAuth(req, res, () => {
    const actor = req.actor!;
    if (!can(actor, 'tickets.checkin')) {
      fail(res, 403, ErrorCodes.FORBIDDEN, 'Missing permission: tickets.checkin');
      return;
    }
    req.checkinScope = { kind: 'admin', actor };
    next();
  });
}

export function checkinScopeOf(req: Request): CheckinScope {
  const scope = req.checkinScope;
  if (!scope) throw new Error('checkinScopeOf() called outside a requireCheckinAccess-protected route');
  return scope;
}

/** A door-staff link only covers its own event; an admin covers every event. */
export function assertScopeCoversVenue(scope: CheckinScope, venueId: string): void {
  if (scope.kind === 'pass' && scope.pass.venueId !== venueId) {
    throw new AppError(ErrorCodes.CHECKIN_WRONG_EVENT, 'Билет на другое мероприятие', 403);
  }
}

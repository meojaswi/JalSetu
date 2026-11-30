import type { Logger } from 'pino';
import type { Job } from '../scheduler/index.js';
import type { ApprovalExpired, BookingEngine } from './engine.js';
import { closePastSlots, generateSlots, reconcile, type Db } from './slots.js';

const MINUTE = 60_000;

/** Booking jobs from flow.md section 10. Each is safe to run twice. */
export function jobs(
  db: Db,
  engine: BookingEngine,
  logger: Logger,
  onApprovalExpired?: ApprovalExpired,
): Job[] {
  return [
    {
      name: 'slot-generation',
      everyMs: 60 * MINUTE, // hourly, so the window rolls forward soon after midnight
      runOnStart: true,
      run: async () => ({ created: await generateSlots(db, engine.policy, new Date()) }),
    },
    {
      name: 'hold-expiry',
      everyMs: MINUTE,
      run: async () => ({ expired: await engine.expireHolds() }),
    },
    {
      name: 'approval-expiry',
      everyMs: MINUTE,
      run: async () => ({ expired: await engine.expireApprovals(200, onApprovalExpired) }),
    },
    {
      name: 'slot-closing',
      everyMs: 15 * MINUTE,
      run: async () => ({ closed: await closePastSlots(db, new Date()) }),
    },
    {
      name: 'reconciliation',
      everyMs: 24 * 60 * MINUTE,
      runOnStart: true,
      run: async () => {
        const drift = await reconcile(db);
        // Drift is fixed by hand, never silently (flow.md section 11).
        if (drift.length > 0) logger.error({ drift }, 'slot counters do not match bookings');
        return { drift: drift.length };
      },
    },
  ];
}

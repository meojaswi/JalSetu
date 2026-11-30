import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BookingEngine, bookingJobs, policyFromConfig } from '../src/booking/index.js';
import { addDays, addMinutes, localDate, zonedToUtc } from '../src/booking/time.js';
import { createWhatsAppChannel, type WhatsAppTransport } from '../src/channel/index.js';
import { sendDueReplies } from '../src/channel/worker.js';
import { TransportFailure } from '../src/channel/whatsapp.js';
import { loadConfig } from '../src/config/load.js';
import type { ClientConfig } from '../src/config/schema.js';
import { migrate } from '../src/db/migrate.js';
import { createPool, withTransaction } from '../src/db/pool.js';
import { seed } from '../src/db/seed.js';
import { buildServer } from '../src/http/server.js';
import { createLogger } from '../src/logging/logger.js';
import {
  bookingReply,
  notifyBookingStatus,
  notifyBookingSuppliers,
} from '../src/notifications/booking.js';
import { currentDelivery, enqueueReply, type QueuedReply } from '../src/notifications/outbox.js';
import {
  notificationJobs,
  queueApprovalWarnings,
  queueDailySummary,
  queueDeliveryFailures,
  queueReminders,
  queueSlotAlerts,
} from '../src/notifications/jobs.js';
import { reportTotals } from '../src/notifications/reports.js';
import { adminUrl, createTestDatabase } from './helpers/database.js';

it('has unique English utility template drafts with complete positional examples', () => {
  const schema = z.array(
    z.object({
      name: z.string().regex(/^[a-z][a-z0-9_]+$/),
      language: z.literal('en'),
      category: z.literal('UTILITY'),
      parameter_format: z.literal('POSITIONAL'),
      components: z.tuple([
        z.object({
          type: z.literal('BODY'),
          text: z.string().max(1024),
          example: z.object({ body_text: z.tuple([z.array(z.string().min(1))]) }),
        }),
      ]),
    }),
  );
  const drafts = schema.parse(
    JSON.parse(readFileSync('config/whatsapp-templates.en.json', 'utf8')),
  );
  expect(new Set(drafts.map((draft) => draft.name)).size).toBe(drafts.length);
  for (const {
    components: [body],
  } of drafts) {
    const used = [...body.text.matchAll(/\{\{(\d+)\}\}/g)].map((match) => Number(match[1]));
    expect(used).toEqual(body.example.body_text[0].map((_, index) => index + 1));
  }
});

describe.skipIf(!adminUrl)('notifications and reports on PostgreSQL', () => {
  const base = loadConfig('config/sample.yaml');
  const owner = base.roles.owners[0]!;
  const manager = '+919876542001';
  const customer = '+919876542002';
  const another = '+919876542003';
  const config: ClientConfig = {
    ...base,
    roles: { ...base.roles, managers: [manager] },
    notifications: { ...base.notifications, reminders_minutes_before: [60, 15] },
  };
  const zone = config.business.timezone;
  const date = addDays(localDate(new Date(), zone), 1);
  const firstTime = zonedToUtc(date, '10:00', zone);
  const before = addMinutes(firstTime, -180);
  const logger = createLogger('silent');
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let pool: pg.Pool;
  let product: number;
  let area: number;

  beforeAll(async () => {
    database = await createTestDatabase();
    await migrate(database.url);
    pool = createPool(database.url, console.error);
    await seed(pool, config);
    const {
      rows: [catalogue],
    } = await pool.query<{ product_id: string; area_id: string }>(
      "SELECT p.id AS product_id,a.id AS area_id FROM products p,areas a WHERE p.litres=5000 AND a.name='Varthur'",
    );
    if (!catalogue) throw new Error('Missing test catalogue');
    product = Number(catalogue.product_id);
    area = Number(catalogue.area_id);
    await pool.query("UPDATE users SET language='hi' WHERE phone=$1", [manager]);
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE booking_events,bookings,slots,inbound_messages,outbound_messages');
  });

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  async function user(phone: string): Promise<number> {
    const {
      rows: [row],
    } = await pool.query<{ id: string }>(
      "INSERT INTO users(phone,name,language) VALUES($1,'Priya','hi') ON CONFLICT (phone) DO UPDATE SET name=excluded.name RETURNING id",
      [phone],
    );
    if (!row) throw new Error('Missing test user');
    return Number(row.id);
  }

  async function slot(day: string, start: string, end: string, capacity = 3): Promise<number> {
    const {
      rows: [row],
    } = await pool.query<{ id: string }>(
      "INSERT INTO slots(date,start_time,end_time,starts_at,ends_at,capacity,source) VALUES($1,$2,$3,$4,$5,$6,'manual') RETURNING id",
      [day, start, end, zonedToUtc(day, start, zone), zonedToUtc(day, end, zone), capacity],
    );
    if (!row) throw new Error('Missing test slot');
    return Number(row.id);
  }

  async function book(engine: BookingEngine, phone: string, slotId: number, isTest = false) {
    const userId = await user(phone);
    const result = await engine.confirm({
      idempotencyKey: phone + ':' + slotId + ':' + isTest,
      draft: {
        userId,
        slotId,
        productId: product,
        areaId: area,
        addressText: '27 Hill Road',
        isTest,
      },
    });
    if (!result.ok || !result.booking.code) throw new Error('Test booking failed');
    return result.booking;
  }

  function run(task: (db: pg.PoolClient) => Promise<number>) {
    return withTransaction(pool, task);
  }

  function fake() {
    const sent: { phone: string; message: Parameters<WhatsAppTransport['send']>[1] }[] = [];
    const transport: WhatsAppTransport = {
      send(phone, message) {
        sent.push({ phone, message });
        return Promise.resolve('notification-fake-id-' + sent.length);
      },
    };
    return { sent, transport };
  }

  it('deduplicates reminders and skips queued reminders after cancellation or rescheduling', async () => {
    const a = await slot(date, '10:00', '11:00');
    const b = await slot(date, '12:00', '13:00');
    const engine = new BookingEngine(pool, policyFromConfig(config), () => before);
    const moved = await book(engine, customer, a);
    const cancelled = await book(engine, another, a);
    await book(engine, '+919876542004', a, true);
    const due = addMinutes(firstTime, -60);
    const [left, right] = await Promise.all([
      run((db) => queueReminders(db, config, due)),
      run((db) => queueReminders(db, config, due)),
    ]);
    expect(left + right).toBe(2);
    const {
      rows: [early],
    } = await pool.query<{ payload: QueuedReply }>(
      "SELECT payload FROM outbound_messages WHERE template_name='delivery_reminder' LIMIT 1",
    );
    expect(
      await withTransaction(pool, (db) =>
        currentDelivery(db, early?.payload.delivery, addMinutes(firstTime, -14)),
      ),
    ).toBe(false);
    expect(
      (await engine.reschedule(moved.id, b, { kind: 'customer', userId: moved.userId })).ok,
    ).toBe(true);
    expect(
      (
        await engine.cancel(
          cancelled.id,
          { kind: 'customer', userId: cancelled.userId },
          'changed plans',
        )
      ).ok,
    ).toBe(true);
    const { sent, transport } = fake();
    await sendDueReplies(pool, transport);
    expect(sent).toHaveLength(0);
    expect(await run((db) => queueDeliveryFailures(db, config))).toBe(0);
    const suppressions = await pool.query<{ last_error: string }>(
      'SELECT last_error FROM outbound_messages ORDER BY id',
    );
    expect(suppressions.rows).toEqual([
      { last_error: 'notification superseded' },
      { last_error: 'notification superseded' },
    ]);
    const movedDue = addMinutes(zonedToUtc(date, '12:00', zone), -14);
    expect(await run((db) => queueReminders(db, config, movedDue))).toBe(1);
    expect(await run((db) => queueReminders(db, config, movedDue))).toBe(0);
    await sendDueReplies(pool, transport);
    expect(sent).toEqual([
      {
        phone: customer,
        message: {
          type: 'template',
          template: {
            name: 'delivery_reminder',
            language: 'en',
            parameters: [moved.code, date + ' · 12:00–13:00'],
          },
        },
      },
    ]);
  });

  it('warns the suppliers before approval expiry and notifies the customer when capacity is released', async () => {
    const a = await slot(date, '10:00', '11:00');
    let time = before;
    const manual = { ...config.booking, confirmation_mode: 'manual' } as const;
    const engine = new BookingEngine(
      pool,
      policyFromConfig({ ...config, booking: manual }),
      () => time,
    );
    const booking = await book(engine, customer, a);
    if (!booking.approvalExpiresAt) throw new Error('Missing approval expiry');
    expect(await run((db) => queueApprovalWarnings(db, config, time))).toBe(0);
    time = addMinutes(booking.approvalExpiresAt, -4);
    expect(await run((db) => queueApprovalWarnings(db, config, time))).toBe(2);
    expect(await run((db) => queueApprovalWarnings(db, config, time))).toBe(0);
    const { sent, transport } = fake();
    await sendDueReplies(pool, transport);
    expect(
      sent
        .filter(
          ({ message }) =>
            message.type === 'template' && message.template.name === 'supplier_approval_expiring',
        )
        .map(({ phone }) => phone)
        .sort(),
    ).toEqual([manager, owner].sort());

    time = addMinutes(booking.approvalExpiresAt, 1);
    const job = bookingJobs(pool, engine, logger, (db, expired) =>
      notifyBookingStatus(db, config, expired),
    ).find(({ name }) => name === 'approval-expiry');
    expect(await job?.run()).toEqual({ expired: 1 });
    expect(await job?.run()).toEqual({ expired: 0 });
    await sendDueReplies(pool, transport);
    expect(sent.filter(({ phone }) => phone === customer).map(({ message }) => message)).toEqual([
      {
        type: 'template',
        template: { name: 'booking_expired', language: 'en', parameters: [booking.code] },
      },
    ]);
    expect((await pool.query('SELECT booked_count FROM slots WHERE id=$1', [a])).rows).toEqual([
      { booked_count: 0 },
    ]);
  });

  it('alerts once at each capacity threshold and ignores test bookings for supplier alerts', async () => {
    const a = await slot(date, '10:00', '11:00', 2);
    const engine = new BookingEngine(pool, policyFromConfig(config), () => before);
    await book(engine, customer, a);
    expect(await run((db) => queueSlotAlerts(db, config, before))).toBe(2);
    const test = await book(engine, '+919876542004', a, true);
    expect(await run((db) => queueSlotAlerts(db, config, before))).toBe(0);
    expect(
      (await engine.cancel(test.id, { kind: 'customer', userId: test.userId }, 'test done')).ok,
    ).toBe(true);
    await book(engine, another, a);
    expect(await run((db) => queueSlotAlerts(db, config, before))).toBe(4);
    expect(await run((db) => queueSlotAlerts(db, config, before))).toBe(0);
    const { rows } = await pool.query<{ dedupe_key: string }>(
      "SELECT dedupe_key FROM outbound_messages WHERE template_name='supplier_slot_alert'",
    );
    expect(rows.filter((row) => row.dedupe_key.startsWith('day-full:'))).toHaveLength(2);
  });

  it('alerts on synchronous and webhook delivery failures once and does not alert recursively', async () => {
    const a = await slot(date, '10:00', '11:00');
    const b = await slot(date, '12:00', '13:00');
    const engine = new BookingEngine(pool, policyFromConfig(config), () => before);
    const first = await book(engine, customer, a);
    const second = await book(engine, customer, b);
    const { getSlot } = await import('../src/booking/index.js');
    const firstSlot = await getSlot(pool, a);
    const secondSlot = await getSlot(pool, b);
    if (!firstSlot || !secondSlot) throw new Error('Missing confirmed slots');

    await withTransaction(pool, async (db) => {
      const reply = await bookingReply(db, config, 'hi', first, firstSlot, 'new', {
        type: 'text',
        text: 'Confirmed',
      });
      expect(
        await enqueueReply(db, first.userId, 'first', { reply, essential: true }, first.userId),
      ).toBe(true);
      expect(
        await enqueueReply(db, first.userId, 'replayed', { reply, essential: true }, first.userId),
      ).toBe(false);
    });
    await sendDueReplies(pool, {
      send: () => Promise.reject(new TransportFailure('permanent test rejection', false)),
    });
    expect(await run((db) => queueDeliveryFailures(db, config))).toBe(2);
    expect(await run((db) => queueDeliveryFailures(db, config))).toBe(0);
    await sendDueReplies(pool, {
      send: () => Promise.reject(new TransportFailure('second permanent rejection', false)),
    });
    expect(await run((db) => queueDeliveryFailures(db, config))).toBe(0);

    const { transport } = fake();
    await withTransaction(pool, async (db) => {
      const reply = await bookingReply(db, config, 'hi', second, secondSlot, 'new', {
        type: 'text',
        text: 'Confirmed',
      });
      await enqueueReply(db, second.userId, 'second', { reply, essential: true }, second.userId);
    });
    await sendDueReplies(pool, transport);
    const credentials = {
      appSecret: 'notify-test-secret',
      accessToken: 'unused',
      verifyToken: 'unused',
      apiVersion: 'v27.0',
    };
    const channel = createWhatsAppChannel(pool, config, credentials, transport);
    const app = buildServer({
      logger,
      checkDatabase: () => pool.query('SELECT 1'),
      registerChannel: channel.register,
    });
    try {
      const payload = JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: config.whatsapp.phone_number_id },
                  statuses: [{ id: 'notification-fake-id-1', status: 'failed' }],
                },
              },
            ],
          },
        ],
      });
      const signature =
        'sha256=' + createHmac('sha256', credentials.appSecret).update(payload).digest('hex');
      for (let i = 0; i < 2; i++) {
        const response = await app.inject({
          method: 'POST',
          url: '/webhook',
          payload,
          headers: {
            'content-type': 'application/json',
            'x-hub-signature-256': signature,
          },
        });
        expect(response.statusCode).toBe(200);
      }
      expect(await run((db) => queueDeliveryFailures(db, config))).toBe(2);
      expect(await run((db) => queueDeliveryFailures(db, config))).toBe(0);
      const failed = await pool.query<{ status: string; alerted: boolean }>(
        "SELECT status,failure_alerted_at IS NOT NULL AS alerted FROM outbound_messages WHERE wa_message_id='notification-fake-id-1'",
      );
      expect(failed.rows).toEqual([{ status: 'failed', alerted: true }]);
    } finally {
      await app.close();
    }
  });

  it('matches seeded day and month totals and schedules one daily summary per supplier in local time', async () => {
    const today = '2027-02-15';
    const regular = await user(customer);
    const returning = await user(another);
    const fixture: [string, number, string, boolean][] = [
      [today, regular, 'DELIVERED', false],
      [today, regular, 'CANCELLED', false],
      [today, returning, 'FAILED', false],
      [today, returning, 'CONFIRMED', false],
      [today, returning, 'DELIVERED', true],
      ['2027-02-14', returning, 'DELIVERED', false],
      ['2027-01-31', returning, 'DELIVERED', false],
      ['2027-02-16', regular, 'CONFIRMED', false],
    ];
    const dates = new Map<string, number>();
    for (const [day, userId, status, isTest] of fixture) {
      let id = dates.get(day);
      if (id === undefined) {
        id = await slot(day, '10:00', '11:00', 10);
        dates.set(day, id);
      }
      const identity = 'report-seed-' + day + ':' + userId + ':' + status + ':' + isTest;
      await pool.query(
        'INSERT INTO bookings(code,user_id,created_by,slot_id,product_id,area_id,qty_litres,price,status,idempotency_key,is_test)' +
          ' VALUES($1,$2,$2,$3,$4,$5,5000,1100,$6,$1,$7)',
        [identity, userId, id, product, area, status, isTest],
      );
    }
    const rows = await withTransaction(pool, async (db) => ({
      daily: await reportTotals(db, today, 'today'),
      monthly: await reportTotals(db, today, 'month'),
    }));
    expect(rows.daily).toMatchObject({
      total: 4,
      delivered: 1,
      cancelled: 1,
      failed: 1,
      litres: 5000,
      expected: 2200,
      revenue: 1100,
      areas: ['Varthur'],
    });
    expect(rows.monthly).toMatchObject({
      total: 5,
      delivered: 2,
      litres: 10000,
      expected: 3300,
      revenue: 2200,
      newCustomers: 1,
      repeatCustomers: 1,
      trend: [
        { day: '14', count: 1 },
        { day: '15', count: 4 },
      ],
    });
    const start = zonedToUtc(today, '20:59', zone);
    expect(await run((db) => queueDailySummary(db, config, start))).toBe(0);
    const job = notificationJobs(pool, config, () => addMinutes(start, 1)).find(
      ({ name }) => name === 'daily-summary',
    );
    expect(await job?.run()).toEqual({ queued: 2 });
    expect(await job?.run()).toEqual({ queued: 0 });
    const { rows: queued } = await pool.query<{ phone: string; payload: QueuedReply }>(
      'SELECT u.phone,o.payload FROM outbound_messages o JOIN users u ON u.id=o.user_id ORDER BY u.phone',
    );
    expect(queued.map((row) => row.phone)).toEqual([owner, manager].sort());
    expect(queued[0]?.payload.fallback?.parameters).toEqual([
      today,
      '4 orders, 1 delivered, 1 cancelled, 1 failed, ₹1,100 delivered revenue',
    ]);
    expect(queued[1]?.payload.fallback?.language).toBe('en');
  });

  it('enqueues one new-booking alert per supplier with the PRD template parameters', async () => {
    const a = await slot(date, '10:00', '11:00');
    const engine = new BookingEngine(pool, policyFromConfig(config), () => before);
    const booking = await book(engine, customer, a);
    const { getSlot } = await import('../src/booking/index.js');
    const selected = await getSlot(pool, a);
    if (!selected) throw new Error('Missing selected slot');
    await withTransaction(pool, async (db) => {
      await notifyBookingSuppliers(db, config, booking, selected, 'new');
      await notifyBookingSuppliers(db, config, booking, selected, 'new');
    });
    const { rows } = await pool.query<{ payload: QueuedReply }>(
      "SELECT payload FROM outbound_messages WHERE template_name='supplier_new_booking'",
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.payload.fallback?.parameters).toEqual([
      booking.code,
      'Priya',
      '5,000 L',
      'Varthur',
      date + ' · 10:00–11:00',
    ]);
  });
});

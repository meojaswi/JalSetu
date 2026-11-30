import { createHmac } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allowed, type Permission, type Role } from '../src/admin/permissions.js';
import {
  availableSlots,
  BookingEngine,
  generateSlots,
  policyFromConfig,
} from '../src/booking/index.js';
import { addDays, localDate } from '../src/booking/time.js';
import { createWhatsAppChannel, type WhatsAppTransport } from '../src/channel/index.js';
import { loadConfig } from '../src/config/load.js';
import type { CustomerReply } from '../src/conversation/index.js';
import { migrate } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { seed } from '../src/db/seed.js';
import { buildServer } from '../src/http/server.js';
import { createLogger } from '../src/logging/logger.js';
import { adminUrl, createTestDatabase } from './helpers/database.js';

const roles: Role[] = ['owner', 'manager', 'staff', 'customer'];
const permissions: [Permission, boolean, boolean, boolean, boolean][] = [
  ['ownBooking', true, true, true, true],
  ['orders', true, true, true, false],
  ['delivery', true, true, true, false],
  ['approvals', true, true, false, false],
  ['slots', true, true, false, false],
  ['catalogue', true, true, false, false],
  ['reports', true, true, false, false],
  ['staff', true, false, false, false],
];

describe('PRD supplier permission matrix', () => {
  it.each(
    permissions.flatMap(([permission, ...expected]) =>
      roles.map((role, index) => ({
        permission,
        role,
        expected: expected[index],
      })),
    ),
  )('$role $permission = $expected', ({ role, permission, expected }) => {
    expect(allowed(role, permission)).toBe(expected);
  });
});

describe.skipIf(!adminUrl)('supplier WhatsApp operations', () => {
  const original = loadConfig('config/sample.yaml');
  const manager = '+919876541001';
  const staff = '+919876541002';
  const newStaff = '+919876541003';
  const customer = '+919876541004';
  const owner = original.roles.owners[0]!;
  const config = {
    ...original,
    roles: { ...original.roles, managers: [manager], staff: [staff] },
    booking: { ...original.booking, confirmation_mode: 'manual' as const },
  };
  const credentials = {
    apiVersion: 'v27.0',
    appSecret: 'supplier-test-secret',
    accessToken: 'unused',
    verifyToken: 'unused',
  };
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildServer>;
  let channel: ReturnType<typeof createWhatsAppChannel>;
  let engine: BookingEngine;
  let sequence = 0;
  const tomorrow = addDays(localDate(new Date(), config.business.timezone), 1);
  const later = addDays(tomorrow, 1);
  const sent: { phone: string; message: Parameters<WhatsAppTransport['send']>[1] }[] = [];

  beforeAll(async () => {
    database = await createTestDatabase();
    await migrate(database.url);
    pool = createPool(database.url, console.error);
    await seed(pool, config);
    const policy = policyFromConfig(config);
    await generateSlots(pool, policy, new Date());
    engine = new BookingEngine(pool, policy);
    const transport: WhatsAppTransport = {
      send(phone, message) {
        sent.push({ phone, message });
        return Promise.resolve('admin-fake-sent-' + sent.length);
      },
    };
    channel = createWhatsAppChannel(pool, config, credentials, transport);
    app = buildServer({
      logger: createLogger('silent'),
      checkDatabase: () => pool.query('SELECT 1'),
      registerChannel: channel.register,
    });
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await database?.drop();
  });

  async function inbound(
    phone: string,
    content: Record<string, unknown>,
  ): Promise<CustomerReply[]> {
    const before = sent.length;
    const payload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: config.whatsapp.phone_number_id },
                messages: [{ from: phone.slice(1), id: 'admin-fake-in-' + ++sequence, ...content }],
              },
            },
          ],
        },
      ],
    });
    const sig =
      'sha256=' + createHmac('sha256', credentials.appSecret).update(payload).digest('hex');
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/webhook',
          payload,
          headers: {
            'content-type': 'application/json',
            'x-hub-signature-256': sig,
          },
        })
      ).statusCode,
    ).toBe(200);
    await channel.jobs[0]?.run();
    await channel.jobs[1]?.run();
    return sent
      .slice(before)
      .filter((event) => event.phone === phone)
      .map(({ message }) => message)
      .filter((message): message is CustomerReply => message.type !== 'template');
  }

  function text(phone: string, body: string) {
    return inbound(phone, { type: 'text', text: { body } });
  }

  function tap(phone: string, replies: CustomerReply[], title: string) {
    const screen = replies.find(
      (entry) => entry.type !== 'text' && entry.options.some((option) => option.title === title),
    );
    if (!screen || screen.type === 'text')
      throw new Error('Missing supplier option ' + title + ': ' + JSON.stringify(replies));
    const id = screen.options.find((option) => option.title === title)?.id;
    return inbound(phone, {
      type: 'interactive',
      interactive: { [screen.type === 'list' ? 'list_reply' : 'button_reply']: { id } },
    });
  }

  function body(replies: CustomerReply[]) {
    return replies.map((reply) => reply.text).join('\n');
  }

  async function booking(phone: string, day: string, start: string) {
    const {
      rows: [user],
    } = await pool.query<{ id: string }>(
      "INSERT INTO users (phone,name,language) VALUES($1,'Priya','en') ON CONFLICT(phone) DO UPDATE SET name='Priya' RETURNING id",
      [phone],
    );
    const {
      rows: [selection],
    } = await pool.query<{ slot: string; area: string; product: string }>(
      'SELECT s.id AS slot, a.id AS area, p.id AS product FROM slots s,areas a,products p' +
        " WHERE s.date=$1 AND s.start_time=$2 AND a.name='Varthur' AND p.litres=5000",
      [day, start],
    );
    if (!user || !selection) throw new Error('Booking seed fixture is missing');
    const result = await engine.confirm({
      draft: {
        userId: Number(user.id),
        slotId: Number(selection.slot),
        productId: Number(selection.product),
        areaId: Number(selection.area),
        addressText: 'Hill Road 27',
      },
      idempotencyKey: phone + day + start,
    });
    if (!result.ok || !result.booking.code) throw new Error('Fixture booking refused');
    return {
      code: result.booking.code,
      id: result.booking.id,
      slotId: result.booking.slotId,
      price: result.booking.price,
    };
  }

  async function change(operator: string, command: string) {
    const proposal = await text(operator, command);
    return tap(operator, proposal, 'Confirm');
  }

  it('runs a supplier day through signed WhatsApp messages and rechecks roles for every action', async () => {
    const pending = await booking(customer, tomorrow, '06:00');
    const menu = await text(owner, 'Hi');
    expect(body(menu)).toContain('Supplier menu');
    const tomorrowOrders = await text(manager, 'tomorrow');
    expect(body(tomorrowOrders)).toContain('Tomorrow’s orders');
    const detail = await tap(manager, tomorrowOrders, pending.code);
    expect(body(detail)).toContain('Hill Road 27');
    expect(body(await text(staff, 'accept ' + pending.code))).toContain('role does not allow');
    expect(body(await tap(manager, await tap(manager, detail, 'Accept'), 'Confirm'))).toContain(
      'is now Confirmed',
    );
    expect(body(await change(staff, 'dispatch ' + pending.code))).toContain('is now On the way');
    expect(body(await text(staff, 'deliver ' + pending.code))).toContain('is now Delivered');
    expect(
      sent
        .filter(({ phone, message }) => phone === customer && message.type === 'template')
        .map(({ message }) => (message.type === 'template' ? message.template.name : '')),
    ).toEqual(['booking_accepted', 'out_for_delivery', 'delivered']);

    const closedOrder = await booking(customer, later, '06:00');
    expect(body(await text(manager, 'slot-capacity ' + closedOrder.slotId + ' 0'))).toContain(
      'lower than 1',
    );
    const keep = await tap(manager, await text(manager, 'close ' + later), 'Keep bookings');
    expect(body(await tap(manager, keep, 'Confirm'))).toContain('Cancelled orders: 0');
    expect((await engine.getBooking(closedOrder.id))?.status).toBe('PENDING');
    expect(await availableSlots(pool, engine.policy, later, new Date())).toEqual([]);
    await change(manager, 'open ' + later);
    expect((await availableSlots(pool, engine.policy, later, new Date())).length).toBeGreaterThan(
      0,
    );

    const close = await text(manager, 'close ' + later);
    expect(body(await tap(manager, close, 'Cancel bookings'))).toContain('Enter a reason');
    const closure = await tap(manager, await text(manager, 'Vehicle unavailable'), 'Confirm');
    expect(body(closure)).toContain('Cancelled orders: 1');
    expect((await engine.getBooking(closedOrder.id))?.status).toBe('CANCELLED');
    const cancelled = sent.find(
      ({ phone, message }) =>
        phone === customer &&
        message.type === 'template' &&
        message.template.name === 'booking_cancelled_by_supplier',
    )?.message;
    expect(cancelled?.type === 'template' ? cancelled.template.parameters.at(-1) : '').toBe(
      'Vehicle unavailable',
    );
    expect(body(await text(owner, 'today'))).toMatch(/today|no matching/i);
    expect(body(await text(staff, 'report today'))).toContain('role does not allow');
    expect(body(await text(manager, 'report month'))).toContain('Delivered revenue');
    expect(body(await text(manager, 'search ' + customer))).toContain('Search orders');
  });

  it('previews and audits slot, catalogue, holiday and staff changes', async () => {
    const added = await change(owner, 'slot-create ' + tomorrow + ' 12:10 12:30 2');
    expect(body(added)).toContain('12:10–12:30');
    const {
      rows: [slot],
    } = await pool.query<{ id: string }>(
      "SELECT id FROM slots WHERE date=$1 AND start_time='12:10'",
      [tomorrow],
    );
    if (!slot) throw new Error('Manual slot was not created');
    expect(body(await change(owner, 'slot-capacity ' + slot.id + ' 4'))).toContain('0/4');
    expect(body(await change(owner, 'slot-status ' + slot.id + ' disable'))).toContain('Disabled');
    expect(body(await change(owner, 'slot-status ' + slot.id + ' enable'))).toContain('Open');
    expect(body(await change(owner, 'generate 7'))).toContain('Created');

    expect(body(await change(owner, 'price q5k 1350'))).toContain('Saved');
    const {
      rows: [old],
    } = await pool.query<{ price: number }>(
      "SELECT price FROM bookings WHERE status='DELIVERED' LIMIT 1",
    );
    expect(old?.price).toBe(1100);
    expect(body(await change(owner, 'area-add Park Road | 40 | 560001'))).toContain('Saved');
    const {
      rows: [area],
    } = await pool.query<{ id: string }>("SELECT id FROM areas WHERE name='Park Road'");
    if (!area) throw new Error('Area was not created');
    await change(owner, 'area-rename ' + area.id + ' Hill Road');
    await change(owner, 'area-surcharge ' + area.id + ' 80');
    expect(body(await change(owner, 'area-remove ' + area.id))).toContain('Saved');
    expect(
      (await pool.query('SELECT name,active,surcharge FROM areas WHERE id=$1', [area.id])).rows,
    ).toEqual([{ name: 'Hill Road', active: false, surcharge: 80 }]);

    await change(owner, 'hours-set mon 08:00-18:00');
    const preview = await text(owner, 'copy-set en greeting Welcome to our delivery service.');
    expect(body(preview)).toContain('Welcome to our delivery service.');
    expect(body(await tap(owner, preview, 'Confirm'))).toContain('Saved');
    const holiday = addDays(later, 2);
    const confirmHoliday = await tap(
      owner,
      await text(owner, 'holiday-add ' + holiday + ' | Holiday notice'),
      'Keep bookings',
    );
    expect(body(await tap(owner, confirmHoliday, 'Confirm'))).toContain('Cancelled orders: 0');
    expect((await pool.query('SELECT note FROM holidays WHERE date=$1', [holiday])).rows).toEqual([
      { note: 'Holiday notice' },
    ]);
    await change(owner, 'holiday-remove ' + holiday);
    expect((await pool.query('SELECT 1 FROM holidays WHERE date=$1', [holiday])).rowCount).toBe(0);

    expect(body(await text(manager, 'staff-set ' + newStaff + ' staff'))).toContain(
      'role does not allow',
    );
    expect(body(await change(owner, 'staff-set ' + newStaff + ' staff'))).toContain('Saved');
    expect(body(await text(newStaff, 'admin'))).toContain('Supplier menu');
    expect(body(await text(owner, 'staff-remove ' + owner))).toContain('Owner accounts');
    expect(body(await change(owner, 'staff-remove ' + newStaff))).toContain('Saved');
    expect(body(await text(newStaff, 'admin'))).toContain('Choose your language');

    const oldAdminScreen = await text(manager, 'price q5k 1400');
    expect(body(oldAdminScreen)).toContain('₹1,400');
    await change(owner, 'staff-set ' + manager + ' staff');
    expect(body(await tap(manager, oldAdminScreen, 'Confirm'))).toContain('role does not allow');
    expect((await pool.query("SELECT price FROM products WHERE config_key='q5k'")).rows).toEqual([
      { price: 1350 },
    ]);
    const audit = await pool.query<{ action: string; fields: string }>(
      "SELECT action,coalesce(before::text,'') || coalesce(after::text,'') AS fields FROM audit_log",
    );
    expect(audit.rows.map((row) => row.action)).toEqual(
      expect.arrayContaining([
        'accept',
        'dispatch',
        'deliver',
        'cancel',
        'close',
        'open',
        'create',
        'set_capacity',
        'set_status',
        'generate',
        'set_price',
        'activate',
        'set_name',
        'set_active',
        'set_surcharge',
        'set_hours',
        'set_copy',
        'set_role',
        'holiday_add',
        'holiday_remove',
      ]),
    );
    expect(audit.rows.map((row) => row.fields).join('')).not.toMatch(
      /Hill Road|Vehicle unavailable|919876541003|delivery service/i,
    );
  });

  it('switches a supplier into isolated test mode and labels bookings that still take real capacity', async () => {
    let screen = await text(staff, 'customer');
    expect(body(screen)).toContain('Customer test mode is on');
    await tap(staff, screen, 'English');
    screen = await text(staff, 'Test buyer');
    screen = await tap(staff, screen, 'Book Tanker');
    screen = await tap(staff, screen, '5,000 L');
    await tap(staff, screen, 'New address');
    screen = await text(staff, 'Test Lane 27');
    screen = await tap(staff, screen, 'Varthur');
    screen = await tap(staff, screen, 'Tomorrow');
    screen = await tap(staff, screen, '08:00–10:00');
    screen = await tap(staff, screen, 'Cash');
    await tap(staff, screen, 'Confirm');
    const {
      rows: [test],
    } = await pool.query<{
      code: string;
      is_test: boolean;
      phone: string | null;
      booked_count: number;
    }>(
      'SELECT b.code,b.is_test,u.phone,s.booked_count FROM bookings b JOIN users u ON u.id=b.user_id JOIN slots s ON s.id=b.slot_id WHERE b.is_test',
    );
    expect(test).toMatchObject({ is_test: true, phone: null, booked_count: 1 });
    expect(body(await text(staff, 'admin'))).toContain('Returned to supplier mode');
    expect(body(await text(owner, 'order ' + test?.code))).toContain('[TEST]');
    const {
      rows: [user],
    } = await pool.query<{ name: string | null; customer_test_mode: boolean }>(
      'SELECT name,customer_test_mode FROM users WHERE phone=$1',
      [staff],
    );
    expect(user).toEqual({ name: null, customer_test_mode: false });
  });

  it('sends rejection and failure reasons, relays by booking code, and purges supplier copies on erasure', async () => {
    const day = addDays(later, 1);
    const rejected = await booking(customer, day, '06:00');
    await pool.query("UPDATE users SET language='hi' WHERE phone=$1", [customer]);
    await pool.query("UPDATE users SET language='hi' WHERE phone=$1", [customer]);
    expect(body(await change(owner, 'reject ' + rejected.code + ' Driver unavailable'))).toContain(
      'is now Declined',
    );
    const failed = await booking(customer, day, '08:00');
    await change(owner, 'accept ' + failed.code);
    expect(body(await change(staff, 'fail ' + failed.code + ' Gate locked'))).toContain(
      'is now Delivery failed',
    );
    const notifications = sent
      .filter(({ phone }) => phone === customer)
      .flatMap(({ message }) => (message.type === 'template' ? [message.template] : []));
    expect(
      notifications.find((template) => template.name === 'booking_rejected')?.parameters.at(-1),
    ).toBe('Driver unavailable');
    expect(notifications.find((template) => template.name === 'booking_rejected')?.language).toBe(
      'en',
    );
    expect(notifications.find((template) => template.name === 'booking_rejected')?.language).toBe(
      'en',
    );
    expect(
      notifications.find((template) => template.name === 'delivery_failed')?.parameters.at(-1),
    ).toBe('Gate locked');

    await pool.query("UPDATE users SET language='en' WHERE phone=$1", [customer]);
    await pool.query("UPDATE users SET language='en' WHERE phone=$1", [customer]);
    await text(customer, 'talk to us');
    expect(body(await text(owner, 'reply ' + failed.code + ' We can call you.'))).toContain(
      'Reply queued',
    );
    expect(
      sent.some(
        ({ phone, message }) =>
          phone === customer && message.type === 'text' && message.text === 'We can call you.',
      ),
    ).toBe(true);
    expect(body(await text(owner, 'done ' + failed.code))).toContain('Handoff closed');

    const details = await text(owner, 'order ' + failed.code);
    expect(body(details)).toContain(customer);
    const {
      rows: [record],
    } = await pool.query<{ id: string }>('SELECT id FROM users WHERE phone=$1', [customer]);
    if (!record) throw new Error('Customer missing before erasure');
    const supplierCopies = () =>
      pool.query(
        "SELECT 1 FROM outbound_messages WHERE payload->'relatedCustomers' @> jsonb_build_array($1::bigint)",
        [record.id],
      );
    expect((await supplierCopies()).rowCount).toBeGreaterThan(0);
    expect(body(await change(customer, 'delete my data'))).toContain('have been deleted');
    expect((await supplierCopies()).rowCount).toBe(0);
    const orders = await pool.query('SELECT address_text,price FROM bookings WHERE code=$1', [
      failed.code,
    ]);
    expect(orders.rows).toEqual([{ address_text: null, price: failed.price }]);
    expect(
      (
        await pool.query(
          'SELECT 1 FROM admin_sessions WHERE user_id=(SELECT id FROM users WHERE phone=$1)',
          [owner],
        )
      ).rowCount,
    ).toBe(0);
  });

  it('keeps middle pages within WhatsApp’s ten-row list limit', async () => {
    await pool.query(
      "INSERT INTO areas (name) SELECT 'Extra area ' || n FROM generate_series(1,21) AS n",
    );
    const first = await text(owner, 'areas');
    const middle = await tap(owner, first, 'More results');
    const options = middle.find((reply) => reply.type === 'list')?.options;
    expect(options).toHaveLength(10);
    expect(options?.map(({ title }) => title)).toContain('Previous results');
    expect(options?.map(({ title }) => title)).toContain('More results');
  });
});

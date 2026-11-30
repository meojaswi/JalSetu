import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateSlots, policyFromConfig } from '../src/booking/index.js';
import { loadConfig } from '../src/config/load.js';
import type { ClientConfig } from '../src/config/schema.js';
import {
  expireCustomerSessions,
  handleCustomerMessage,
  type CustomerInput,
  type CustomerReply,
} from '../src/conversation/index.js';
import { migrate } from '../src/db/migrate.js';
import { createPool, withTransaction } from '../src/db/pool.js';
import { seed } from '../src/db/seed.js';
import { adminUrl, createTestDatabase } from './helpers/database.js';

const morning = new Date('2026-11-30T03:00:00Z');
const greet = { type: 'text', text: 'Hi' } as const;

function choose(replies: CustomerReply[], title: string): CustomerInput {
  for (const reply of replies) {
    if (reply.type === 'text') continue;
    const option = reply.options.find((entry) => entry.title === title);
    if (option) return { type: 'choice', id: option.id };
  }
  throw new Error(`Missing customer option: ${title}`);
}

describe.skipIf(!adminUrl)('customer conversations', () => {
  const config = loadConfig('config/sample.yaml');
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let pool: pg.Pool;

  beforeAll(async () => {
    database = await createTestDatabase();
    await migrate(database.url);
    pool = createPool(database.url, console.error);
    await seed(pool, config);
    await generateSlots(pool, policyFromConfig(config), morning);
  });

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  const send = (
    phone: string,
    input: CustomerInput,
    now = morning,
    settings: ClientConfig = config,
  ) =>
    withTransaction(pool, (client) => handleCustomerMessage(client, settings, phone, input, now));

  it('serializes choices, persists onboarding and lets a returning customer change language', async () => {
    const phone = '+919876543201';
    const first = await send(phone, greet);
    const hindi = choose(first, 'हिन्दी');
    const replies = await Promise.all([send(phone, hindi), send(phone, hindi)]);
    expect(replies.flat().filter(({ text }) => text.includes('अब मान्य नहीं'))).toHaveLength(1);
    expect(
      replies.flat().some(({ text }) => text.includes(config.business.privacy_notice_url)),
    ).toBe(true);

    const newPool = createPool(database.url, console.error);
    try {
      const menu = await withTransaction(newPool, (client) =>
        handleCustomerMessage(
          client,
          config,
          phone,
          { type: 'text', text: '  आशा सिंह  ' },
          morning,
        ),
      );
      const more = await send(phone, choose(menu, 'और विकल्प'));
      expect(more.at(-1)?.type).toBe('list');
      const languages = await send(phone, choose(more, 'भाषा बदलें'));
      const english = await send(phone, choose(languages, 'English'));
      expect(choose(english, 'Book Tanker')).toMatchObject({ type: 'choice' });
    } finally {
      await newPool.end();
    }
    const user = await pool.query('SELECT name, language FROM users WHERE phone = $1', [phone]);
    expect(user.rows).toEqual([{ name: 'आशा सिंह', language: 'en' }]);
  });

  it('expires old options, repeats an interrupted prompt and skips single-language selection', async () => {
    const phone = '+919876543202';
    const singleLanguage: ClientConfig = {
      ...config,
      languages: { default: 'en', enabled: ['en'] },
      conversation: { ...config.conversation, session_timeout_minutes: 2 },
    };
    const first = await send(phone, greet, morning, singleLanguage);
    expect(first.map(({ type }) => type)).toEqual(['text']);
    expect(first[0]?.text).toContain(config.business.privacy_notice_url);

    const media = await send(phone, { type: 'media' }, morning, singleLanguage);
    expect(media[0]?.text).toMatch(/send a text message/i);
    expect(media[1]).toEqual(first[0]);
    const menu = await send(phone, { type: 'text', text: 'Asha' }, morning, singleLanguage);
    const oldMore = choose(menu, 'More');
    const afterExpiry = new Date(morning.getTime() + 2 * 60_000);
    const expired = await send(phone, oldMore, afterExpiry, singleLanguage);
    expect(expired[0]?.text).toMatch(/expired/i);
    expect(choose(expired, 'More')).not.toEqual(oldMore);
    const more = await send(phone, choose(expired, 'More'), afterExpiry, singleLanguage);
    const options = more.find((reply) => reply.type === 'list')?.options;
    expect(options).toBeDefined();
    expect(options?.map(({ title }) => title)).not.toContain('Change Language');
  });

  async function register(phone: string) {
    await pool.query("INSERT INTO users (phone, name, language) VALUES ($1, 'Asha', 'en')", [
      phone,
    ]);
  }

  async function newBooking(phone: string, settings = config) {
    const act = (replies: CustomerReply[], title: string) =>
      send(phone, choose(replies, title), morning, settings);
    let screen = await send(phone, { type: 'text', text: 'book' }, morning, settings);
    screen = await act(screen, '5,000 L');
    await act(screen, 'New address');
    screen = await send(phone, { type: 'text', text: '27 Park Road' }, morning, settings);
    screen = await act(screen, 'Varthur');
    return { screen, act };
  }

  it('books, reprices, resumes a draft, reschedules and cancels using the real engine', async () => {
    const phone = '+919876543211';
    await register(phone);
    const { screen, act } = await newBooking(phone);
    const slots = await act(screen, 'Tomorrow');
    let summary = await act(await act(slots, '06:00–08:00'), 'Cash');
    expect(summary[0]?.text).toContain('₹1,100');
    const held = await pool.query<{ status: string }>(
      'SELECT b.status FROM bookings b JOIN users u ON u.id = b.user_id WHERE u.phone = $1',
      [phone],
    );
    expect(held.rows).toEqual([{ status: 'HELD' }]);
    await pool.query('UPDATE products SET price = 990 WHERE litres = 5000');
    summary = await act(summary, 'Confirm');
    expect(summary[0]?.text).toMatch(/price changed/);
    expect(summary.at(-1)?.text).toContain('₹1,190');

    const reopened = createPool(database.url, console.error);
    try {
      const confirmed = await withTransaction(reopened, (client) =>
        handleCustomerMessage(client, config, phone, choose(summary, 'Confirm'), morning),
      );
      const code = confirmed[0]?.text.match(/SG-\d+/)?.[0];
      expect(code).toBeDefined();
      expect(confirmed[0]?.text).toContain('confirmed');
      const oldConfirm = await act(summary, 'Confirm');
      expect(oldConfirm[0]?.text).toContain('expired');
      const list = await send(phone, { type: 'text', text: 'status' });
      let detail = await act(list, code ?? '');
      expect(detail[0]?.text).toContain('27 Park Road');
      const moveDates = await act(detail, 'Reschedule');
      const moveSlots = await act(moveDates, 'Tomorrow');
      const move = await act(moveSlots, '08:00–10:00');
      expect(move[0]?.text).toContain('price stays the same');
      detail = await act(move, 'Confirm');
      expect(detail[0]?.text).toContain(`${code} moved`);
      expect(detail.at(-1)?.text).toContain('₹1,190');
      const reason = await act(detail, 'Cancel');
      const confirm = await act(reason, 'Wrong details');
      const cancelled = await act(confirm, 'Confirm');
      expect(cancelled[0]?.text).toContain(`${code} is cancelled`);
      const past = await act(await act(cancelled, 'My Bookings'), 'Past bookings');
      expect(choose(past, code ?? '')).toMatchObject({ type: 'choice' });
      const written = await pool.query<{
        status: string;
        reschedule_count: number;
        cancel_reason: string;
        price: number;
      }>('SELECT status, reschedule_count, cancel_reason, price FROM bookings WHERE code = $1', [
        code,
      ]);
      expect(written.rows).toEqual([
        { status: 'CANCELLED', reschedule_count: 1, cancel_reason: 'wrong_details', price: 1190 },
      ]);
      const addresses = await pool.query<{ is_default: boolean }>(
        'SELECT is_default FROM addresses a JOIN users u ON u.id = a.user_id WHERE u.phone = $1',
        [phone],
      );
      expect(addresses.rows).toEqual([{ is_default: true }]);
      const saved = await act(await send(phone, { type: 'text', text: 'book' }), '5,000 L');
      expect(choose(saved, '27 Park Road')).toMatchObject({ type: 'choice' });
      const erase = await send(phone, { type: 'text', text: 'delete my data' });
      await act(erase, 'Confirm');
      const record = await pool.query<{ address_text: string | null; price: number }>(
        'SELECT address_text, price FROM bookings WHERE code = $1',
        [code],
      );
      expect(record.rows).toEqual([{ address_text: null, price: 1190 }]);
    } finally {
      await reopened.end();
    }
  });

  it('recovers when a slot fills without losing the draft and supports manual requests', async () => {
    const phone = '+919876543212';
    await register(phone);
    const manual: ClientConfig = {
      ...config,
      slots: { ...config.slots, hold_minutes: 0 },
      booking: { ...config.booking, confirmation_mode: 'manual' },
    };
    const { screen, act } = await newBooking(phone, manual);
    const slots = await act(screen, 'Tomorrow');
    const payment = await act(slots, '06:00–08:00');
    const summary = await act(payment, 'Cash');
    await pool.query(
      "UPDATE slots SET status = 'DISABLED' WHERE date = '2026-12-01' AND start_time = '06:00'",
    );
    const recovery = await act(summary, 'Confirm');
    expect(recovery[0]?.text).toContain('slot is no longer available');
    const nextSummary = await act(recovery, '08:00–10:00');
    expect(nextSummary[0]?.text).toContain('27 Park Road');
    const pending = await act(nextSummary, 'Confirm');
    expect(pending[0]?.text).toContain('supplier still needs to approve');
    const refused = await send(phone, { type: 'text', text: 'delete my data' });
    expect(refused[0]?.text).toContain('active bookings');
  });

  it('offers the next available dates when the selected date has no slots', async () => {
    const phone = '+919876543214';
    await register(phone);
    await pool.query("UPDATE slots SET status = 'DISABLED' WHERE date = '2026-11-30'");
    const { screen, act } = await newBooking(phone);
    const alternatives = await act(screen, 'Today');
    expect(alternatives[0]?.text).toContain('No slots are available on that date');
    expect(choose(alternatives, 'Tomorrow')).toMatchObject({ type: 'choice' });
  });

  it('releases an idle draft, pauses and resumes handoff, and erases stored personal data', async () => {
    const phone = '+919876543213';
    await register(phone);
    const short: ClientConfig = {
      ...config,
      conversation: { ...config.conversation, session_timeout_minutes: 1 },
    };
    const { screen, act } = await newBooking(phone, short);
    const available = await act(screen, 'Tomorrow');
    const payment = await act(available, '10:00–12:00');
    expect(choose(payment, 'Cash')).toMatchObject({ type: 'choice' });
    expect(
      await expireCustomerSessions(pool, short, new Date(morning.getTime() + 60_000)),
    ).toBeGreaterThanOrEqual(1);
    const old = await act(payment, 'Cash');
    expect(old[0]?.text).toContain('expired');

    const talk = await act(await act(old, 'More'), 'Talk to Us');
    expect(talk[0]?.text).toContain('bot is paused');
    const forwarded = await send(phone, { type: 'text', text: 'Please call me.' });
    expect(forwarded).toEqual([]);
    const restarted = await send(phone, { type: 'text', text: 'menu' });
    expect(choose(restarted, 'Book Tanker')).toMatchObject({ type: 'choice' });
    const stopped = await send(phone, { type: 'text', text: 'STOP' });
    expect(stopped[0]?.text).toContain('opted out');
    const profile = await pool.query<{ id: string; opted_out_at: Date }>(
      'SELECT id, opted_out_at FROM users WHERE phone = $1',
      [phone],
    );
    const id = profile.rows[0]?.id;
    expect(profile.rows[0]?.opted_out_at).toBeInstanceOf(Date);
    const erase = await send(phone, { type: 'text', text: 'delete my data' });
    const erased = await act(erase, 'Confirm');
    expect(erased[0]?.text).toContain('have been deleted');
    const identity = await pool.query('SELECT phone, name, language FROM users WHERE id = $1', [
      id,
    ]);
    expect(identity.rows).toEqual([{ phone: null, name: null, language: null }]);
    const logs = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM outbound_messages WHERE subject_user_id = $1 AND payload IS NOT NULL',
      [id],
    );
    expect(logs.rows).toEqual([{ n: 0 }]);
  });

  it('uses active catalogue rows and the supplier’s current holiday copy', async () => {
    const phone = '+919876543203';
    await pool.query(`INSERT INTO users (phone, name, language) VALUES ($1, 'Asha', 'en')`, [
      phone,
    ]);
    await pool.query(`UPDATE products SET price = 1234 WHERE litres = 5000`);
    await pool.query(`UPDATE products SET active = false WHERE litres = 10000`);
    await pool.query(`UPDATE areas SET active = false WHERE name = 'Whitefield'`);
    await pool.query(`INSERT INTO holidays (date) VALUES ('2026-11-30')`);
    await pool.query(`UPDATE settings SET value = $1 WHERE key = 'bot_copy'`, [
      JSON.stringify({ en: { holiday_message: 'Holiday schedule today.' } }),
    ]);

    const menu = await send(phone, greet);
    expect(menu[0]).toEqual({ type: 'text', text: 'Holiday schedule today.' });
    const more = await send(phone, choose(menu, 'More'));
    const prices = await send(phone, choose(more, 'Prices'));
    expect(prices[0]?.text).toContain('5,000 L — ₹1,234');
    expect(prices[0]?.text).not.toContain('10,000 L');
    const areas = await send(phone, choose(more, 'Service Areas'));
    expect(areas[0]?.text).toContain('Varthur (+₹200)');
    expect(areas[0]?.text).not.toContain('Whitefield');
  });

  it('leaves blocked customers and supplier numbers out of the customer flow', async () => {
    const blocked = '+919876543204';
    const owner = config.roles.owners[0]!;
    await pool.query('INSERT INTO users (phone, blocked) VALUES ($1, true)', [blocked]);
    expect(await send(blocked, greet)).toEqual([]);
    expect(await send(owner, greet)).toEqual([]);
    const { rowCount } = await pool.query(
      'SELECT 1 FROM conversations c JOIN users u ON c.user_id = u.id WHERE u.phone IN ($1, $2)',
      [blocked, owner],
    );
    expect(rowCount).toBe(0);
  });
});

import { createHmac } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateSlots, policyFromConfig } from '../src/booking/index.js';
import { createWhatsAppChannel, type WhatsAppTransport } from '../src/channel/index.js';
import { loadConfig } from '../src/config/load.js';
import { migrate } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { seed } from '../src/db/seed.js';
import { buildServer } from '../src/http/server.js';
import { createLogger } from '../src/logging/logger.js';
import { adminUrl, createTestDatabase } from './helpers/database.js';

describe.skipIf(!adminUrl)('WhatsApp customer booking', () => {
  const config = loadConfig('config/sample.yaml');
  const credentials = {
    apiVersion: 'v27.0',
    appSecret: 'test-app-secret',
    accessToken: 'test-access',
    verifyToken: 'test-verify',
  };
  const sent: { phone: string; message: Parameters<WhatsAppTransport['send']>[1] }[] = [];
  const fake: WhatsAppTransport = {
    send(phone, message) {
      sent.push({ phone, message });
      return Promise.resolve(`fake-outbound-${sent.length}`);
    },
  };
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildServer>;
  let channel: ReturnType<typeof createWhatsAppChannel>;
  const customer = '919876543220';
  let sequence = 0;
  let taps = 0;
  let lastWebhook = '';
  const log: string[] = [];

  function start() {
    channel = createWhatsAppChannel(pool, config, credentials, fake);
    app = buildServer({
      logger: createLogger('info', { write: (line: string) => log.push(line) }),
      checkDatabase: () => pool.query('SELECT 1'),
      registerChannel: channel.register,
    });
  }

  beforeAll(async () => {
    database = await createTestDatabase();
    await migrate(database.url);
    pool = createPool(database.url, console.error);
    await seed(pool, config);
    await generateSlots(pool, policyFromConfig(config), new Date());
    start();
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await database?.drop();
  });

  function signedPost(payload: string, authenticated = true) {
    const digest = createHmac('sha256', authenticated ? credentials.appSecret : 'different')
      .update(payload)
      .digest('hex');
    return app.inject({
      method: 'POST',
      url: '/webhook',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${digest}` },
      payload,
    });
  }

  async function drain() {
    await channel.jobs[0]?.run();
    await channel.jobs[1]?.run();
  }

  function receive(from: string, fields: Record<string, unknown>) {
    lastWebhook = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: config.whatsapp.phone_number_id },
                messages: [{ id: `fake-inbound-${++sequence}`, from, ...fields }],
              },
            },
          ],
        },
      ],
    });
    return signedPost(lastWebhook);
  }

  async function sendText(body: string, from = customer) {
    expect((await receive(from, { type: 'text', text: { body } })).statusCode).toBe(200);
    await drain();
  }

  async function tap(title: string) {
    const latest = sent.findLast(
      ({ phone, message }) =>
        phone === '+' + customer && (message.type === 'buttons' || message.type === 'list'),
    )?.message;
    if (latest?.type !== 'buttons' && latest?.type !== 'list')
      throw new Error('Missing customer menu');
    taps += latest.type === 'list' ? 2 : 1;
    const option = latest.options.find((choice) => choice.title === title);
    if (!option) throw new Error(`Missing option ${title} in ${latest.text}`);
    const type = latest.type === 'list' ? 'list_reply' : 'button_reply';
    expect(
      (await receive(customer, { type: 'interactive', interactive: { [type]: { id: option.id } } }))
        .statusCode,
    ).toBe(200);
    await drain();
  }

  it('verifies the webhook and carries a real booking through deduplicated inbound and outbound messages', async () => {
    const result = await app.inject({
      method: 'GET',
      url: '/webhook?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=12345',
    });
    expect(result.statusCode).toBe(200);
    expect(result.body).toBe('12345');
    expect(log.join('')).not.toContain(credentials.verifyToken);
    expect((await signedPost('{}', false)).statusCode).toBe(401);

    await sendText('Hi');
    await tap('English');
    await sendText('Asha');
    await tap('Book Tanker');
    await tap('5,000 L');
    await tap('New address');
    await sendText('27 Park Road');
    await tap('Varthur');
    await tap('Tomorrow');
    await tap('06:00–08:00');
    await tap('Cash');
    await app.close();
    await pool.end();
    pool = createPool(database.url, console.error);
    start();
    await tap('Confirm');
    const customerText = sent
      .filter(({ phone }) => phone === '+' + customer)
      .flatMap(({ message }) => (message.type === 'text' ? [message.text] : []));
    expect(customerText.some((text) => /Booking SG-\d+ confirmed/.test(text))).toBe(true);
    const supplier = config.roles.owners[0];
    expect(
      sent.some(
        ({ phone, message }) =>
          phone === supplier &&
          message.type === 'template' &&
          message.template.name === 'supplier_new_booking',
      ),
    ).toBe(true);
    const count = sent.length;
    expect((await signedPost(lastWebhook)).statusCode).toBe(200);
    await drain();
    expect(sent).toHaveLength(count);
    const persisted = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM bookings WHERE status = 'CONFIRMED'",
    );
    expect(persisted.rows).toEqual([{ count: 1 }]);
  });

  it('books again in eight WhatsApp taps with a saved address', async () => {
    await sendText('Hi');
    taps = 0;
    await tap('Book Tanker');
    await tap('5,000 L');
    await tap('27 Park Road');
    await tap('Tomorrow');
    await tap('08:00–10:00');
    await tap('Cash');
    await tap('Confirm');
    expect(taps).toBeLessThanOrEqual(8);
    const persisted = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM bookings WHERE status = 'CONFIRMED'",
    );
    expect(persisted.rows).toEqual([{ count: 2 }]);
  });

  it('relays a supplier reply and ends the handoff', async () => {
    await sendText('Hi');
    await tap('More');
    await tap('Talk to Us');
    const supplier = config.roles.owners[0]?.slice(1) ?? '';
    await sendText(`reply +${customer} We can call you shortly.`, supplier);
    expect(
      sent.some(
        ({ phone, message }) =>
          phone === '+' + customer &&
          message.type === 'text' &&
          message.text === 'We can call you shortly.',
      ),
    ).toBe(true);
    await sendText(`done +${customer}`, supplier);
    const result = await pool.query<{ handoff_until: Date | null }>(
      'SELECT c.handoff_until FROM conversations c JOIN users u ON c.user_id = u.id WHERE u.phone = $1',
      ['+' + customer],
    );
    expect(result.rows).toEqual([{ handoff_until: null }]);
  });
});

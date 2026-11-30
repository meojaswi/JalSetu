import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { BookingEngine, policyFromConfig } from '../booking/index.js';
import type { ClientConfig, Language } from '../config/schema.js';
import { withTransaction } from '../db/pool.js';
import { t, type MessageKey } from '../i18n/index.js';
import {
  advanceBooking,
  bookingScreen,
  discardDraft,
  isBookingStep,
  isDraft,
  startBooking,
  type BookingStep,
  type DraftContext,
  type Flow,
  type ScreenOption,
} from './booking-flow.js';
import {
  choiceId,
  choicesFor,
  hasLanguageChoice,
  showAreas,
  showPrices,
  showStep,
  type CustomerReply,
  type Step as MenuStep,
} from './replies.js';
import { eraseCustomer, hasActiveBookings, optOut, relayToSuppliers } from './support.js';

export type { CustomerReply } from './replies.js';

export type CustomerInput =
  { type: 'text'; text: string } | { type: 'choice'; id: string } | { type: 'media' };

type Step = MenuStep | BookingStep | 'delete_confirm';

interface Customer {
  id: string;
  role: string;
  blocked: boolean;
  name: string | null;
  language: string | null;
}

interface Session {
  state: Step;
  flow_id: string | null;
  context: DraftContext;
  expires_at: Date | null;
  handoff_until: Date | null;
}

interface Turn {
  step: Step;
  data: DraftContext;
  language?: Language;
  name?: string;
  notices?: CustomerReply[];
  handoffUntil?: Date | null;
  quiet?: boolean;
  erased?: boolean;
}

const menuKeywords = new Set(['hi', 'hello', 'menu', 'help', 'नमस्ते', 'मेनू', 'मदद']);
const bookKeywords = new Set(['book', 'बुक', 'बुकिंग']);
const cancelKeywords = new Set(['cancel', 'रद्द']);
const statusKeywords = new Set(['status', 'स्थिति']);
const stopKeywords = new Set(['stop', 'बंद करें']);
const deleteKeywords = new Set(['delete my data', 'मेरा डेटा मिटाएँ', 'मेरा डेटा मिटाएं']);
const handoffKeywords = new Set(['human', 'talk to us', 'हमसे बात करें']);

function notice(
  flow: Flow,
  key: MessageKey,
  params: Record<string, string | number> = {},
): CustomerReply {
  return { type: 'text', text: t(flow.language, key, params) };
}

function withNotice(turn: Turn, reply: CustomerReply): Turn {
  return { ...turn, notices: [reply, ...(turn.notices ?? [])] };
}

function menu(): Turn {
  return { step: 'menu', data: {} };
}

async function beginHandoff(flow: Flow, turn: Turn, phone: string, key: string): Promise<Turn> {
  if (flow.testOwnerId !== undefined) {
    return withNotice(
      turn,
      notice(flow, 'menu.contact', {
        business: flow.config.business.name,
        phone: flow.config.business.contact_phone,
      }),
    );
  }
  if (flow.config.features.human_handoff && (await relayToSuppliers(flow, phone, key))) {
    await discardDraft(flow, turn.data);
    return {
      ...withNotice(menu(), notice(flow, 'handoff.started')),
      quiet: true,
      handoffUntil: new Date(
        flow.now.getTime() + flow.config.conversation.handoff_minutes * 60_000,
      ),
    };
  }
  return withNotice(
    turn,
    notice(flow, 'menu.contact', {
      business: flow.config.business.name,
      phone: flow.config.business.contact_phone,
    }),
  );
}

async function privacyTurn(flow: Flow, turn: Turn, erase: boolean): Promise<Turn> {
  await discardDraft(flow, turn.data);
  const reset = { ...menu(), handoffUntil: null };
  if (await hasActiveBookings(flow)) return withNotice(reset, notice(flow, 'privacy.active'));
  if (!erase) return { ...reset, step: 'delete_confirm' };
  await eraseCustomer(flow);
  return { ...withNotice(reset, notice(flow, 'privacy.deleted')), erased: true };
}

async function menuChoice(
  flow: Flow,
  turn: Turn,
  value: string,
  phone: string,
  key: string,
): Promise<Turn> {
  switch (value) {
    case 'en':
    case 'hi':
      return {
        step: turn.step === 'onboarding_language' ? 'name' : 'menu',
        language: value,
        data: {},
      };
    case 'menu':
      return menu();
    case 'more':
      return { step: 'more', data: {} };
    case 'language':
      return { step: 'language', data: {} };
    case 'prices':
      return { ...turn, notices: await showPrices(flow.db, flow.language) };
    case 'areas':
      return { ...turn, notices: await showAreas(flow.db, flow.language) };
    case 'contact':
      return beginHandoff(flow, turn, phone, key);
    case 'book':
      return startBooking(flow);
    case 'bookings':
    case 'status':
      return { step: 'bookings', data: {} };
    default:
      return withNotice(turn, notice(flow, 'common.expiredOption'));
  }
}

function optionValue(
  config: ClientConfig,
  session: Session | undefined,
  id: string,
): string | null {
  if (!session?.flow_id) return null;
  const prefix = choiceId(session.flow_id, session.state, '');
  if (!id.startsWith(prefix)) return null;
  const value = id.slice(prefix.length);
  const offered =
    session.context.offered ??
    (!isBookingStep(session.state) && session.state !== 'delete_confirm'
      ? choicesFor(config, session.state).map((choice) => choice.value)
      : []);
  return offered.includes(value) ? value : null;
}

async function resolveTurn(
  flow: Flow,
  customer: Customer,
  session: Session | undefined,
  input: CustomerInput,
  phone: string,
  key: string,
): Promise<Turn> {
  const needsLanguage =
    !flow.config.languages.enabled.some((value) => value === customer.language) &&
    hasLanguageChoice(flow.config);
  const step =
    session?.state ?? (customer.name ? 'menu' : needsLanguage ? 'onboarding_language' : 'name');
  const turn: Turn = { step, data: session?.context ?? {} };
  const text = input.type === 'text' ? input.text.trim() : '';
  const keyword = text.normalize('NFC').toLowerCase();
  if (stopKeywords.has(keyword)) {
    await discardDraft(flow, turn.data);
    await optOut(flow);
    return {
      ...withNotice(menu(), notice(flow, 'privacy.optOut')),
      quiet: true,
      handoffUntil: null,
    };
  }
  if (deleteKeywords.has(keyword)) return privacyTurn(flow, turn, false);

  if (session?.handoff_until && session.handoff_until > flow.now) {
    if (keyword === 'menu' || keyword === 'मेनू') return { ...menu(), handoffUntil: null };
    if (input.type === 'text' && text) {
      await relayToSuppliers(flow, phone, key, text);
      return { ...turn, quiet: true };
    }
    return {
      ...withNotice(
        turn,
        notice(flow, 'handoff.media', {
          phone: flow.config.business.contact_phone,
        }),
      ),
      quiet: true,
    };
  }
  if (handoffKeywords.has(keyword)) return beginHandoff(flow, turn, phone, key);

  if (input.type === 'media') return withNotice(turn, notice(flow, 'common.unsupportedMedia'));
  if (input.type === 'choice') {
    const value = optionValue(flow.config, session, input.id);
    if (!value || !session?.flow_id) return withNotice(turn, notice(flow, 'common.expiredOption'));
    if (step === 'delete_confirm')
      return value === 'confirm' ? privacyTurn(flow, turn, true) : menu();
    if (isBookingStep(step)) return advanceBooking(flow, step, turn.data, value, session.flow_id);
    return menuChoice(flow, turn, value, phone, key);
  }

  if (menuKeywords.has(keyword)) {
    if (!customer.name) return turn;
    await discardDraft(flow, turn.data);
    return menu();
  }
  if (customer.name && bookKeywords.has(keyword)) {
    await discardDraft(flow, turn.data);
    return startBooking(flow);
  }
  if (customer.name && cancelKeywords.has(keyword)) {
    await discardDraft(flow, turn.data);
    return isDraft(step)
      ? withNotice(menu(), notice(flow, 'flow.cancelDraft'))
      : { step: 'bookings', data: { cancelOnly: true } };
  }
  const code = /^(?:status|स्थिति)\s+([a-z]{2,6}-\d+)$/iu.exec(text)?.[1];
  if (customer.name && (statusKeywords.has(keyword) || code)) {
    await discardDraft(flow, turn.data);
    if (!code) return { step: 'bookings', data: {} };
    const booking = await flow.engine.getBookingByCode(code);
    return booking?.userId === flow.userId
      ? { step: 'detail', data: { bookingId: booking.id } }
      : withNotice({ step: 'bookings', data: {} }, notice(flow, 'flow.bookingMissing'));
  }
  if (!session) return turn;
  if (step === 'address_text') {
    if (!text || [...text].length > 400)
      return withNotice(turn, notice(flow, 'flow.addressInvalid'));
    return { step: 'area', data: { ...turn.data, addressText: text, saveAddress: true } };
  }
  if (step === 'name') {
    if ([...text].length > 100 || !text || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)) {
      return withNotice(turn, notice(flow, 'customer.invalidName'));
    }
    return { ...menu(), name: text };
  }
  return withNotice(turn, notice(flow, 'common.notUnderstood'));
}

function displayOptions(
  flow: Flow,
  step: Step,
  flowId: string,
  body: string,
  choices: ScreenOption[],
  list?: boolean,
): CustomerReply[] {
  if (choices.length === 0) return [{ type: 'text', text: body }];
  const options = choices.map(({ value, ...label }) => ({
    ...label,
    id: choiceId(flowId, step, value),
  }));
  const heading = t(flow.language, 'menu.chooseOption');
  const long = [...body].length > 1024;
  const text = long ? heading : body;
  const controls: CustomerReply =
    list || options.length > 3
      ? { type: 'list', text, button: heading, options }
      : { type: 'buttons', text, options };
  return long ? [{ type: 'text', text: body }, controls] : [controls];
}

async function render(flow: Flow, turn: Turn, flowId: string): Promise<CustomerReply[]> {
  if (turn.quiet) return [];
  if (turn.step === 'delete_confirm') {
    return displayOptions(flow, turn.step, flowId, t(flow.language, 'privacy.deletePrompt'), [
      { value: 'confirm', title: t(flow.language, 'common.confirm') },
      { value: 'menu', title: t(flow.language, 'common.cancel') },
    ]);
  }
  if (isBookingStep(turn.step)) {
    const screen = await bookingScreen(flow, turn.step, turn.data);
    return displayOptions(flow, turn.step, flowId, screen.text, screen.choices ?? [], screen.list);
  }
  return showStep(flow.db, flow.config, turn.step, flow.language, flowId, flow.now);
}

/** Call for an authenticated customer inside a transaction, then enqueue the reply before commit. */
export async function handleCustomerMessage(
  client: pg.PoolClient,
  config: ClientConfig,
  phone: string,
  input: CustomerInput,
  now = new Date(),
  messageId: string = randomUUID(),
  testOwnerId?: number,
): Promise<CustomerReply[]> {
  if (testOwnerId === undefined) {
    await client.query('INSERT INTO users (phone) VALUES ($1) ON CONFLICT (phone) DO NOTHING', [
      phone,
    ]);
  }
  const {
    rows: [customer],
  } = await client.query<Customer>(
    'SELECT id, role, blocked, name, language FROM users WHERE ' +
      (testOwnerId === undefined ? 'phone = $1' : 'test_owner_id = $1') +
      ' FOR UPDATE',
    [testOwnerId ?? phone],
  );
  if (!customer || customer.blocked || customer.role !== 'customer') return [];
  const flow: Flow = {
    db: client,
    config,
    now,
    engine: new BookingEngine(client, policyFromConfig(config), () => now),
    userId: Number(customer.id),
    ...(testOwnerId === undefined ? {} : { testOwnerId }),
    language:
      config.languages.enabled.find((language) => language === customer.language) ??
      config.languages.default,
  };
  const {
    rows: [session],
  } = await client.query<Session>(
    'SELECT state, flow_id, context, expires_at, handoff_until FROM conversations WHERE user_id = $1',
    [customer.id],
  );
  const paused = session?.handoff_until && session.handoff_until > now;
  const active =
    session?.flow_id && ((session.expires_at && session.expires_at > now) || paused)
      ? session
      : undefined;
  if (session && !active) await discardDraft(flow, session.context);
  const turn = await resolveTurn(flow, customer, active, input, phone, messageId);
  if (turn.erased) return turn.notices ?? [];
  if (turn.step === 'menu' && !customer.name && !turn.name) {
    turn.step = !customer.language && hasLanguageChoice(config) ? 'onboarding_language' : 'name';
  }
  flow.language = turn.language ?? flow.language;
  const flowId =
    active?.state === turn.step && turn.data === active.context && active.flow_id
      ? active.flow_id
      : randomUUID();
  const replies = await render(flow, turn, flowId);
  const prefix = choiceId(flowId, turn.step, '');
  const offered = replies.flatMap((reply) =>
    reply.type === 'text' ? [] : reply.options.map((choice) => choice.id.slice(prefix.length)),
  );
  const expiresAt = new Date(now.getTime() + config.conversation.session_timeout_minutes * 60_000);
  const savedLanguage = turn.step === 'onboarding_language' ? null : flow.language;
  if (turn.name !== undefined || (savedLanguage !== null && savedLanguage !== customer.language)) {
    await client.query(
      'UPDATE users SET name = COALESCE($2, name), language = COALESCE($3, language) WHERE id = $1',
      [customer.id, turn.name ?? null, savedLanguage],
    );
  }
  await client.query(
    `INSERT INTO conversations (user_id, state, flow_id, context, last_inbound_at, expires_at, handoff_until, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $5)
     ON CONFLICT (user_id) DO UPDATE SET state = EXCLUDED.state, flow_id = EXCLUDED.flow_id, context = EXCLUDED.context,
       last_inbound_at = EXCLUDED.last_inbound_at, expires_at = EXCLUDED.expires_at, handoff_until = EXCLUDED.handoff_until,
       updated_at = EXCLUDED.updated_at`,
    [
      customer.id,
      turn.step,
      flowId,
      JSON.stringify({ ...turn.data, offered }),
      now,
      expiresAt,
      turn.handoffUntil !== undefined ? turn.handoffUntil : paused ? session.handoff_until : null,
    ],
  );
  return [...(turn.notices ?? []), ...replies];
}

/** Expires idle drafts and releases holds even if the customer never sends another message. */
export async function expireCustomerSessions(
  pool: pg.Pool,
  config: ClientConfig,
  now = new Date(),
): Promise<number> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<{ id: string; context: DraftContext }>(
      `SELECT u.id, c.context FROM conversations c JOIN users u ON u.id = c.user_id
       WHERE c.expires_at <= $1 AND (c.handoff_until IS NULL OR c.handoff_until <= $1) AND u.role = 'customer'
       ORDER BY u.id LIMIT 100 FOR UPDATE OF u SKIP LOCKED`,
      [now],
    );
    const engine = new BookingEngine(client, policyFromConfig(config), () => now);
    for (const { id, context } of rows) {
      if (context.holdId !== undefined) await engine.releaseHold(context.holdId, Number(id));
      await client.query(
        `UPDATE conversations SET state = 'menu', flow_id = NULL, context = '{}', expires_at = NULL,
           handoff_until = NULL, updated_at = $2 WHERE user_id = $1`,
        [id, now],
      );
    }
    return rows.length;
  });
}

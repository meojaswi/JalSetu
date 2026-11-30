import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { BookingEngine, policyFromConfig } from '../booking/index.js';
import { localDate } from '../booking/time.js';
import type { ClientConfig } from '../config/schema.js';
import {
  handleCustomerMessage,
  type CustomerInput,
  type CustomerReply,
} from '../conversation/index.js';
import { enqueueReply } from '../notifications/outbox.js';
import { command, commit, mainMenu } from './commands.js';
import { orderSearch } from './orders.js';
import { allowed, type Role } from './permissions.js';
import { audit, copy, message, type Admin, type Change, type Screen } from './types.js';

interface Session {
  token: string;
  commands: string[];
  input?: string;
  change?: Change;
  relatedCustomers?: number[];
}

interface AdminResult {
  replies: CustomerReply[];
  relatedCustomers: number[];
}

interface Supplier {
  id: string;
  role: Role;
  blocked: boolean;
  language: string | null;
  customer_test_mode: boolean;
}

async function switchMode(ctx: Admin, test: boolean): Promise<CustomerReply[]> {
  if (test) {
    await ctx.db.query(
      'INSERT INTO users (test_owner_id) VALUES ($1) ON CONFLICT (test_owner_id) DO NOTHING',
      [ctx.id],
    );
  } else {
    const {
      rows: [test],
    } = await ctx.db.query<{ id: string; context: { holdId?: number } | null }>(
      'SELECT u.id, c.context FROM users u LEFT JOIN conversations c ON c.user_id=u.id WHERE u.test_owner_id=$1 FOR UPDATE OF u',
      [ctx.id],
    );
    if (test?.context?.holdId !== undefined)
      await ctx.engine.releaseHold(test.context.holdId, Number(test.id));
    if (test) await ctx.db.query('DELETE FROM conversations WHERE user_id=$1', [test.id]);
  }
  await ctx.db.query('UPDATE users SET customer_test_mode=$2 WHERE id=$1', [ctx.id, test]);
  await ctx.db.query('DELETE FROM admin_sessions WHERE user_id=$1', [ctx.id]);
  await audit(ctx, 'switch_mode', 'user', ctx.id, { test: !test }, { test });
  return [{ type: 'text', text: copy(ctx, test ? 'admin.testStarted' : 'admin.testEnded') }];
}

async function relay(
  ctx: Admin,
  action: string,
  targetText: string,
  body: string,
): Promise<Screen> {
  if (!allowed(ctx.role, 'relay')) return message(ctx, 'admin.denied');
  const match = orderSearch(targetText);
  if (!match || (action === 'reply' && (!body || [...body].length > 3000)))
    return message(ctx, 'admin.invalid');
  const {
    rows: [target],
  } = await ctx.db.query<{ id: string; phone: string; can_reply: boolean }>(
    "SELECT u.id,u.phone,EXISTS(SELECT 1 FROM inbound_messages i WHERE i.user_id=u.id AND i.received_at > $3::timestamptz - interval '24 hours') AS can_reply" +
      ' FROM users u JOIN conversations c ON c.user_id=u.id' +
      " WHERE u.phone IS NOT NULL AND u.role='customer' AND NOT u.blocked AND c.handoff_until>$3" +
      ' AND (u.phone=$1 OR EXISTS(SELECT 1 FROM bookings b WHERE b.user_id=u.id AND b.code=$2 AND NOT b.is_test))' +
      ' FOR NO KEY UPDATE OF u',
    [match.phone, match.code, ctx.now],
  );
  if (!target) return message(ctx, 'handoff.notActive');
  if (action === 'done') {
    await ctx.db.query(
      'UPDATE conversations SET handoff_until=NULL,updated_at=$2 WHERE user_id=$1',
      [target.id, ctx.now],
    );
    await audit(ctx, 'end_handoff', 'conversation', target.id, { active: true }, { active: false });
    return message(ctx, 'handoff.done');
  }
  if (!target.can_reply)
    return {
      ...message(ctx, 'handoff.windowClosed', { phone: target.phone }),
      relatedCustomers: [Number(target.id)],
    };
  await enqueueReply(
    ctx.db,
    target.id,
    'relay:' + ctx.messageId,
    {
      reply: { type: 'text', text: body },
      essential: true,
    },
    Number(target.id),
  );
  await audit(ctx, 'relay', 'conversation', target.id, null, null);
  return message(ctx, 'handoff.sent');
}

async function show(ctx: Admin, screen: Screen): Promise<AdminResult> {
  const token = randomUUID();
  const choices = screen.choices ?? [];
  const state: Session = {
    token,
    commands: choices.map(({ command }) => command),
    ...(screen.input ? { input: screen.input } : {}),
    ...(screen.change ? { change: screen.change } : {}),
    ...(screen.relatedCustomers ? { relatedCustomers: screen.relatedCustomers } : {}),
  };
  if (state.commands.length || state.input || state.change) {
    await ctx.db.query(
      'INSERT INTO admin_sessions(user_id,context,expires_at) VALUES($1,$2,$3)' +
        ' ON CONFLICT(user_id) DO UPDATE SET context=excluded.context,expires_at=excluded.expires_at',
      [
        ctx.id,
        JSON.stringify(state),
        new Date(ctx.now.getTime() + ctx.config.conversation.session_timeout_minutes * 60_000),
      ],
    );
  } else {
    await ctx.db.query('DELETE FROM admin_sessions WHERE user_id=$1', [ctx.id]);
  }
  const relatedCustomers = screen.relatedCustomers ?? [];
  if (!choices.length) return { replies: [{ type: 'text', text: screen.text }], relatedCustomers };
  const options = choices.map(({ title, description }, index) => ({
    id: 'a:' + token + ':' + index,
    title,
    ...(description ? { description } : {}),
  }));
  const replies: CustomerReply[] = [];
  const caption = copy(ctx, 'menu.chooseOption');
  const long = [...screen.text].length > 1024;
  if (long) replies.push({ type: 'text', text: screen.text });
  const text = long ? caption : screen.text;
  replies.push(
    options.length <= 3 && !options.some((option) => option.description)
      ? { type: 'buttons', text, options }
      : { type: 'list', text, button: caption, options },
  );
  return { replies, relatedCustomers };
}

const globalCommands = new Set(['menu', 'admin', 'help', 'मेनू', 'मदद']);
const handoffPattern = /^(reply|done)\s+(\S+)(?:\s+([\s\S]+))?$/i;

function selectedCommand(session: Session | undefined, id: string): string | undefined {
  const parsed = /^a:([a-f\d-]{36}):(\d{1,2})$/.exec(id);
  if (!session || !parsed || session.token !== parsed[1]) return undefined;
  return session.commands[Number(parsed[2])];
}

/** Dispatches authenticated supplier turns inside the same transaction as the inbox and outbox. */
export async function handleAdminMessage(
  db: pg.PoolClient,
  config: ClientConfig,
  userId: string,
  phone: string,
  input: CustomerInput,
  messageId: string,
  now = new Date(),
): Promise<AdminResult> {
  // Serialize supplier configuration writes and re-read the role after acquiring the lock.
  await db.query("SELECT pg_advisory_xact_lock(hashtext('jalsetu.supplier_admin'))");
  const {
    rows: [supplier],
  } = await db.query<Supplier>(
    'SELECT id,role,blocked,language,customer_test_mode FROM users WHERE id=$1 AND phone=$2 FOR NO KEY UPDATE',
    [userId, phone],
  );
  if (!supplier || supplier.blocked || !allowed(supplier.role, 'orders')) {
    return { replies: [], relatedCustomers: [] };
  }
  const ctx: Admin = {
    db,
    config,
    now,
    today: localDate(now, config.business.timezone),
    messageId,
    id: Number(supplier.id),
    role: supplier.role,
    language:
      config.languages.enabled.find((item) => item === supplier.language) ??
      config.languages.default,
    engine: new BookingEngine(db, policyFromConfig(config), () => now),
  };
  const raw = input.type === 'text' ? input.text.trim() : '';
  const keyword = raw.toLowerCase();
  if (supplier.customer_test_mode) {
    if (keyword === 'admin') {
      const notice = await switchMode(ctx, false);
      const result = await show(ctx, mainMenu(ctx));
      return { ...result, replies: [...notice, ...result.replies] };
    }
    const replies = await handleCustomerMessage(db, config, phone, input, now, messageId, ctx.id);
    return { replies, relatedCustomers: [] };
  }
  if (keyword === 'customer' && allowed(ctx.role, 'ownBooking')) {
    const replies = [
      ...(await switchMode(ctx, true)),
      ...(await handleCustomerMessage(
        db,
        config,
        phone,
        { type: 'text', text: 'menu' },
        now,
        messageId,
        ctx.id,
      )),
    ];
    return { replies, relatedCustomers: [] };
  }
  const {
    rows: [persisted],
  } = await db.query<{ context: Session }>(
    'SELECT context FROM admin_sessions WHERE user_id=$1 AND expires_at>$2',
    [userId, now],
  );
  const session = persisted?.context;
  const selected = input.type === 'choice' ? selectedCommand(session, input.id) : undefined;
  if (input.type === 'choice' && !selected) {
    return {
      replies: [{ type: 'text', text: copy(ctx, 'common.expiredOption') }],
      relatedCustomers: [],
    };
  }
  if (input.type === 'media')
    return {
      replies: [{ type: 'text', text: copy(ctx, 'common.unsupportedMedia') }],
      relatedCustomers: [],
    };
  const handoff = !selected && handoffPattern.exec(raw);
  if (handoff && handoff[1] && handoff[2]) {
    return show(
      ctx,
      await relay(ctx, handoff[1].toLowerCase(), handoff[2], handoff[3]?.trim() ?? ''),
    );
  }
  const text =
    selected ?? (session?.input && !globalCommands.has(keyword) ? session.input + ' ' + raw : raw);
  if (text.toLowerCase() === 'confirm') {
    return session?.change
      ? show(ctx, await commit(ctx, session.change))
      : {
          replies: [{ type: 'text', text: copy(ctx, 'common.expiredOption') }],
          relatedCustomers: [],
        };
  }
  return show(ctx, await command(ctx, text));
}

import { z } from 'zod';
import type { CustomerReply } from '../conversation/index.js';
import type { TemplateFallback } from '../notifications/outbox.js';

export interface WhatsAppCredentials {
  apiVersion: string;
  appSecret: string;
  verifyToken: string;
  accessToken: string;
}

export interface WhatsAppTransport {
  send: (
    phone: string,
    message: CustomerReply | { type: 'template'; template: TemplateFallback },
  ) => Promise<string>;
}

export class TransportFailure extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

function shorten(value: string, limit: number): string {
  const characters = [...value];
  return characters.length <= limit ? value : characters.slice(0, limit - 1).join('') + '…';
}

export function toWhatsAppMessage(
  phone: string,
  message: Parameters<WhatsAppTransport['send']>[1],
) {
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to: phone.slice(1) };
  if (message.type === 'text') {
    return { ...base, type: 'text', text: { body: message.text, preview_url: false } };
  }
  if (message.type === 'template') {
    const { name, language, parameters } = message.template;
    return {
      ...base,
      type: 'template',
      template: {
        name,
        language: { code: language },
        ...(parameters.length
          ? {
              components: [
                { type: 'body', parameters: parameters.map((text) => ({ type: 'text', text })) },
              ],
            }
          : {}),
      },
    };
  }
  const body = { text: shorten(message.text, 1024) };
  if (message.type === 'buttons') {
    return {
      ...base,
      type: 'interactive',
      interactive: {
        type: 'button',
        body,
        action: {
          buttons: message.options.map(({ id, title }) => ({
            type: 'reply',
            reply: { id, title: shorten(title, 20) },
          })),
        },
      },
    };
  }
  return {
    ...base,
    type: 'interactive',
    interactive: {
      type: 'list',
      body,
      action: {
        button: shorten(message.button, 20),
        sections: [
          {
            rows: message.options.map(({ id, title, description }) => ({
              id,
              title: shorten(title, 24),
              ...(description ? { description: shorten(description, 72) } : {}),
            })),
          },
        ],
      },
    },
  };
}

const accepted = z.object({ messages: z.array(z.object({ id: z.string().min(1) })).min(1) });

export function cloudTransport(
  phoneNumberId: string,
  credentials: WhatsAppCredentials,
): WhatsAppTransport {
  const url = `https://graph.facebook.com/${credentials.apiVersion}/${encodeURIComponent(phoneNumberId)}/messages`;
  return {
    async send(phone, message) {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credentials.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(toWhatsAppMessage(phone, message)),
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new TransportFailure(
          `WhatsApp HTTP ${response.status}`,
          response.status === 429 || response.status >= 500,
        );
      }
      const result = accepted.safeParse(await response.json());
      const id = result.success ? result.data.messages[0]?.id : undefined;
      if (!id) throw new TransportFailure('WhatsApp response missing message ID', false);
      return id;
    },
  };
}

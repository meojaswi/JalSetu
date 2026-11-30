// First draft of copy. Flows add their own keys in milestones 1.4 and 1.5.
export const en = {
  'menu.greeting': '🙏 Welcome to {business}!\nHow can we help you today?',
  'menu.book': 'Book Tanker',
  'menu.myBookings': 'My Bookings',
  'menu.more': 'More',
  'menu.checkStatus': 'Check Status',
  'menu.prices': 'Prices',
  'menu.areas': 'Service Areas',
  'menu.talk': 'Talk to Us',
  'menu.language': 'Change Language',
  'common.confirm': 'Confirm',
  'common.change': 'Change',
  'common.cancel': 'Cancel',
  'common.expiredOption': 'That option has expired.',
  'common.notUnderstood': 'Sorry, I did not understand. Please choose an option.',
} as const;

export type MessageKey = keyof typeof en;
export type Catalogue = Record<MessageKey, string>;

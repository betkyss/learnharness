// The Telegram bridge: a single-user bot that works the board — create tickets, read cards, approve, deploy.
// The bot token lives only in the root .env as TELEGRAM_BOT_TOKEN; settings hold who may use it.
export interface TelegramSettings {
  /** Poll Telegram for the engineer's commands and send board notifications. */
  enabled: boolean;
  /** The one Telegram user id the bot answers. null until the engineer sends /start and saves the id. */
  userId: number | null;
}

export const DEFAULT_TELEGRAM_SETTINGS: TelegramSettings = { enabled: false, userId: null };

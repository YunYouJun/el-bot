import type { Bot } from 'el-bot'

export async function recordTriggerInfo() {}

export async function analytics(bot: Bot) {
  if (!bot.db)
    bot.logger.error('[analytics] 您必须先启用数据库。')
}

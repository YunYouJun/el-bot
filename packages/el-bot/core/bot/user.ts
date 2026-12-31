import type { Bot } from '.'
import consola from 'consola'

export class User {
  constructor(public ctx: Bot) {}

  /** Check whether an identifier belongs to a configured master account. */
  isMaster(id: string | number) {
    return this.ctx.el.bot.master.includes(id)
  }

  /** Check whether an identifier belongs to a configured admin account. */
  isAdmin(id: string | number) {
    return Boolean(this.ctx.el.bot.admin?.includes(id))
  }

  /** Check whether an identifier has master or admin permission. */
  isAllowed(id?: string | number, reply = false, content = '您没有操作权限') {
    const allowFlag = id !== undefined && (this.isMaster(id) || this.isAdmin(id))
    if (!allowFlag && reply)
      consola.warn(content)
    return allowFlag
  }
}

import { defineBotPlugin } from 'el-bot'

export default defineBotPlugin({
  pkg: { name: 'login', description: '查询机器人登录账号' },
  setup(ctx) {
    ctx.command('login')
      .description('查询机器人登录账号')
      .usage('login')
      .example('login')
      .action((_, context) => {
        if (!context.session)
          return `当前机器人：${ctx.el.bot.name}`
        return `当前登录账号：${context.session.platform}:${context.session.accountId}`
      })
  },
})

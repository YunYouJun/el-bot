import { defineBotPlugin, onSession, pluginLogger } from 'el-bot'

export default defineBotPlugin({
  pkg: {
    name: 'ping',
    version: '0.0.1',
  },
  setup: () => {
    onSession(async (session) => {
      pluginLogger
        .child({ plugin: 'ping' })
        .info('这是 ping 自己的插件日志')

      if (session.text === 'ping')
        await session.reply('pong')
      if (session.text === '1')
        await session.reply('2')
    })
  },
})

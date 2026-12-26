export { WecomBridge } from './client'
export { loadWecomConfig } from './config'
export type { LoadWecomConfigOptions } from './config'
export { WecomApiError } from './errors'
export { sendWecomGroupWebhook } from './group-webhook'
export type { SendWecomGroupWebhookOptions } from './group-webhook'
export {
  inspectWecomMessage,
  isWecomDisconnect,
  normalizeWecomMessage,
  parseWecomRichMessage,
  parseWecomTemplateCardEvent,
} from './normalize'
export { default, wecomPlugin, WecomSmartAdapter } from './plugin'
export type { WecomPluginOptions } from './plugin'
export {
  downloadWecomFile,
  replyOnWecom,
  replyStreamOnWecom,
  replyTemplateCardOnWecom,
  updateTemplateCardOnWecom,
} from './reply'
export { WECOM_DEFAULT_WS_URL } from './types'
export type {
  IgnoredWecomMessage,
  TemplateCard,
  WecomAttachmentRef,
  WecomBotType,
  WecomBridgeOptions,
  WecomCardEventHandle,
  WecomChatType,
  WecomConfig,
  WecomGroupWebhookMessage,
  WecomIgnoreReason,
  WecomInboundPayload,
  WecomMessageDecision,
  WecomQuotePayload,
  WecomReplyHandle,
  WecomRichInboundMessage,
  WecomSmartBotConfig,
  WecomTemplateCardEvent,
  WecomWebhookBotConfig,
} from './types'

export { postWecomWebhook } from './webhook'

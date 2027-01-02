export type FeishuIntentMode = 'preview' | 'todo' | 'issue'
export type FeishuSuggestedTarget = 'todo' | 'issue'
export type FeishuDraftStatus = 'pending' | 'todo_saved' | 'issue_created' | 'dispatched' | 'cancelled' | 'failed'
export type FeishuTodoScope = 'shared' | 'inbox'

export interface FeishuModelConfig {
  provider: string
  model: string
  visionProvider?: string
  visionModel?: string
  maxTokens?: number
  timeoutMs?: number
}

export interface FeishuTodoConfig {
  socketPath?: string
  binding?: string
  defaultScope?: FeishuTodoScope
  sharedListId?: string
  sharedListTitle?: string
  defaultTags?: string[]
  webOrigin?: string
}

export interface FeishuGitHubAppAuth {
  appId: string
  installationId?: string
  privateKeyPem: string
}

export interface FeishuGitHubConfig {
  repo: string
  token?: string
  appId?: string
  installationId?: string
  privateKeyPath?: string
  defaultLabels?: string[]
  apiOrigin?: string
  allowedUsers?: string[]
}

export interface FeishuDispatchConfig {
  project: string
  allowedUsers: string[]
  defaultAgent?: 'agy' | 'codex'
}

export interface FeishuImageUploadConfig {
  endpointUrl: string
  token?: string
}

export interface FeishuSettings {
  appId: string
  appSecret?: string
  profileDirectory: string
  allowedChats?: string[]
  allowedUsers?: string[]
  contextLimit?: number
  maxImages?: number
  model?: FeishuModelConfig
  todo?: FeishuTodoConfig
  github?: FeishuGitHubConfig
  dispatch?: FeishuDispatchConfig
  imageUpload?: FeishuImageUploadConfig
}

export interface FeishuSecrets {
  appSecret?: string
  githubToken?: string
  githubAppId?: string
  githubAppInstallationId?: string
  githubAppPrivateKey?: string
  todoBinding?: string
  imageUploadToken?: string
}

export interface FeishuContextMessage {
  messageId: string
  rootId?: string
  parentId?: string
  senderId?: string
  senderType?: string
  msgType: string
  text: string
  imageKeys: string[]
  createTime?: string
}

export interface FeishuImageAsset {
  messageId: string
  imageKey: string
  mimeType: string
  bytes: Uint8Array
}

export interface FeishuDraftSummary {
  title: string
  summary: string
  steps: string[]
  imageNotes: string[]
  suggestedTarget: FeishuSuggestedTarget
  suggestedTags: string[]
}

export interface FeishuDraft {
  id: string
  chatId: string
  chatType: string
  messageId: string
  rootId?: string
  senderId?: string
  triggerText: string
  summary: FeishuDraftSummary
  imageCount: number
  imageAssets: FeishuImageAsset[]
  status: FeishuDraftStatus
  dispatchId?: string
  dispatchProject?: string
  dispatchAction?: 'ai-plan' | 'ai-fix'
  dispatchAgent?: 'agy' | 'codex'
  resultUrl?: string
  resultLabel?: string
  errorMessage?: string
  createdAt: number
  updatedAt: number
}

export type FeishuStoredDraft = Omit<FeishuDraft, 'imageAssets'>

export interface FeishuLink {
  url: string
  title: string
}

export interface FeishuLlmService {
  stream: (options: Record<string, unknown>) => AsyncIterable<{ type: string, text?: string, reason?: { kind?: string } }>
}

export interface FeishuAttachmentsService {
  saveImage: (bytes: Uint8Array) => Promise<unknown>
}

export interface FeishuMention {
  key?: string
  id?: {
    open_id?: string
    user_id?: string
    union_id?: string
  }
  name?: string
}

export interface FeishuReceiveEvent {
  event_id?: string
  sender?: {
    sender_id?: {
      open_id?: string
      user_id?: string
      union_id?: string
    }
    sender_type?: string
  }
  message?: {
    message_id?: string
    root_id?: string
    parent_id?: string
    chat_id?: string
    chat_type?: string
    message_type?: string
    content?: string
    create_time?: string
    mentions?: FeishuMention[]
  }
}

export interface FeishuCardActionEvent {
  operator?: {
    open_id?: string
    user_id?: string
    union_id?: string
  }
  action?: {
    value?: Record<string, unknown>
    tag?: string
  }
  context?: {
    open_message_id?: string
    open_chat_id?: string
  }
}

export interface FeishuBotClient {
  im: {
    message: {
      list: (params: {
        params: {
          container_id_type: 'chat' | 'thread'
          container_id: string
          page_size?: number
          sort_type?: 'ByCreateTimeAsc' | 'ByCreateTimeDesc'
        }
      }) => Promise<{ data?: { items?: Array<Record<string, unknown>> } }>
      reply: (params: {
        path: { message_id: string }
        data: { msg_type: string, content: string, reply_in_thread?: boolean }
      }) => Promise<{ data?: { message_id?: string } }>
      patch?: (params: {
        path: { message_id: string }
        data: { content: string }
      }) => Promise<{ code?: number }>
    }
    messageResource: {
      get: (params: {
        path: { message_id: string, file_key: string }
        params: { type: 'image' | 'file' }
      }) => Promise<unknown>
    }
  }
  request?: <T = Record<string, unknown>>(payload: {
    method: 'GET' | 'POST'
    url: string
    data?: Record<string, unknown>
  }) => Promise<T>
}

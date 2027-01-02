import type { FeishuDraftStatus, FeishuStoredDraft } from './types'
import { uniqueTags } from './sinks'

export interface FeishuCardOptions {
  todoEnabled: boolean
  todoTargetLabel: string
  defaultTags?: string[]
  githubEnabled: boolean
  githubRepo?: string
  dispatchEnabled?: boolean
  dispatchProject?: string
}

export interface FeishuCardResultDetail {
  message: string
  targetLabel?: string
  referenceId?: string
  tags?: string[]
  stepCount?: number
  url?: string
  urlLabel?: string
  titleOverride?: string
  templateOverride?: string
}

function makeShortField(label: string, value: string): Record<string, unknown> {
  return {
    is_short: true,
    text: { tag: 'lark_md', content: `**${label}**\n${value}` },
  }
}

/** Build the interactive Feishu confirmation card shown after summarizing context. */
export function buildPreviewCard(draft: FeishuStoredDraft, options: FeishuCardOptions): Record<string, unknown> {
  const elements: Array<Record<string, unknown>> = [
    {
      tag: 'div',
      text: {
        tag: 'lark_md',
        content: `**${draft.summary.title}**\n\n${draft.summary.summary}`,
      },
    },
  ]

  if (draft.summary.steps.length > 0) {
    const stepLines = draft.summary.steps.map((step, index) => `${index + 1}. ${step}`).join('\n')
    elements.push(
      { tag: 'hr' },
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `**拆解步骤（${draft.summary.steps.length} 项）**\n${stepLines}`,
        },
      },
    )
  }

  if (draft.summary.imageNotes.length > 0) {
    const noteLines = draft.summary.imageNotes.map(note => `• ${note}`).join('\n')
    const countSuffix = draft.imageCount > 0 ? `（共 ${draft.imageCount} 张）` : ''
    elements.push(
      { tag: 'hr' },
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `**图片要点${countSuffix}**\n${noteLines}`,
        },
      },
    )
  }
  else if (draft.imageCount > 0) {
    elements.push(
      { tag: 'hr' },
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `**关联图片**\n<font color='grey'>共捕获 ${draft.imageCount} 张群聊图片，可回原消息查看</font>`,
        },
      },
    )
  }

  const mergedTags = uniqueTags(options.defaultTags, draft.summary.suggestedTags)
  const fields: Array<Record<string, unknown>> = []
  if (options.todoEnabled)
    fields.push(makeShortField('目标清单', options.todoTargetLabel))
  if (options.githubEnabled && options.githubRepo)
    fields.push(makeShortField('GitHub 仓库', options.githubRepo))
  if (options.dispatchEnabled && options.dispatchProject)
    fields.push(makeShortField('AI 派单项目', options.dispatchProject))
  if (mergedTags.length > 0)
    fields.push(makeShortField('标签', mergedTags.join(' · ')))
  fields.push(makeShortField('建议去向', draft.summary.suggestedTarget === 'issue' ? 'GitHub Issue' : '云待办'))

  elements.push(
    { tag: 'hr' },
    { tag: 'div', fields },
  )

  const actions: Array<Record<string, unknown>> = []
  if (options.todoEnabled) {
    actions.push({
      tag: 'button',
      text: { tag: 'plain_text', content: '确认写入云待办' },
      type: draft.summary.suggestedTarget === 'todo' ? 'primary' : 'default',
      value: { action: 'create_todo', draftId: draft.id },
    })
  }
  if (options.githubEnabled) {
    actions.push({
      tag: 'button',
      text: { tag: 'plain_text', content: '创建 GitHub Issue' },
      type: draft.summary.suggestedTarget === 'issue' ? 'primary' : 'default',
      value: { action: 'create_issue', draftId: draft.id },
    })
  }
  if (options.dispatchEnabled) {
    actions.push(
      {
        tag: 'button',
        text: { tag: 'plain_text', content: '派给 AI 分析' },
        type: 'default',
        value: { action: 'dispatch_plan', draftId: draft.id },
      },
      {
        tag: 'button',
        text: { tag: 'plain_text', content: '派给 AI 实现' },
        type: 'default',
        value: { action: 'dispatch_fix', draftId: draft.id },
      },
    )
  }
  actions.push({
    tag: 'button',
    text: { tag: 'plain_text', content: '取消' },
    type: 'default',
    value: { action: 'cancel', draftId: draft.id },
  })

  const footerText = options.dispatchEnabled
    ? '确认后才会写入对应系统 · AI 派单仅限项目负责人点击触发'
    : '确认后才会写入对应系统 · 群内发送「直接记待办」可跳过确认'

  elements.push(
    { tag: 'action', actions },
    {
      tag: 'note',
      elements: [{ tag: 'plain_text', content: footerText }],
    },
  )

  return {
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: 'blue',
      title: { tag: 'plain_text', content: '📝 待办草稿 · 请确认' },
    },
    elements,
  }
}

const STATUS_HEADERS: Record<Exclude<FeishuDraftStatus, 'pending'>, { template: string, title: string }> = {
  todo_saved: { template: 'green', title: '✅ 已写入云待办' },
  issue_created: { template: 'green', title: '✅ 已创建 GitHub Issue' },
  dispatched: { template: 'indigo', title: '🚀 已派发给 AI 推进' },
  cancelled: { template: 'grey', title: '已取消本次记录' },
  failed: { template: 'red', title: '⚠️ 写入失败' },
}

/** Build the updated Feishu card after a button click or fast-path execution finishes. */
export function buildResultCard(
  draft: FeishuStoredDraft,
  status: Exclude<FeishuDraftStatus, 'pending'>,
  detail: FeishuCardResultDetail,
): Record<string, unknown> {
  const header = STATUS_HEADERS[status]
  const elements: Array<Record<string, unknown>> = [
    {
      tag: 'div',
      text: { tag: 'lark_md', content: `**${draft.summary.title}**\n\n${detail.message}` },
    },
  ]

  const fields: Array<Record<string, unknown>> = []
  if (detail.targetLabel)
    fields.push(makeShortField('写入位置', detail.targetLabel))
  if (detail.tags && detail.tags.length > 0)
    fields.push(makeShortField('标签', detail.tags.join(' · ')))
  if (typeof detail.stepCount === 'number' && detail.stepCount > 0)
    fields.push(makeShortField('拆解步骤', `共 ${detail.stepCount} 项`))
  if (detail.referenceId)
    fields.push(makeShortField('编号', detail.referenceId))

  if (fields.length > 0) {
    elements.push(
      { tag: 'hr' },
      { tag: 'div', fields },
    )
  }

  if (detail.url) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: { tag: 'plain_text', content: detail.urlLabel ?? '查看详情' },
          type: 'primary',
          url: detail.url,
        },
      ],
    })
  }

  if (status === 'cancelled') {
    elements.push({
      tag: 'note',
      elements: [{ tag: 'plain_text', content: '未写入任何系统，如需记录可重新 @ 云待办助手' }],
    })
  }
  else if (status === 'failed') {
    elements.push({
      tag: 'note',
      elements: [{ tag: 'plain_text', content: '本次未写入成功，可稍后重新 @ 云待办助手重试' }],
    })
  }

  return {
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: detail.templateOverride ?? header.template,
      title: { tag: 'plain_text', content: detail.titleOverride ?? header.title },
    },
    elements,
  }
}

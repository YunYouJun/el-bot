import type { TemplateCard, WSClient, WsFrameHeaders } from '@wecom/aibot-node-sdk'
import type { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { WecomApiError } from './errors'

/** Retain the incoming frame's request identity; never use a global current message. */
export async function replyOnWecom(client: Pick<WSClient, 'replyStream'>, frame: WsFrameHeaders, content: string): Promise<unknown> {
  try {
    return await client.replyStream(frame, randomUUID(), content, true)
  }
  catch (error) {
    throw new WecomApiError('reply', error)
  }
}

export async function replyStreamOnWecom(
  client: Pick<WSClient, 'replyStream'>,
  frame: WsFrameHeaders,
  streamId: string,
  content: string,
  finish = true,
): Promise<unknown> {
  try {
    return await client.replyStream(frame, streamId, content, finish)
  }
  catch (error) {
    throw new WecomApiError('reply', error)
  }
}

export async function replyTemplateCardOnWecom(
  client: Pick<WSClient, 'replyTemplateCard'>,
  frame: WsFrameHeaders,
  card: TemplateCard,
): Promise<unknown> {
  try {
    return await client.replyTemplateCard(frame, card)
  }
  catch (error) {
    throw new WecomApiError('reply', error)
  }
}

export async function updateTemplateCardOnWecom(
  client: Pick<WSClient, 'updateTemplateCard'>,
  frame: WsFrameHeaders,
  card: TemplateCard,
): Promise<unknown> {
  try {
    return await client.updateTemplateCard(frame, card)
  }
  catch (error) {
    throw new WecomApiError('update', error)
  }
}

export async function downloadWecomFile(
  client: Pick<WSClient, 'downloadFile'>,
  url: string,
  aesKey?: string,
): Promise<{ buffer: Buffer, filename?: string }> {
  try {
    return await client.downloadFile(url, aesKey)
  }
  catch (error) {
    throw new WecomApiError('download', error)
  }
}

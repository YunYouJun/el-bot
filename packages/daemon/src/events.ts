import type { DaemonEvent, DaemonLogEntry } from './types'
import { redactSensitiveText } from './redact'

const MAX_LOGS = 200

type EventListener = (event: DaemonEvent) => void

/** In-memory event bus powering SSE updates and a bounded redacted log ring buffer. */
export class DaemonEventBus {
  private readonly listeners = new Set<EventListener>()
  private readonly logs: DaemonLogEntry[] = []
  private readonly secrets: () => readonly string[]

  constructor(secrets: () => readonly string[] = () => []) {
    this.secrets = secrets
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(event: DaemonEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      }
      catch {
        // Never allow one broken SSE subscriber to disrupt the daemon pipeline.
      }
    }
  }

  log(level: DaemonLogEntry['level'], scope: string, message: string): DaemonLogEntry {
    const entry: DaemonLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      scope,
      message: redactSensitiveText(message, this.secrets()).slice(0, 600),
    }
    this.logs.push(entry)
    if (this.logs.length > MAX_LOGS)
      this.logs.splice(0, this.logs.length - MAX_LOGS)
    this.emit({ type: 'log', timestamp: entry.timestamp, data: { entry } })
    return entry
  }

  getLogs(limit = 80): DaemonLogEntry[] {
    return this.logs.slice(-Math.max(1, Math.min(limit, MAX_LOGS)))
  }
}

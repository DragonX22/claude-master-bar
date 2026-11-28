/** One usage-limit window: how much is used (0-100) and when it resets. */
export type Limit = { percent: number; resetsAt?: string }

/** What the rings draw; a field is absent until Claude Code has a reading. */
export type Usage = { context?: number; fiveHour?: Limit; sevenDay?: Limit }

/** The main thread's last request that read or wrote the prompt cache. */
export type Cache = { at: number; ttlMs: number }

/** Where the Master prompt button stands. */
export type Master =
  | { phase: 'idle' }
  | { phase: 'busy' }
  | { phase: 'done'; original: string }

declare module 'claude-code' {
  interface PluginState {
    'master-bar': {
      usage: Shaped<Usage>
      cache: Shaped<Cache | null>
      tick: number
      master: Shaped<Master>
    }
  }
}

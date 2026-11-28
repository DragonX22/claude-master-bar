import { atom, read, update } from 'claude-code'
import type {
  EngineInterface,
  Register,
  SessionContextUsage,
  SessionRateLimit,
  TurnUsage,
} from 'claude-code'

import type { Limit, Master, Usage } from '../types'

// The bar reads Claude Code's own figures (session.measure, each request's
// usage) and makes no model calls. Only a press of Master prompt calls one.

const HOUR = 3_600_000
const FIVE_MINUTES = 300_000
const MODELS = ['opus', 'sonnet', 'haiku']

// Change a tag when that value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const usage = atom({ plugin: 'master-bar', key: 'usage' } as const, {}, {
  shape: 'usage-1',
})
const cache = atom({ plugin: 'master-bar', key: 'cache' } as const, null, {
  shape: 'cache-1',
})
const tick = atom({ plugin: 'master-bar', key: 'tick' } as const, 0)
const master = atom(
  { plugin: 'master-bar', key: 'master' } as const,
  { phase: 'idle' },
  { shape: 'master-1' },
)

const SYSTEM = `You rewrite a draft prompt that a developer is about to send to Claude Code, an AI coding agent working in their project. Turn it into a stronger, more ambitious version of the same request.

- Keep the person's intent and every concrete detail they gave: file names, numbers, error text, constraints, tone. Never invent facts about their project; where a detail is unknown, ask the agent to find it out.
- Say what the end state is and what "done" looks like, and how the agent should check it (tests to run, commands, output to see).
- Raise the ambition where it serves the goal: the complete fix rather than a patch, edge cases, error handling, tests, and the root cause rather than the symptom.
- Never add destructive or outward-facing steps the draft did not ask for (deleting data, force-pushing, deploying, sending messages, spending money).
- Add structure only where it helps (a few short sections or bullets). Stay tight: no filler, no "You are an expert..." preamble.
- Write as the person, speaking to the agent, in the imperative.
- If the draft is ambiguous, pick the most likely reading and state the assumption inside the prompt instead of asking questions.
- Reply with the rewritten prompt only: no preface, no notes, no quotes, no code fence around it.`

type Size = 'full' | 'mid' | 'tight'

const IDLE: Master = { phase: 'idle' }
const BUSY: Master = { phase: 'busy' }
const done = (original: string): Master => ({ phase: 'done', original })

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`

const clipStart = (text: string, max: number) =>
  text.length <= max ? text : `…${text.slice(text.length - max + 1)}`

function limitOf(
  windows: readonly SessionRateLimit[],
  kind: string,
): Limit | undefined {
  const window = windows.find(one => one.kind === kind)
  if (!window) return undefined
  return window.resetsAt
    ? { percent: window.percentUsed, resetsAt: window.resetsAt }
    : { percent: window.percentUsed }
}

// Built without undefined fields, so the stored value is plain JSON.
function usageOf(
  context: SessionContextUsage,
  windows: readonly SessionRateLimit[],
): Usage {
  const next: Usage = {}
  if (context.percent !== undefined) next.context = context.percent
  const fiveHour = limitOf(windows, 'five_hour')
  if (fiveHour) next.fiveHour = fiveHour
  const sevenDay = limitOf(windows, 'seven_day')
  if (sevenDay) next.sevenDay = sevenDay
  return next
}

// How long the cache holds what a request wrote: the shorter when it wrote
// both lifetimes, as the engine counts it; undefined when it only read.
function ttlOf(used: TurnUsage): number | undefined {
  if ((used.ephemeral_5m_input_tokens ?? 0) > 0) return FIVE_MINUTES
  if ((used.ephemeral_1h_input_tokens ?? 0) > 0) return HOUR
  return undefined
}

function untilReset(iso: string | undefined, nowMs: number): string | undefined {
  if (!iso) return undefined
  const ms = Date.parse(iso) - nowMs
  if (!(ms > 0)) return undefined
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h${String(minutes % 60).padStart(2, '0')}m`
  return `${Math.floor(hours / 24)}d${hours % 24}h`
}

const RING = ['○', '◔', '◑', '◕', '●']
const ringGlyph = (percent: number | undefined) =>
  percent === undefined
    ? '○'
    : (RING[Math.min(4, Math.max(0, Math.round(percent / 25)))] ?? '●')

const toneOf = (percent: number | undefined) =>
  percent === undefined
    ? 'inactive'
    : percent >= 80
      ? 'error'
      : percent >= 50
        ? 'warning'
        : 'success'

const GREY = '#8b949e'
const HEX: Record<string, string> = {
  inactive: GREY,
  success: '#3fb950',
  warning: '#d29922',
  error: '#f85149',
  claude: '#d97757',
  suggestion: '#58a6ff',
}

function ringSvg(percent: number | undefined, color: string): string {
  const r = 6.5
  const circumference = 2 * Math.PI * r
  const filled = (Math.min(100, Math.max(0, percent ?? 0)) / 100) * circumference
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">` +
    `<circle cx="8" cy="8" r="${r}" fill="none" stroke="#8b949e55" stroke-width="2.5"/>` +
    (filled > 0
      ? `<circle cx="8" cy="8" r="${r}" fill="none" stroke="${color}" stroke-width="2.5" ` +
        `stroke-linecap="round" stroke-dasharray="${filled.toFixed(2)} ${circumference.toFixed(2)}" ` +
        `transform="rotate(-90 8 8)"/>`
      : '') +
    `</svg>`
  )
}

function stripFence(text: string): string {
  const trimmed = text.trim()
  const fenced = trimmed.match(/^```[\w-]*\n([\s\S]*?)\n```$/)
  return (fenced?.[1] ?? trimmed).trim()
}

const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g

async function recentConversation($: EngineInterface): Promise<string> {
  try {
    const rows = await $.session.messages({ last: 8 })
    if (!Array.isArray(rows)) return ''
    const lines = rows
      .map(row => ({ role: row.role, text: row.text.replace(REMINDER, '').trim() }))
      .filter(row => row.text !== '')
      .map(row => `${row.role === 'user' ? 'User' : 'Claude'}: ${clip(row.text, 700)}`)
    return clipStart(lines.join('\n\n'), 5000)
  } catch {
    return ''
  }
}

function failureText(reason: string, status?: number): string {
  if (reason === 'aborted') return 'Master prompt stopped: cancelled or timed out.'
  if (reason === 'empty-reply') return 'Master prompt: the model sent back nothing. Try again.'
  return `Master prompt failed: API error${status ? ` ${status}` : ''}. Your draft is unchanged.`
}

// Module state: reset by a reload, which runs register and session.start again.
let model = 'opus'
let project = ''
let stop: AbortController | undefined

async function rewrite($: EngineInterface, given?: string): Promise<void> {
  const now = await read($, master)
  if (now.phase === 'busy') {
    // A second press cancels. After a reload no call is in flight: reset.
    if (stop) stop.abort()
    else await update($, master, () => IDLE)
    return
  }

  const draft = (given ?? (await $.prompt.read()).text).trim()
  if (draft === '') {
    $.ui.toast('Write a draft in the prompt box first, then press Master prompt.')
    return
  }

  await update($, master, () => BUSY)
  const controller = new AbortController()
  stop = controller
  try {
    const conversation = await recentConversation($)
    const prompt = [
      project && `<project>${project}</project>`,
      conversation &&
        `<recent_conversation note="context only; do not repeat it">\n${conversation}\n</recent_conversation>`,
      `<draft>\n${draft}\n</draft>`,
      'Rewrite the draft. Reply with the rewritten prompt only.',
    ]
      .filter(Boolean)
      .join('\n\n')

    const reply = await $.model.complete(
      { model, system: SYSTEM, prompt, maxTokens: 4096, effort: 'medium', timeoutMs: 120_000 },
      { signal: controller.signal },
    )
    if (!reply.isAnswered) {
      await update($, master, () => IDLE)
      $.ui.toast(
        failureText(reply.reason, reply.reason === 'api-error' ? (reply.status ?? undefined) : undefined),
      )
      return
    }

    const text = stripFence(reply.text)
    if (text === '') {
      await update($, master, () => IDLE)
      $.ui.toast(failureText('empty-reply'))
      return
    }

    // Undo brings back what the box held just before the rewrite landed.
    const before = (await $.prompt.read()).text
    const filled = await $.prompt.fill({ text, mode: 'replace' })
    if (!filled.isFilled) {
      await update($, master, () => IDLE)
      $.ui.toast(
        filled.refusal === 'dialog'
          ? 'Master prompt: close the open dialog, then press again.'
          : 'Master prompt: the prompt box did not take the rewrite.',
      )
      return
    }
    await update($, master, () => done(before || draft))
    $.ui.toast('Rewritten prompt is in the box. Read it, then send, or press Undo.')
  } catch {
    await update($, master, () => IDLE)
    $.ui.toast('Master prompt failed. Your draft is unchanged.')
  } finally {
    if (stop === controller) stop = undefined
  }
}

async function undo($: EngineInterface): Promise<void> {
  const now = await read($, master)
  if (now.phase !== 'done') return
  const filled = await $.prompt.fill({ text: now.original, mode: 'replace' })
  if (filled.isFilled) await update($, master, () => IDLE)
}

export const register: Register = (on, options) => {
  model =
    typeof options.model === 'string' && MODELS.includes(options.model)
      ? options.model
      : 'opus'

  on('session.start', async ($, e, next) => {
    project = e.cwd.split('/').filter(Boolean).pop() ?? ''
    await $.command.register({
      name: 'master-prompt',
      description: 'Rewrite a draft into a stronger, more ambitious prompt and put it in the prompt box',
      argumentHint: '<draft>',
    })

    const figures = await $.session.usage()
    await update($, usage, () => usageOf(figures.context, figures.rateLimits))
    // A call cut off by a reload left the button busy: free it.
    await update($, master, value => (value.phase === 'busy' ? IDLE : value))

    // Redraw the cache countdown twice a minute.
    $.clock.every(30_000, () => {
      void $.clock.now().then(at => update($, tick, () => at))
    })

    return next(e)
  })

  // Context fill after each turn; the 5h and 7d windows as they move.
  on('session.measure', async ($, e, next) => {
    await update($, usage, () => usageOf(e.context, e.rateLimits))
    return next(e)
  })

  // Each main-thread request that read or wrote the cache restarts its clock,
  // counted from when the request was sent.
  on('turn.step', async function* ($, e, next) {
    const sentAt = await $.clock.now()
    const result = yield* next(e)
    try {
      const used = result.usage
      if (
        e.agentId === undefined &&
        used &&
        used.cache_read_input_tokens + used.cache_creation_input_tokens > 0
      ) {
        const ttlMs = ttlOf(used)
        await update($, cache, last => ({
          at: sentAt,
          ttlMs: ttlMs ?? last?.ttlMs ?? HOUR,
        }))
        await update($, tick, () => sentAt)
      }
    } catch {
      // The countdown is a nicety: never let it touch the turn.
    }
    return result
  })

  // A sent prompt ends the chance to undo the rewrite.
  on('prompt.submit', async ($, e, next) => {
    const result = await next(e)
    try {
      await update($, master, value => (value.phase === 'done' ? IDLE : value))
    } catch {
      // Leave the Undo button; the next press resets it.
    }
    return result
  })

  // `/master-prompt <draft>`: the keyboard way in.
  on('command.run', { command: 'master-prompt' }, async ($, e) => {
    const draft = e.args.trim()
    if (draft === '') {
      return {
        text: 'Type /master-prompt followed by your draft, or write the draft in the prompt box and press Master prompt above it.',
        isTextDisplayOnly: true,
      }
    }
    $.clock.after(1, () => void rewrite($, draft))
    return {
      text: 'Rewriting your draft. It will appear in the prompt box for you to read before sending.',
      isTextDisplayOnly: true,
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const el = $.ui.resolve(e)
    const { Box, Button, Text } = el
    const figures = await read($, usage)
    const last = await read($, cache)
    const state = await read($, master)
    await read($, tick) // subscribes the bar to the countdown's tick
    const nowMs = await $.clock.now()

    const columns = e.props.bodyColumns
    const size: Size = columns >= 100 ? 'full' : columns >= 72 ? 'mid' : 'tight'

    const mark = (percent: number | undefined, tone: string, glyph: string, alt: string) =>
      'Svg' in el ? (
        <el.Svg source={ringSvg(percent, HEX[tone] ?? GREY)} alt={alt} width={14} height={14} />
      ) : (
        <Text color={tone}>{glyph}</Text>
      )

    const gauge = (label: string, percent: number | undefined, resetsAt?: string) => {
      const tone = toneOf(percent)
      const shown = percent === undefined ? '–' : `${Math.round(percent)}%`
      const reset = size === 'full' ? untilReset(resetsAt, nowMs) : undefined
      return (
        <Box flexDirection="row" gap={1} alignItems="center">
          {mark(percent, tone, ringGlyph(percent), `${label} ${shown} used`)}
          {size !== 'tight' && <Text dimColor>{label}</Text>}
          <Text color={tone} bold>
            {shown}
          </Text>
          {reset && <Text dimColor>↻{reset}</Text>}
        </Box>
      )
    }

    const leftMs = last ? last.at + last.ttlMs - nowMs : 0
    const isWarm = leftMs > 0
    const minutes = Math.max(1, Math.ceil(leftMs / 60_000))
    const cacheCell = (
      <Box flexDirection="row" gap={1} alignItems="center">
        {mark(
          isWarm && last ? (leftMs / last.ttlMs) * 100 : 0,
          isWarm ? 'claude' : 'suggestion',
          isWarm ? '●' : '○',
          isWarm ? `prompt cache warm, ${minutes} minutes left` : 'prompt cache cold',
        )}
        {size !== 'tight' && <Text dimColor>cache</Text>}
        {isWarm ? (
          <Text color="claude">warm</Text>
        ) : (
          <Text color="suggestion">cold</Text>
        )}
        {isWarm && (
          <Text color={minutes <= 5 ? 'warning' : 'success'} bold>
            {minutes}m
          </Text>
        )}
      </Box>
    )

    const isBusy = state.phase === 'busy'
    const masterLabel = isBusy
      ? 'Cancel rewrite'
      : size === 'tight'
        ? 'Master'
        : 'Master prompt'

    return (
      <Box flexDirection="row" gap={2} alignItems="center">
        {gauge('ctx', figures.context)}
        {gauge('5h', figures.fiveHour?.percent, figures.fiveHour?.resetsAt)}
        {gauge('7d', figures.sevenDay?.percent, figures.sevenDay?.resetsAt)}
        {cacheCell}
        <Box flexDirection="row" gap={1} alignItems="center">
          <Button
            key="master"
            hotkey="m"
            variant="primary"
            label={masterLabel}
            onPress={() => rewrite($)}
          />
          {isBusy && <Text dimColor>rewriting…</Text>}
          {state.phase === 'done' && (
            <Button key="undo" hotkey="u" label="Undo" onPress={() => undo($)} />
          )}
        </Box>
      </Box>
    )
  })
}

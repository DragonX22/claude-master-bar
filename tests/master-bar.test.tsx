import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

const START = Date.parse('2026-11-28T12:00:00Z')
const MINUTE = 60_000

const BAND = {
  plugin: 'master-bar',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const NO_USAGE = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
}

// Stands for the engine beneath the mod; counts every model call it is asked.
function engine(on: On, draft = '') {
  const calls = { model: [] as { model: string; prompt: string }[], fills: [] as string[] }
  on('command.register', () => ({ value: { command: 'master-prompt' } }))
  on('session.usage', () => ({
    value: { startedAt: START, context: { window: 200_000 }, rateLimits: [] },
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.messages', () => ({ value: [] }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.read', () => ({ value: { text: draft, cursor: draft.length } }))
  on('prompt.fill', (_, e) => {
    calls.fills.push(e.text)
    draft = e.text
    return { isFilled: true }
  })
  on('model.complete', (_, e) => {
    calls.model.push({ model: e.model, prompt: e.prompt })
    return {
      value: {
        isAnswered: true,
        text: '```\nFind and fix the root cause of the login bug, then prove it with a test.\n```',
        usage: NO_USAGE,
      },
    }
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  return calls
}

async function bandText(ui: { findAll: (q: { type: string }) => Promise<{ text: string }[]> }) {
  return (await ui.findAll({ type: 'Text' })).map(one => one.text).join(' ')
}

async function step($: Engine, agentId?: string) {
  const stream = $.turn.step({
    turnId: 't1',
    index: 0,
    model: 'claude-opus-5-5',
    messageCount: 3,
    ...(agentId ? { agentId } : {}),
  })
  for await (const _ of stream) {
    // drain
  }
  return stream.result
}

test('the rings show the context and the 5h and 7d windows, on every surface', async ($, on) => {
  mock.clock(on, { now: START })
  const calls = engine(on)
  await $.session.start({ cwd: '/work/app', surface: 'terminal', isInteractive: true })
  await $.session.measure({
    context: { tokens: 46_000, window: 200_000, percent: 23 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 48, resetsAt: new Date(START + 130 * MINUTE).toISOString() },
      { kind: 'seven_day', percentUsed: 81 },
    ],
    changed: ['context', 'rateLimits'],
  })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const text = await bandText(ui)
    expect(text).toContain('23%')
    expect(text).toContain('48%')
    expect(text).toContain('↻2h10m')
    expect(text).toContain('81%')
    expect(text).toContain('cold')
    expect(await ui.find({ key: 'master' })).toBeDefined()
    await ui.unmount()
  }
  // Drawing the bar and taking measurements made no model call.
  expect(calls.model.length).toBe(0)
})

test('the cache is warm for an hour after a main-thread request, then cold', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  const calls = engine(on)
  on('turn.step', async function* () {
    return {
      turnId: 't1',
      index: 0,
      answer: 'ok',
      toolUses: [],
      stopReason: 'end_turn' as const,
      usage: {
        ...NO_USAGE,
        cache_read_input_tokens: 40_000,
        cache_creation_input_tokens: 2_000,
        ephemeral_5m_input_tokens: 0,
        ephemeral_1h_input_tokens: 2_000,
        model: 'claude-opus-5-5',
      },
    }
  })
  await $.session.start({ cwd: '/work/app', surface: 'terminal', isInteractive: true })

  // A subagent's request is another cache: the bar stays cold.
  await step($, 'agent-1')
  let ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await bandText(ui)).toContain('cold')
  await ui.unmount()

  await step($)
  ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await bandText(ui)).toContain('warm')
  expect(await bandText(ui)).toContain('60m')

  await clock.advance(42 * MINUTE)
  await ui.redraw()
  expect(await bandText(ui)).toContain('18m')

  await clock.advance(19 * MINUTE)
  await ui.redraw()
  expect(await bandText(ui)).toContain('cold')
  await ui.unmount()

  expect(calls.model.length).toBe(0)
})

test('Master prompt rewrites the draft into the box, and Undo brings it back', async ($, on) => {
  mock.clock(on, { now: START })
  const calls = engine(on, 'fix login bug')
  await $.session.start({ cwd: '/work/app', surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    calls.model.length = 0
    calls.fills.length = 0
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'master' })

    expect(calls.model.length).toBe(1)
    expect(calls.model[0]?.model).toBe('opus')
    expect(calls.model[0]?.prompt).toContain('<draft>\nfix login bug\n</draft>')
    expect(calls.model[0]?.prompt).toContain('<project>app</project>')
    // The fence the model wrapped it in is gone.
    expect(calls.fills[0]).toBe(
      'Find and fix the root cause of the login bug, then prove it with a test.',
    )

    await ui.redraw()
    expect(await ui.find({ key: 'undo' })).toBeDefined()
    await ui.press({ key: 'undo' })
    expect(calls.fills[1]).toBe('fix login bug')
    await ui.redraw()
    expect(await ui.find({ key: 'undo' })).toBeUndefined()
    await ui.unmount()
  }
})

test('an empty draft makes no model call', async ($, on) => {
  mock.clock(on, { now: START })
  const calls = engine(on, '   ')
  await $.session.start({ cwd: '/work/app', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'master' })
  expect(calls.model.length).toBe(0)
  expect(calls.fills.length).toBe(0)
  await ui.unmount()
})

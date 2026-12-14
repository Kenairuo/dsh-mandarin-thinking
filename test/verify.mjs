/**
 * dsh-mandarin-thinking 验证脚本：纯 node，无测试框架。
 * 运行：node test/verify.mjs
 */
import assert from 'node:assert/strict'
import plugin, {
  apply,
  buildPolicyText,
  buildStepSectionText,
  stripHistoricalReasoning,
  normalizeConfig,
  createStepReminderMessage,
  STEP_REMINDER_TEXT,
  REMINDER_KIND,
  REMINDER_SUMMARY,
  SECTION_NAME,
  STEP_SECTION_NAME,
  inject,
} from '../lib/index.js'

const queued = []
let passed = 0
function check(name, fn) {
  queued.push({ name, fn })
}

/** 构造一个最小可用的 cordis 上下文替身（含事件监听）。 */
function makeContext({ withService = true, withOn = true, withLlm = false } = {}) {
  const sections = []
  const effects = []
  const listeners = []
  const streamListeners = []
  const llmCalls = []
  const ctx = {
    effects,
    sections,
    listeners,
    streamListeners,
    llmCalls,
    effect(fn) {
      const dispose = fn()
      effects.push(dispose)
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
  }
  if (withOn) {
    ctx.on = (event, listener) => {
      const bucket = event === 'agent/pre-step'
        ? listeners
        : event === 'llm/stream'
          ? streamListeners
          : null
      if (!bucket) return () => {}
      bucket.push(listener)
      return () => {
        const index = bucket.indexOf(listener)
        if (index >= 0) bucket.splice(index, 1)
      }
    }
  }
  if (withLlm) {
    ctx.llm = {
      stream(options) {
        llmCalls.push(options)
        return { kind: 'rewritten-call' }
      },
    }
  }
  if (withService) {
    ctx.systemPrompt = {
      section(section) {
        sections.push(section)
        let removed = false
        return () => {
          if (removed) return
          removed = true
          const index = sections.indexOf(section)
          if (index >= 0) sections.splice(index, 1)
        }
      },
    }
  }
  return ctx
}

/** 模拟 cordis 的 waterfall 调用：next() 返回原决策，最终由监听器决定返回值。 */
async function firePreStep(ctx, decision, { signal } = {}) {
  const listener = ctx.listeners[0]
  assert.equal(typeof listener, 'function', '应已注册 agent/pre-step 监听')
  return listener({ signal }, async () => decision)
}

check('默认导出声明了 name / inject / apply', () => {
  assert.equal(plugin.name, 'dsh-mandarin-thinking')
  assert.deepEqual(plugin.inject, ['systemPrompt', 'llm'])
  assert.equal(typeof plugin.apply, 'function')
  assert.deepEqual(inject, ['systemPrompt', 'llm'])
})

check('默认配置注册静态政策段和每步变化的动态提醒段', () => {
  const ctx = makeContext()
  apply(ctx, {})
  assert.equal(ctx.sections.length, 2)
  assert.equal(ctx.listeners.length, 1)
  const [policy, step] = ctx.sections
  assert.equal(policy.name, SECTION_NAME)
  assert.equal(policy.order, 9800)
  assert.equal(policy.interpolate, false)
  assert.ok(policy.order > 0, '应在 persona prefix(0) 之后')
  assert.ok(policy.order > 500, '应在第一方 plan policy(500) 与工具指导之后')
  assert.ok(policy.order < 10000, '应在 harness:source(10000) 之前')

  assert.equal(step.name, STEP_SECTION_NAME)
  assert.equal(step.order, 9801)
  assert.equal(step.interpolate, false)
  assert.equal(typeof step.text, 'function')
  const first = step.text()
  const second = step.text()
  assert.notEqual(first, second, '每步文本必须变化才能触发系统级增量提醒')
  assert.ok(first.includes(STEP_REMINDER_TEXT))
  assert.ok(first.includes('serial="1"'))
  assert.ok(second.includes('serial="2"'))
  assert.ok(buildStepSectionText(7).includes('serial="7"'))
})

check('严格模式文本覆盖思考、回复、例外与自我纠正', () => {
  const text = buildPolicyText({ strict: true })
  for (const keyword of [
    '简体中文',
    '内部思考',
    'thinking / reasoning',
    '回复',
    '覆盖全部对话',
    '自我纠正',
    '子代理',
    '判断标准',
  ]) {
    assert.ok(text.includes(keyword), `政策文本缺少关键词：${keyword}`)
  }
  assert.ok(text.startsWith('<mandarin_thinking_policy'), '应带结构标签')
  assert.ok(text.endsWith('</mandarin_thinking_policy>'), '标签应闭合')
})

check('宽松模式文本更短且仍要求中文思考', () => {
  const relaxed = buildPolicyText({ strict: false })
  const strict = buildPolicyText({ strict: true })
  assert.ok(relaxed.length < strict.length)
  assert.ok(relaxed.includes('简体中文'))
  assert.ok(relaxed.includes('思考'))
})

check('extraRules 追加在政策之后', () => {
  const text = buildPolicyText({ strict: true, extraRules: '禁止在思考中使用英文术语缩写。' })
  assert.ok(text.endsWith('禁止在思考中使用英文术语缩写。'))
})

check('每步提醒文案短而明确地要求中文思考', () => {
  assert.ok(STEP_REMINDER_TEXT.length < buildPolicyText({ strict: true }).length)
  for (const keyword of ['思考', '简体中文', '英文代码', '工具输出']) {
    assert.ok(STEP_REMINDER_TEXT.includes(keyword), `提醒文案缺少关键词：${keyword}`)
  }
})

check('默认在每个步骤的最终消息批次末尾追加一条中文思考提醒', async () => {
  const ctx = makeContext()
  apply(ctx, {})
  const original = Object.freeze({
    id: 'user-1',
    role: 'user',
    content: [{ type: 'text', text: '继续' }],
    source: { kind: 'user' },
  })
  const decision = { kind: 'enter', messages: [original], startsRequestSeries: true }
  const result = await firePreStep(ctx, decision)

  assert.equal(result.kind, 'enter')
  assert.equal(result.messages.length, 2)
  assert.equal(result.messages[0], original, '原消息应原样保留')
  assert.equal(result.startsRequestSeries, true, '应保留 startsRequestSeries')
  const reminder = result.messages[1]
  assert.equal(reminder.role, 'user')
  assert.equal(reminder.source.kind, REMINDER_KIND)
  assert.equal(reminder.source.form, 'notice')
  assert.equal(reminder.source.summary, REMINDER_SUMMARY)
  assert.ok(reminder.content[0].text.includes(STEP_REMINDER_TEXT))
  assert.ok(reminder.content[0].text.startsWith('<system-reminder>'))
  assert.ok(reminder.content[0].text.endsWith('</system-reminder>'))
  assert.ok(Object.isFrozen(reminder), '提醒消息应冻结')
  assert.ok(Object.isFrozen(reminder.content))
  assert.ok(Object.isFrozen(reminder.content[0]))
  assert.ok(Object.isFrozen(reminder.source))
})

check('连续两步的提醒各有新的消息 id，不会复用同一条消息', async () => {
  const ctx = makeContext()
  apply(ctx, {})
  const makeDecision = () => ({ kind: 'enter', messages: [] })
  const first = await firePreStep(ctx, makeDecision())
  const second = await firePreStep(ctx, makeDecision())
  assert.equal(first.messages.length, 1)
  assert.equal(second.messages.length, 1)
  const a = first.messages[0]
  const b = second.messages[0]
  assert.match(a.id, /^[0-9a-f-]{36}$/)
  assert.notEqual(a.id, b.id)
  assert.equal(a.reset, undefined)
  assert.equal(b.reset, undefined)
})

check('被拒绝的 pre-step 决策不追加提醒', async () => {
  const ctx = makeContext()
  apply(ctx, {})
  const reject = { kind: 'reject' }
  const result = await firePreStep(ctx, reject)
  assert.equal(result, reject)
})

check('已取消的信号不再追加提醒', async () => {
  const ctx = makeContext()
  apply(ctx, {})
  const decision = { kind: 'enter', messages: [] }
  const result = await firePreStep(ctx, decision, { signal: { aborted: true } })
  assert.equal(result, decision)
})

check('独立构造提醒消息每次都有新的 id 与冻结内容', () => {
  const a = createStepReminderMessage()
  const b = createStepReminderMessage()
  assert.equal(a.role, 'user')
  assert.notEqual(a.id, b.id)
  assert.ok(Object.isFrozen(a))
  assert.ok(Object.isFrozen(a.content[0]))
  assert.equal(Object.isFrozen(b), true)
})

check('enabled=false 时不注册任何提示段或 pre-step 监听', () => {
  const ctx = makeContext()
  apply(ctx, { enabled: false })
  assert.equal(ctx.sections.length, 0)
  assert.equal(ctx.listeners.length, 0)
})

check('remindEveryStep=false 时只保留静态系统提示段', () => {
  const ctx = makeContext()
  apply(ctx, { remindEveryStep: false })
  assert.equal(ctx.sections.length, 1)
  assert.equal(ctx.listeners.length, 0)
})

check('缺少 systemPrompt 服务时安全跳过，不抛错', () => {
  const ctx = makeContext({ withService: false })
  assert.doesNotThrow(() => apply(ctx, {}))
  assert.equal(ctx.sections.length, 0)
  assert.equal(ctx.listeners.length, 0)
})

check('缺少 ctx.on 时仍注册静态和动态系统段，不抛错', () => {
  const ctx = makeContext({ withOn: false })
  assert.doesNotThrow(() => apply(ctx, {}))
  assert.equal(ctx.sections.length, 2)
})

check('stripHistoricalReasoning 仅移除 assistant reasoning 并去掉回放签名', () => {
  const assistantMessage = {
    id: 'a1',
    role: 'assistant',
    content: [
      { type: 'reasoning', text: 'English reasoning from earlier.' },
      { type: 'text', text: '中文回答' },
      { type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' },
    ],
    source: {
      kind: 'model',
      provider: 'p',
      model: 'm',
      replayState: {
        response: { kind: 'deepseek-messages', version: 1, model: 'm' },
        blocks: [{ type: 'reasoning', signature: 'sig' }, { type: 'text' }, { type: 'tool-call' }],
      },
    },
  }
  const userMessage = { id: 'u1', role: 'user', content: [{ type: 'text', text: '你好' }], source: { kind: 'user' } }
  const messages = Object.freeze([userMessage, assistantMessage])
  const out = stripHistoricalReasoning(messages)
  assert.notEqual(out, messages)
  assert.equal(out[0], userMessage)
  assert.equal(out[1].content.length, 2)
  assert.equal(out[1].content[0].type, 'text')
  assert.equal(out[1].content[1].type, 'tool-call')
  assert.equal(out[1].source.replayState, undefined)
  assert.equal(out[1].source.model, 'm')
  assert.equal(assistantMessage.content.length, 3, '不得修改原消息')
  assert.equal(stripHistoricalReasoning(out), out, '没有 reasoning 时返回原数组')
})

check('llm/stream 在请求副本上清理历史 reasoning，并防止递归', () => {
  const ctx = makeContext({ withLlm: true })
  apply(ctx, {})
  assert.equal(ctx.streamListeners.length, 1)
  const listener = ctx.streamListeners[0]
  const original = {
    provider: 'p',
    model: 'm',
    system: 'hello',
    messages: [
      { id: 'u1', role: 'user', content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } },
      {
        id: 'a1',
        role: 'assistant',
        content: [{ type: 'reasoning', text: 'old English' }, { type: 'text', text: '中文正文' }],
        source: { kind: 'model', provider: 'p', model: 'm' },
      },
    ],
  }
  const returned = listener(original, () => { throw new Error('改写后应重新调用 ctx.llm.stream，而不是原请求') })
  assert.deepEqual(returned, { kind: 'rewritten-call' })
  assert.equal(ctx.llmCalls.length, 1)
  const copy = ctx.llmCalls[0]
  assert.notEqual(copy, original)
  assert.equal(copy.system, 'hello')
  assert.notEqual(copy.messages, original.messages)
  assert.equal(copy.messages[1].content.length, 1)
  assert.equal(copy.messages[1].content[0].text, '中文正文')
  assert.equal(original.messages[1].content.length, 2, '原请求对象不得被修改')
  let nextCalled = 0
  const result = listener(copy, () => { nextCalled += 1; return 'passthrough' })
  assert.equal(nextCalled, 1, '带标记的副本必须直达 next()，不能递归')
  assert.equal(result, 'passthrough')
})

check('llm/stream 没有历史 reasoning 时保持原请求交给 next', () => {
  const ctx = makeContext({ withLlm: true })
  apply(ctx, {})
  const options = { messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }
  let nextCalled = 0
  const result = ctx.streamListeners[0](options, () => { nextCalled += 1; return 'original-stream' })
  assert.equal(nextCalled, 1)
  assert.equal(result, 'original-stream')
  assert.equal(ctx.llmCalls.length, 0)
})

check('配置规范化能容忍缺省值与非法值', () => {
  assert.deepEqual(normalizeConfig(undefined), {
    enabled: true,
    strict: true,
    order: 9800,
    extraRules: '',
    remindEveryStep: true,
    stripHistoricalReasoning: true,
  })
  assert.equal(normalizeConfig({ order: 'abc' }).order, 9800)
  assert.equal(normalizeConfig({ order: 900 }).order, 900)
  assert.equal(normalizeConfig({ enabled: 0 }).enabled, false)
  assert.equal(normalizeConfig({ extraRules: 42 }).extraRules, '')
  assert.equal(normalizeConfig({ remindEveryStep: false }).remindEveryStep, false)
  assert.equal(normalizeConfig({ remindEveryStep: 0 }).remindEveryStep, false)
  assert.equal(normalizeConfig({ stripHistoricalReasoning: false }).stripHistoricalReasoning, false)
})

check('自定义 order 生效', () => {
  const ctx = makeContext()
  apply(ctx, { order: 150 })
  assert.equal(ctx.sections[0].order, 150)
  assert.equal(ctx.sections[1].order, 151)
})

check('插件清理会移除提示段，且重复清理安全', () => {
  const ctx = makeContext()
  apply(ctx, {})
  assert.equal(ctx.sections.length, 2)
  assert.equal(ctx.effects.length, 1)
  const dispose = ctx.effects[0]
  dispose()
  assert.equal(ctx.sections.length, 0)
  assert.doesNotThrow(() => dispose())
})

for (const { name, fn } of queued) {
  await fn()
  passed += 1
  console.log(`ok ${passed} - ${name}`)
}

console.log(`\n全部通过：${passed} 项`)

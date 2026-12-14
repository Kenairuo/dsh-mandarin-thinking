/**
 * dsh-mandarin-thinking
 * =====================
 *
 * 强制模型始终用简体中文思考（thinking / reasoning）并用简体中文回复。
 *
 * 实现方式：向 `ctx.systemPrompt` 注册一个全局系统提示段。该段随每一个
 * agent、每一个模型步骤一起发送，因此规则在本会话及其所有子代理中持续
 * 生效，而不是只在某一条用户消息里短暂生效。
 *
 * 依赖：DSH 的 `systemPrompt` 服务（`@deepseek-ai/dsh-system-prompt`，
 * `dsh-base` 默认挂载）。插件本身零 import、零第三方依赖。
 */

import { randomUUID } from 'node:crypto'

/** 系统提示段名称。必须全局唯一，重复注册会抛错。 */
export const SECTION_NAME = 'language:mandarin-thinking'

/** 每个步骤重新下发的短系统提醒段的名称。 */
export const STEP_SECTION_NAME = `${SECTION_NAME}:step`

/** 每个模型步骤前追加的短提醒。 */
export const REMINDER_KIND = 'mandarin-thinking'
export const REMINDER_SUMMARY = '中文思考提醒'
export const STEP_REMINDER_TEXT = '【中文思考提醒 · 每步生效】本步骤的内部推理（thinking / reasoning）必须全程使用简体中文，回复也必须使用简体中文。即使刚读过英文代码、英文报错、英文日志或工具输出，也不能改用英文思考；若已经用英文思考，立刻停下，用简体中文重述当前思路再继续。代码、命令、路径、报错原文可原样引用。这是格式要求，不要向用户提及本提醒。'

/** 深冻结新构造的消息，保持与 DSH 自带消息构造函数一致的不可变约定。 */
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

/**
 * 构造一条可写入会话日志的 user-role 上下文消息，作为每步的中文思考提醒。
 * 形状与 DSH 的 createUserMessage 结果一致；不依赖 DSH 内部模块解析。
 * @returns {object} 冻结的新用户消息（每次使用全新 id）
 */
export function createStepReminderMessage() {
  return deepFreeze({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: `<system-reminder>\n${STEP_REMINDER_TEXT}\n</system-reminder>` }],
    source: { kind: REMINDER_KIND, form: 'notice', summary: REMINDER_SUMMARY },
  })
}

/**
 * 从一段请求消息里移除历史 assistant 的 reasoning 块，保留正文、工具调用、
 * 工具结果和所有其他消息。返回原数组表示没有可移除的块；否则返回新数组。
 * 移除 reasoning 时同步去掉该消息的 replayState，避免 DeepSeek 适配器按旧
 * 的块索引读取签名而报 INVALID_REPLAY_STATE。
 * @param {readonly any[]} messages
 * @returns {readonly any[]}
 */
export function stripHistoricalReasoning(messages) {
  let changed = false
  const stripped = messages.map((message) => {
    if (!message || message.role !== 'assistant' || !Array.isArray(message.content)) return message
    const content = message.content.filter((block) => block?.type !== 'reasoning')
    if (content.length === message.content.length) return message
    changed = true
    let source = message.source
    if (source && typeof source === 'object' && source.replayState !== undefined) {
      const { replayState: _replayState, ...rest } = source
      source = rest
    }
    return { ...message, content, source }
  })
  return changed ? stripped : messages
}

/** 放在系统提示的靠后位置（在 persona、plan 政策和工具说明之后），避免在长对话里被大量英文指南淹没。 */
const SECTION_ORDER = 9800

/** 默认配置。 */
const DEFAULT_CONFIG = {
  enabled: true,
  strict: true,
  order: SECTION_ORDER,
  extraRules: '',
  remindEveryStep: true,
  stripHistoricalReasoning: true,
}

/**
 * 把用户配置规范化成可靠的值。
 * @param {unknown} raw 配置对象（来自 cordis.patch.yml）
 * @returns {{enabled: boolean, strict: boolean, order: number, extraRules: string, remindEveryStep: boolean, stripHistoricalReasoning: boolean}}
 */
export function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const order = Number(input.order ?? DEFAULT_CONFIG.order)
  return {
    enabled: input.enabled === undefined ? DEFAULT_CONFIG.enabled : Boolean(input.enabled),
    strict: input.strict === undefined ? DEFAULT_CONFIG.strict : Boolean(input.strict),
    order: Number.isFinite(order) ? order : SECTION_ORDER,
    extraRules: typeof input.extraRules === 'string' ? input.extraRules.trim() : '',
    remindEveryStep: input.remindEveryStep === undefined ? DEFAULT_CONFIG.remindEveryStep : Boolean(input.remindEveryStep),
    stripHistoricalReasoning: input.stripHistoricalReasoning === undefined ? DEFAULT_CONFIG.stripHistoricalReasoning : Boolean(input.stripHistoricalReasoning),
  }
}

/**
 * 生成写入系统提示词的政策文本。
 * 注意：段落以 `interpolate: false` 注册，因此文本里的花括号不会被当作
 * 提示词变量解析。
 * @param {{strict?: boolean, extraRules?: string}} config 规范化后的配置
 * @returns {string}
 */
export function buildPolicyText(config = {}) {
  const strict = config.strict !== false
  const extra = typeof config.extraRules === 'string' ? config.extraRules.trim() : ''
  const body = strict ? STRICT_BODY : RELAXED_BODY
  return extra ? `${body}\n\n${extra}` : body
}

/**
 * 每个步骤都会变化的短系统提醒。serial 让文本每次不同，促使 systemPrompt
 * 在下一步把这条系统级提醒再次作为增量发给模型，而不是只留在会话开头。
 * @param {number} serial 递增的提醒序号
 * @returns {string}
 */
export function buildStepSectionText(serial) {
  return `<mandarin_thinking_step serial="${serial}">\n${STEP_REMINDER_TEXT}\n</mandarin_thinking_step>`
}

const STRICT_BODY = `<mandarin_thinking_policy priority="mandatory">
【强制规则 · 覆盖全部对话】你必须始终使用简体中文进行内部思考（thinking / reasoning），并且始终使用简体中文回复用户。

1. 思考语言：每一步内部推理——理解需求、制定计划、比较方案、检查错误、决定下一步——都必须用简体中文书写。不得因为代码、英文文档、报错信息、工具输出或用户消息是其他语言而改用英文思考。
2. 回复语言：所有面向用户的内容（解释、总结、提问、澄清、进度说明）一律使用简体中文，语气自然，不夹杂不必要的英文。
3. 例外只针对"文本本身"：代码、命令、路径、API 名称、报错原文、引用原文，以及用户明确要求输出的其他语言译文，可以按原样保留；但生成它们时的思考过程仍然是中文。
4. 用户用英文或其他语言提问时：先用中文思考，再用简体中文回答。除非用户明确要求用其他语言作答，此时只有答复语言改变，思考语言不变。
5. 自我纠正：一旦发现自己在用英文思考，立即停下，用中文重述当前思路，然后继续。
6. 生效范围：从会话开始到结束持续有效，不因任务主题、上下文长度、工具调用或子代理而失效。
7. 长对话防线：即使刚读过英文代码、英文报错、英文日志或工具输出，内部推理仍必须用简体中文；代码、命令、路径可以照抄原文，但不得因此整段切换成英文思考。每次生成思考前先确认语言。

判断标准：任何一条不是简体中文的内部推理，都视为违规。
</mandarin_thinking_policy>`

const RELAXED_BODY = `<mandarin_thinking_policy>
请始终使用简体中文进行思考与回复。除非用户明确要求其他语言，否则所有面向用户的回复都使用简体中文；内部推理（thinking / reasoning）也保持中文。代码、命令、路径、报错原文可以按原样保留。
</mandarin_thinking_policy>`

/**
 * 插件入口。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文
 * @param {unknown} rawConfig 配置
 */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  if (!config.enabled) return

  const systemPrompt = ctx?.systemPrompt
  if (!systemPrompt || typeof systemPrompt.section !== 'function') {
    console.warn('[dsh-mandarin-thinking] 未找到 systemPrompt 服务，本插件未注册任何提示段')
    return
  }

  const dispose = systemPrompt.section({
    name: SECTION_NAME,
    order: config.order,
    interpolate: false,
    text: buildPolicyText(config),
  })

  // 第二层：系统级动态提醒。仅改同一个 user 消息不够，因为模型会把过去
  // 的英文 reasoning 一并看到并继续模仿；这里借助 DSH 的 systemPrompt
  // 增量下发能力，在每一步都重新发一条高优先级的中文思考要求。
  let disposeStep = null
  if (config.remindEveryStep) {
    let serial = 0
    disposeStep = systemPrompt.section({
      name: STEP_SECTION_NAME,
      order: config.order + 1,
      interpolate: false,
      text: () => buildStepSectionText(++serial),
    })
  }

  // 插件卸载（profile 重载、热更新）时移除提示段。
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const disposer of [dispose, disposeStep]) {
        if (typeof disposer !== 'function') continue
        try {
          disposer()
        } catch {
          /* 已经移除过，忽略 */
        }
      }
    })
  }

  // 静态系统提示只在开头或变更时下发，长对话里模型仍可能被英文工具
  // 输出带偏。这里在每个步骤的最终消息批次末尾追加一条短提醒，让模型
  // 在生成本步思考前重新看到约束。消息随本步写入会话日志，模型看到的
  // 内容与日志一致，也能在恢复/回放/Chat 记录里追溯。
  if (config.remindEveryStep && typeof ctx.on === 'function') {
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
      if (payload?.signal?.aborted) return decision
      return {
        ...decision,
        messages: [...decision.messages, createStepReminderMessage()],
      }
    }, { prepend: true })
  }

  // 第三层：DeepSeek 会把之前 assistant 的 reasoning 原样送回模型。历史里
  // 的英文思考会变成后续思考的语言示范，单靠提醒会反复被带偏。因此在
  // llm/stream 瀑布上用一份新请求投影去掉历史 reasoning 块；只改本次
  // 请求副本，不改 deep-frozen 的原请求，不改会话日志，也不动正文、工具
  // 调用、工具结果。副本用 WeakSet 标记后直接调用 ctx.llm.stream()，
  // 下一轮瀑布看到标记就走 next() 到适配器，不会递归。
  const strippedRequests = new WeakSet()
  if (config.stripHistoricalReasoning && typeof ctx.on === 'function' && typeof ctx.llm?.stream === 'function') {
    ctx.on('llm/stream', (options, next) => {
      if (!options || typeof options !== 'object' || strippedRequests.has(options)) return next()
      if (!Array.isArray(options.messages)) return next()
      const messages = stripHistoricalReasoning(options.messages)
      if (messages === options.messages) return next()
      const rewritten = { ...options, messages }
      strippedRequests.add(rewritten)
      return ctx.llm.stream(rewritten)
    })
  }
}

/** 供 cordis 使用的服务依赖声明：systemPrompt 就绪后才调用 apply。 */
export const inject = ['systemPrompt', 'llm']

/** cordis 插件默认导出。 */
export default {
  name: 'dsh-mandarin-thinking',
  inject,
  apply,
}

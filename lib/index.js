/**
 * dsh-llm-julianwl
 *
 * DeepSeek Harness LLM adapter for 聚联AI (https://chat.julianwl.com).
 *
 * The site exposes a proprietary single-prompt NDJSON stream rather than an
 * OpenAI-compatible API. This adapter turns the site's models into a local
 * DeepSeek Harness agent model:
 *   - logs in with the configured account and refreshes expired tokens;
 *   - fetches the site's chat-model catalog;
 *   - renders system prompt, tools and conversation into prompts that stay
 *     under the site's ~100 KB request-body limit (progressive tool disclosure
 *     for large MCP tool sets, plus a byte-budgeted history window);
 *   - reuses one site conversation group per Harness session and sends only
 *     incremental messages, periodically re-anchoring with full instructions;
 *   - implements local tool calling through `<tool_call>` text blocks, with
 *     an intercepted `__tool_help` pseudo-tool to fetch omitted schemas;
 *   - streams reasoning and text deltas and maps failures to Harness codes.
 */
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join as joinPath } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import {
  JulianClient, DEFAULT_BASE_URL, cleanModelName, contextWindowFor, mapFailureCode,
} from './http.js'
import {
  buildAnchorPrompt, buildDeltaPrompt, buildToolHelpReply, buildWebSearchSection, collectAttachments,
  extractSystemText, extractText, truncateMiddle, DELTA_REMINDER,
} from './prompt.js'
import {
  StreamingContentParser, findFallbackToolCalls, normalizeArguments, normalizeNativeToolCalls,
} from './parser.js'
import { normalizeEscalationArgs, normalizeShellArgs } from './toolargs.js'
import {
  buildContinuationNudge, buildLocalToolNudge, buildPostToolAnswerNudge, buildSyntheticAttachmentCall,
  claimsLocalActionOrRefusal, findMissingOutlineChapters,
  isAttachmentFocusedRequest, isPostToolRefusalReply, isRefusalReply, looksLikeLocalActionRequest, needsToolNudge,
  shouldFlushBufferedText,
} from './guard.js'

export const name = 'llm-julianwl'
// Wait for the credentials service as well: on a cold DSH start this plugin
// used to apply before ctx.get('credentials') became available, so the saved
// account record was skipped and the login dialog appeared after every restart.
export const inject = ['llm', 'connection', 'credentials']

const PROVIDER_ID = 'julianwl'
const PROVIDER_NAME = '聚联AI (Julian)'
const SEARCH_MODEL_SUFFIX = '@search'

/** Optional diagnostics enabled by creating %TEMP%/dsh-julianwl-trace.flag. */
function traceGuard(event) {
  try {
    if (!existsSync(joinPath(tmpdir(), 'dsh-julianwl-trace.flag'))) return
    appendFileSync(joinPath(tmpdir(), 'dsh-julianwl-diag.log'), `${new Date().toISOString()} ${JSON.stringify(event)}\n`, 'utf8')
  } catch { /* diagnostics must never affect requests */ }
}

const REASONING_EFFORTS = [
  { id: 'off', name: '关闭', description: '不开启站点深度思考' },
  { id: 'on', name: '开启', description: '开启站点深度思考（模型支持时）' },
]

function parseModelId(model) {
  const id = String(model ?? '')
  if (id.endsWith(SEARCH_MODEL_SUFFIX)) {
    return { base: id.slice(0, -SEARCH_MODEL_SUFFIX.length), search: true }
  }
  return { base: id, search: false }
}

function normalizeEffort(effort, config) {
  const raw = String(effort ?? '').trim()
  if (REASONING_EFFORTS.some(item => item.id === raw)) return raw
  if (['low', 'medium', 'high'].includes(raw)) return 'on'
  return config.deepThinking ? 'on' : 'off'
}

function applyEffortHint(systemText) {
  return systemText
}

function isImageModel(info) {
  return Number(info?.deductType) === 3
    || /^gpt-image/i.test(String(info?.model ?? ''))
}

function isUpstreamAuthMessage(message) {
  const text = String(message ?? '')
  return /无效的令牌\s*\((?:request id|请求\s*id)/i.test(text)
    || /invalid token\s*\(request id/i.test(text)
}

function streamFailureCode(message) {
  return isUpstreamAuthMessage(message) ? 'SERVER' : mapFailureCode(message)
}

function streamFailureMessage(prefix, message) {
  return isUpstreamAuthMessage(message)
    ? `${prefix}（站点模型上游认证失败，非本机账号登录问题）：${message}`
    : `${prefix}：${message}`
}

function normalizeBalance(raw) {
  if (!raw || typeof raw !== 'object') return null
  const num = (value) => {
    const n = Number(value)
    return Number.isFinite(n) ? n : 0
  }
  return {
    ...raw,
    model3Count: num(raw.model3Count),
    model4Count: num(raw.model4Count),
    drawMjCount: num(raw.drawMjCount),
  }
}

function todayDate() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

function latestHumanMessageOf(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message || message.role !== 'user') continue
    const kind = message.source?.kind
    if (kind === 'user') return message
    if (kind !== undefined) continue
    const text = extractText(message.content).trim()
    if (!text) continue
    if (text.startsWith('<system-reminder>') || text.startsWith('[model changed:')) continue
    return message
  }
  return null
}

function humanTextOf(message) {
  if (!message) return ''
  if (typeof message.content === 'string') return message.content.trim()
  if (!Array.isArray(message.content)) return ''
  return message.content
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
}

function resolveDesktopDir() {
  const candidates = []
  if (process.env.USERPROFILE) {
    candidates.push(joinPath(process.env.USERPROFILE, 'Desktop'), joinPath(process.env.USERPROFILE, '桌面'))
  }
  if (process.env.OneDrive) {
    candidates.push(joinPath(process.env.OneDrive, 'Desktop'), joinPath(process.env.OneDrive, '桌面'))
  }
  try { candidates.push(joinPath(homedir(), 'Desktop'), joinPath(homedir(), '桌面')) } catch { /* ignore */ }
  for (const dir of candidates) {
    if (dir && existsSync(dir)) return dir
  }
  return candidates[0] || joinPath(homedir(), 'Desktop')
}

function normalizeDesktopAliasPath(value) {
  let s = String(value ?? '').trim()
  if (!s) return s
  // Models frequently emit ~/Desktop, /root/Desktop or /home/<user>/Desktop even
  // on Windows. Map those aliases onto the real local Desktop directory.
  const alias = /^(?:~[\\/]+Desktop|\/root\/Desktop|\/home\/[^/\\]+\/Desktop|Desktop)[\\/]+(.+)$/i.exec(s)
  if (alias) {
    const rest = alias[1].replace(/\\/g, '/').split('/').filter(Boolean).join('/')
    if (rest) return joinPath(resolveDesktopDir(), ...rest.split('/'))
    return resolveDesktopDir()
  }
  return s
}

function normalizePathAliasesInString(value) {
  const s = String(value ?? '')
  if (!/(?:~[\\/]Desktop|\/root\/Desktop|\/home\/[^/\\\s]+\/Desktop)/i.test(s)) return s
  return s.replace(/(?:~[\\/]Desktop|\/root\/Desktop|\/home\/[^/\\\s]+\/Desktop)/gi, resolveDesktopDir())
}

function normalizeToolArgsPaths(name, args) {
  let obj = args
  if (typeof obj === 'string') {
    try { obj = JSON.parse(obj) } catch { return args }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return args
  let changed = false
  const next = { ...obj }
  if ((name === 'write' || name === 'edit') && typeof next.file_path === 'string') {
    const normalized = normalizeDesktopAliasPath(next.file_path)
    if (normalized !== next.file_path) { next.file_path = normalized; changed = true }
  }
  if ((name === 'pwsh' || name === 'bash') && typeof next.command === 'string') {
    const normalized = normalizePathAliasesInString(next.command)
    if (normalized !== next.command) { next.command = normalized; changed = true }
  }
  return changed ? next : args
}

function extractFileArtifact(text) {
  const s = String(text ?? '')
  if (!s) return null
  const htmlComplete = (c) => /<!doctype html|<html[\s>]/i.test(c) && /<\/html>/i.test(c)
  const svgComplete = (c) => /<svg[\s>]/.test(c) && /<\/svg>/i.test(c)
  const blocks = [...s.matchAll(/```([a-zA-Z0-9_+-]*)[ \t]*\n([\s\S]*?)```/g)].map(m => ({ lang: (m[1] || '').toLowerCase(), content: m[2] }))

  // 1. HTML embedded inside triple-quoted strings (common Python wrapper output).
  for (const source of [...blocks.map(b => b.content), s]) {
    const tripleRe = /(?:"""|''')([\s\S]*?)(?:"""|''')/g
    for (const m of source.matchAll(tripleRe)) {
      const content = m[1].trim()
      if (htmlComplete(content)) return { content: content + '\n', ext: 'html' }
      if (svgComplete(content) && !/<html[\s>]/i.test(content)) return { content: content + '\n', ext: 'svg' }
    }
  }
  // 2. Fenced HTML/SVG blocks (prefer explicit language labels, then any complete block).
  const sorted = [...blocks].sort((a, b) => {
    const score = (b) => (/^(html?|xhtml|svg)$/.test(b.lang) ? 2 : 0) + (htmlComplete(b.content) || svgComplete(b.content) ? 1 : 0)
    return score(b) - score(a)
  })
  for (const block of sorted) {
    const content = block.content.trim()
    if (htmlComplete(content)) return { content: content + '\n', ext: 'html' }
    if (!/<html[\s>]/i.test(content) && svgComplete(content) && block.lang === 'svg') return { content: content + '\n', ext: 'svg' }
  }
  // 3. Raw complete HTML in the reply.
  const htmlMatch = /<!doctype html[\s\S]*?<\/html>/i.exec(s) || /<html[\s>][\s\S]*?<\/html>/i.exec(s)
  if (htmlMatch) return { content: htmlMatch[0].trim() + '\n', ext: 'html' }
  // 4. Raw complete SVG when the whole answer is an SVG document.
  const svgMatch = /<svg[\s>][\s\S]*?<\/svg>/i.exec(s)
  if (svgMatch && s.trim().startsWith('<svg')) return { content: svgMatch[0].trim() + '\n', ext: 'svg' }
  return null
}

function pickArtifactFilename(responseText, userText, ext) {
  const extRe = ext === 'svg' ? /\.svg\b/i : /\.html?\b/i
  const fileRe = /([A-Za-z0-9_\-\u4e00-\u9fff][A-Za-z0-9_\-\u4e00-\u9fff .()（）]*?\.(?:html?|svg))/gi
  const clean = (name) => basename(name.replace(/\\/g, '/')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim()
  const scoreCandidates = (text, priority) => {
    const scores = new Map()
    for (const m of String(text ?? '').matchAll(fileRe)) {
      if (!extRe.test(m[1])) continue
      const name = clean(m[1])
      if (!name) continue
      const idx = m.index ?? 0
      const context = String(text).slice(Math.max(0, idx - 80), idx + m[1].length + 60)
      let score = priority
      if (/(?:Desktop|out_path|保存|写入|另存|文件名|file_path|SAVE)/i.test(context)) score += 4
      if (/`|"|'/i.test(String(text)[Math.max(0, idx - 1)] || '')) score += 1
      scores.set(name, (scores.get(name) || 0) + score)
    }
    return [...scores.entries()].sort((a, b) => b[1] - a[1])
  }
  const userCandidates = scoreCandidates(userText, 10)
  if (userCandidates.length > 0) return userCandidates[0][0]
  const respCandidates = scoreCandidates(responseText, 1)
  if (respCandidates.length > 0) return respCandidates[0][0]
  return ext === 'svg' ? 'generated.svg' : 'generated.html'
}

function resolveArtifactTarget(fileName, userText, ext) {
  const abs = /([A-Za-z]:[\\/][^\s"'`<>|]+?\.(?:html?|svg))/i.exec(String(userText ?? ''))
  if (abs) return normalizeDesktopAliasPath(abs[1])
  return joinPath(resolveDesktopDir(), fileName || (ext === 'svg' ? 'generated.svg' : 'generated.html'))
}

/**
 * Record which deterministic attachment calls already appear in this turn's
 * assistant tool calls, so a failed/unhelpful result is not repeated forever.
 */
function syntheticAttachmentAttempts(assistantMessages, attachments) {
  const attempts = { pwsh: false, describe: false, capability: false }
  const paths = (Array.isArray(attachments) ? attachments : [])
    .map(item => String(item?.localPath ?? ''))
    .filter(Boolean)
  for (const message of assistantMessages ?? []) {
    for (const block of message?.content ?? []) {
      if (!block || block.type !== 'tool-call') continue
      const name = String(block.name ?? '')
      let args = ''
      if (typeof block.arguments === 'string') args = block.arguments
      else {
        try { args = JSON.stringify(block.arguments ?? {}) } catch { args = '' }
      }
      if (name === 'pwsh' && args.includes('dsh-julianwl-attachment-')) attempts.pwsh = true
      if (name === 'describe_image' && paths.some(p => args.includes(p) || args.includes(p.replace(/\\/g, '/')) || args.includes(p.replace(/\\/g, '\\\\')))) {
        attempts.describe = true
      }
      if (name === 'capability_request' && /pdf-image|document-read|office-files/.test(args) && /"action"\s*:\s*"enable"/.test(args)) {
        attempts.capability = true
      }
    }
  }
  return attempts
}

function syntheticCallAlreadyAttempted(call, attempts) {
  if (!call) return true
  if (call.name === 'pwsh') return attempts.pwsh
  if (call.name === 'describe_image') return attempts.describe
  if (call.name === 'capability_request') return attempts.capability
  return false
}

function resolveAttachmentPath(service, ref) {
  if (!ref || typeof ref !== 'object') return ''
  const id = String(ref.attachmentId ?? '')
  const match = /^sha256:([a-f0-9]{64})$/i.exec(id)
  if (!match) return ''
  try {
    const hostPath = service?.fileHostPath?.(ref)
    if (typeof hostPath === 'string' && hostPath && existsSync(hostPath)) return hostPath
  } catch { /* fall through to storage-path inference */ }
  const sha = match[1].toLowerCase()
  const name = basename(String(ref.name ?? 'attachment'))
  const roots = []
  if (process.env.DSH_HOME) roots.push(process.env.DSH_HOME)
  try { roots.push(joinPath(homedir(), '.dsh-community'), joinPath(homedir(), '.dsh')) } catch { /* ignore */ }
  for (const root of roots) {
    const filePath = joinPath(root, 'attachments', 'v1', 'files', sha.slice(0, 2), sha, name)
    if (existsSync(filePath)) return filePath
    const objectPath = joinPath(root, 'attachments', 'v1', 'file-objects', sha.slice(0, 2), sha)
    if (existsSync(objectPath)) return objectPath
  }
  return ''
}

function enrichMessagesWithAttachmentPaths(messages, service) {
  let changedAny = false
  const out = messages.map(message => {
    if (!message || !Array.isArray(message.content)) return message
    let changed = false
    const content = message.content.map(block => {
      if (!block || block.type !== 'file' || !block.attachment || typeof block.attachment !== 'object') return block
      if (block.attachment.localPath) return block
      const localPath = resolveAttachmentPath(service, block.attachment)
      if (!localPath) return block
      changed = true
      return { ...block, attachment: { ...block.attachment, localPath } }
    })
    if (!changed) return message
    changedAny = true
    return { ...message, content }
  })
  return changedAny ? out : messages
}

const defaults = {
  baseURL: DEFAULT_BASE_URL,
  username: '',
  password: '',
  token: '',
  enabled: true,
  usingNetwork: false,
  deepThinking: false,
  advertiseSearchVariants: true,
  searchHelperModel: 'gpt-5.3-codex-high',
  searchCacheMinutes: 10,
  maxSearchResults: 5,
  maxSearchResultChars: 700,
  maxSearchSummaryChars: 1200,
  extraSystemPrompt: '',
  includeBrokenModels: false,
  requestTimeoutMs: 600000,
  maxRequestBytes: 94000,
  toolPromptBudget: 50000,
  maxSystemPromptChars: 16000,
  maxToolResultChars: 6000,
  reanchorEvery: 4,
  maxToolHelpRounds: 3,
  useServerSession: true,
}

export const Config = z.object({
  baseURL: z.string().default(defaults.baseURL).description('站点地址，一般无需修改'),
  username: z.string().default(defaults.username).description('聚联AI 登录账号（手机号/邮箱）'),
  password: z.string().default(defaults.password).description('聚联AI 登录密码'),
  token: z.string().default(defaults.token).description('可选：直接填写 Bearer Token（留空则自动登录）'),
  enabled: z.boolean().default(defaults.enabled).description('是否启用该供应商'),
  usingNetwork: z.boolean().default(defaults.usingNetwork).description('全局强制开启站点联网搜索；站点本身支持联网搜索的模型已经只列出联网搜索版本'),
  deepThinking: z.boolean().default(defaults.deepThinking).description('默认是否开启深度思考（仅“开启/关闭”两档，可在模型选择器切换）'),
  advertiseSearchVariants: z.boolean().default(defaults.advertiseSearchVariants).description('已废弃：现在始终只为支持联网搜索的模型保留联网搜索版本'),
  searchHelperModel: z.string().default(defaults.searchHelperModel).description('联网搜索辅助请求使用的站点模型（留空则使用当前选择的模型）；默认用 1 额度的 gpt-5.3-codex-high 执行站点联网搜索，避免消耗当前高级模型的额度'),
  searchCacheMinutes: z.number().default(defaults.searchCacheMinutes).description('同一会话/查询的站点联网搜索结果缓存分钟数（新用户提问会重新搜索）'),
  maxSearchResults: z.number().default(defaults.maxSearchResults).description('注入提示词的站点联网搜索结果条数上限'),
  maxSearchResultChars: z.number().default(defaults.maxSearchResultChars).description('注入提示词的每条站点联网搜索摘要最大字符数'),
  maxSearchSummaryChars: z.number().default(defaults.maxSearchSummaryChars).description('站点联网搜索辅助模型生成的干净摘要注入提示词的最大字符数（默认 1200；自动去除大段代码，降低触发站点内容审核的概率）'),
  extraSystemPrompt: z.string().default(defaults.extraSystemPrompt).description('附加到系统指令末尾的自定义提示词'),
  includeBrokenModels: z.boolean().default(defaults.includeBrokenModels).description('已废弃：站点上游不可用的模型（deepseek-v3.1、sora_image、grok-4）会自动从模型列表中移除'),
  requestTimeoutMs: z.number().default(defaults.requestTimeoutMs).description('单次请求超时时间（毫秒）'),
  maxRequestBytes: z.number().default(defaults.maxRequestBytes).description('单次请求体字节上限；站点约 100KB 限制，超过会返回 500，默认 94000'),
  toolPromptBudget: z.number().default(defaults.toolPromptBudget).description('锚定请求中工具说明的字符预算；超出时自动改用精简模式 + __tool_help 按需查询'),
  maxSystemPromptChars: z.number().default(defaults.maxSystemPromptChars).description('写入提示词的 DSH 系统指令最大字符数'),
  maxToolResultChars: z.number().default(defaults.maxToolResultChars).description('提示词中单条工具结果的最大字符数'),
  reanchorEvery: z.number().default(defaults.reanchorEvery).description('同一会话中每多少次模型调用重建一次站点对话组并重发指令/工具清单（站点上下文窗口有限，建议 2-6）'),
  maxToolHelpRounds: z.number().default(defaults.maxToolHelpRounds).description('一次模型调用内允许模型通过 __tool_help 查询工具 schema 的最大轮数'),
  useServerSession: z.boolean().default(defaults.useServerSession).description('复用站点对话组的服务端上下文，只发送增量消息（推荐开启；关闭则每次请求都发送压缩后的完整历史）'),
})

function readValue(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    try { return value.get() } catch { return undefined }
  }
  return value
}

function readConfig(config) {
  const out = { ...defaults }
  if (config && typeof config === 'object') {
    for (const key of Object.keys(defaults)) {
      if (key in config) {
        const v = readValue(config[key])
        if (v !== undefined && v !== null) out[key] = v
      }
    }
  }
  for (const key of ['maxRequestBytes', 'toolPromptBudget', 'maxSystemPromptChars', 'maxToolResultChars', 'reanchorEvery', 'maxToolHelpRounds', 'requestTimeoutMs', 'searchCacheMinutes', 'maxSearchResults', 'maxSearchResultChars', 'maxSearchSummaryChars']) {
    const n = Number(out[key])
    out[key] = Number.isFinite(n) ? n : defaults[key]
  }
  return out
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

function digestMessage(message) {
  return sha256(JSON.stringify({
    role: message?.role,
    id: message?.id ?? null,
    content: message?.content,
    toolCallId: message?.toolCallId ?? message?.source?.callId ?? null,
    isError: message?.isError ?? false,
  }))
}

function digestTools(tools) {
  return sha256(JSON.stringify(tools ?? []))
}

class SessionStore {
  constructor(max = 64) {
    this.map = new Map()
    this.max = max
  }

  get(id) {
    const value = this.map.get(id)
    if (value) {
      this.map.delete(id)
      this.map.set(id, value)
    }
    return value
  }

  set(id, value) {
    this.map.delete(id)
    this.map.set(id, value)
    if (this.map.size > this.max) {
      const oldest = this.map.keys().next().value
      const evicted = this.map.get(oldest)
      this.map.delete(oldest)
      return evicted
    }
    return null
  }

  delete(id) {
    this.map.delete(id)
  }

  clear() {
    const values = [...this.map.values()]
    this.map.clear()
    return values
  }
}

class JulianAdapter extends LlmAdapter {
  constructor(ctx, getConfig) {
    super()
    this.ctx = ctx
    this.getConfig = getConfig
    this.client = new JulianClient(getConfig, ctx.logger)
    this.sessions = new SessionStore(64)
    this.searchCache = new Map()
    this.onAuthIssue = null
  }

  providerInfo(provider) {
    return { id: provider, name: PROVIDER_NAME }
  }

  settings() {
    return readConfig(this.getConfig())
  }

  async listModels() {
    const config = this.settings()
    if (!config.enabled) return []
    const list = await this.client.listCatalog()
    const models = []
    for (const info of list) {
      const baseName = cleanModelName(info.modelName) || info.model
      if (isImageModel(info)) {
        const description = [
          info.modelDescription,
          '生图模型',
          info.deduct !== undefined ? `绘画额度 ${info.deduct}/次` : '',
        ].filter(Boolean).join(' · ')
        models.push({
          provider: PROVIDER_ID,
          id: info.model,
          name: `${baseName}（生图）`,
          description,
          inputModalities: ['text'],
        })
        continue
      }
      const supportsSearch = Boolean(info.isNetworkSearch) || Boolean(config.usingNetwork)
      const tier = Number(info.deductType) === 2 ? '高级' : '普通'
      const nameSuffix = []
      if (tier === '高级') nameSuffix.push('高级')
      if (supportsSearch) nameSuffix.push('联网搜索')
      const suffix = nameSuffix.length ? `（${nameSuffix.join(' · ')}）` : ''
      const tags = []
      if (tier === '高级') tags.push('高级模型')
      if (supportsSearch) tags.push('已开启站点联网搜索')
      tags.push('思考：关闭/开启')
      const description = [
        info.modelDescription,
        info.deduct !== undefined ? `额度 ${info.deduct}/次 · ${tier}` : '',
        ...tags,
      ].filter(Boolean).join(' · ')
      models.push({
        provider: PROVIDER_ID,
        id: supportsSearch ? `${info.model}${SEARCH_MODEL_SUFFIX}` : info.model,
        name: `${baseName}${suffix}`,
        description,
        inputModalities: ['text'],
      })
    }
    return models
  }

  async resolveModel(provider, model, signal) {
    const config = this.settings()
    const parsed = parseModelId(model)
    const list = config.enabled ? await this.client.listCatalog(false, signal) : []
    const info = list.find(m => m.model === parsed.base)
    const baseName = info ? (cleanModelName(info.modelName) || parsed.base) : parsed.base
    if (info && isImageModel(info)) {
      const description = [
        info.modelDescription,
        '生图模型',
        info.deduct !== undefined ? `绘画额度 ${info.deduct}/次` : '',
      ].filter(Boolean).join(' · ')
      return {
        provider: PROVIDER_ID,
        id: model,
        name: `${baseName}（生图）`,
        description: description || undefined,
        inputModalities: ['text'],
        context: { contextWindow: 8000 },
      }
    }
    const tier = info ? (Number(info.deductType) === 2 ? '高级' : '普通') : ''
    const searchActive = Boolean(parsed.search || info?.isNetworkSearch || config.usingNetwork)
    const nameSuffix = []
    if (tier === '高级') nameSuffix.push('高级')
    if (searchActive) nameSuffix.push('联网搜索')
    const suffix = nameSuffix.length ? `（${nameSuffix.join(' · ')}）` : ''
    const price = info && info.deduct !== undefined ? `额度 ${info.deduct}/次${tier ? ` · ${tier}` : ''}` : ''
    const tags = []
    if (tier === '高级') tags.push('高级模型')
    if (searchActive) tags.push('已开启站点联网搜索')
    tags.push('思考：关闭/开启')
    const description = [info?.modelDescription, price, ...tags].filter(Boolean).join(' · ')
    return {
      provider: PROVIDER_ID,
      id: model,
      name: `${baseName}${suffix}`,
      description: description || undefined,
      inputModalities: ['text'],
      context: { contextWindow: contextWindowFor(parsed.base) },
      reasoning: {
        efforts: REASONING_EFFORTS.map(item => ({ ...item })),
        defaultEffort: config.deepThinking ? 'on' : 'off',
      },
    }
  }

  latestUserQuery(messages) {
    let fallback = ''
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]
      if (message?.role !== 'user') continue
      const text = extractText(message.content).trim()
      if (!text) continue
      const kind = message.source?.kind
      // DSH appends runtime context, model-selection notices, time context and
      // skill catalogs as additional user-role messages. Only the human input
      // (source.kind === 'user') should become the site web-search query.
      if (kind === 'user') return text
      if (kind === undefined && !text.startsWith('<system-reminder>') && !text.startsWith('[model changed:')) return text
      if (!fallback && kind !== 'model-selection' && kind !== 'time-context' && kind !== 'runtime-context' && kind !== 'skill-catalog'
        && !text.startsWith('<system-reminder>') && !text.startsWith('[model changed:')) {
        fallback = text
      }
    }
    return fallback
  }

  currentDateContext(messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]
      if (message?.role !== 'user') continue
      if (message.source?.kind !== 'time-context') continue
      const text = extractText(message.content)
      const match = /(\d{4}-\d{2}-\d{2})/.exec(text)
      if (match) return match[1]
    }
    return ''
  }

  parseSearchResults(value) {
    if (Array.isArray(value)) return value
    if (typeof value !== 'string' || !value.trim()) return []
    try {
      const parsed = JSON.parse(value)
      if (Array.isArray(parsed)) return parsed
      if (Array.isArray(parsed?.searchResults)) return parsed.searchResults
      if (Array.isArray(parsed?.results)) return parsed.results
    } catch { /* ignore */ }
    return []
  }

  async runSearchSeed(client, s, helperInfo, prompt, signal) {
    let groupId = null
    try {
      groupId = await client.createGroup(signal)
      const payload = {
        model: helperInfo.model,
        modelName: helperInfo.modelName,
        modelType: helperInfo.modelType || 1,
        prompt,
        imageUrl: '',
        fileUrl: '',
        appId: 0,
        modelAvatar: helperInfo.modelAvatar || '',
        options: {
          groupId,
          fileParsing: '',
          usingNetwork: true,
          usingDeepThinking: false,
        },
      }
      const res = await client.openChatStream(s, payload, signal)
      const reader = res.body?.getReader()
      if (!reader) return { results: [], answer: '' }
      const decoder = new TextDecoder('utf-8')
      let buffer = ''
      let results = []
      let answer = ''
      let answerFromDeltas = ''
      const handleLine = (line) => {
        let trimmed = line.trim()
        if (!trimmed) return
        if (trimmed.startsWith('data:')) trimmed = trimmed.slice(5).trim()
        if (!trimmed) return
        try {
          const j = JSON.parse(trimmed)
          if (j && j.networkSearchResult) {
            const parsed = this.parseSearchResults(j.networkSearchResult)
            if (parsed.length > 0) results = parsed
          }
          if (j && Array.isArray(j.content)) {
            for (const part of j.content) {
              if (part && typeof part.text === 'string' && part.text) answerFromDeltas += part.text
              else if (typeof part === 'string' && part) answerFromDeltas += part
            }
          } else if (j && typeof j.content === 'string' && j.content && j.status !== 2 && j.finishReason === undefined) {
            answerFromDeltas += j.content
          }
          if (j && typeof j.full_content === 'string' && j.full_content.trim()) answer = j.full_content
        } catch { /* ignore */ }
      }
      let doneReading = false
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) { doneReading = true; break }
          buffer += decoder.decode(value, { stream: true })
          let idx
          while ((idx = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, idx)
            buffer = buffer.slice(idx + 1)
            handleLine(line)
          }
        }
        buffer += decoder.decode()
        if (buffer.trim()) handleLine(buffer)
      } finally {
        if (!doneReading) {
          try { await reader.cancel() } catch { /* ignore */ }
        }
        try { reader.releaseLock?.() } catch { /* ignore */ }
      }
      return { results, answer: (answer || answerFromDeltas).trim() }
    } finally {
      if (groupId !== null) client.deleteGroup(groupId)
    }
  }

  async getSiteSearchResults(client, s, currentInfo, config, queryText, dateContext, signal) {
    const helperId = String(config.searchHelperModel ?? '').trim() || currentInfo.model
    let helperInfo = null
    try {
      helperInfo = await client.findModel(helperId, signal)
    } catch { /* fall through */ }
    if (!helperInfo) helperInfo = currentInfo
    if (helperInfo.isNetworkSearch === false && currentInfo.isNetworkSearch === true) {
      // Prefer a model the site explicitly marks search-capable.
      helperInfo = currentInfo
    }
    const cacheKey = sha256(`${s.baseURL}|${s.username}|${helperInfo.model}|${dateContext || ''}|${queryText}`)
    const ttlMs = Math.max(0, Number(config.searchCacheMinutes) || 0) * 60 * 1000
    const cached = this.searchCache.get(cacheKey)
    if (cached && ttlMs > 0 && Date.now() - cached.at < ttlMs) {
      this.searchCache.delete(cacheKey)
      this.searchCache.set(cacheKey, cached)
      return { results: cached.results, answer: cached.answer || '', fromCache: true, model: cached.model }
    }
    if (cached) this.searchCache.delete(cacheKey)

    const compactQuery = truncateMiddle(queryText.replace(/\s+/g, ' ').trim(), 400)
    const datedQuery = dateContext ? `当前日期：${dateContext}。${compactQuery}` : compactQuery
    const prompts = [
      `请联网搜索以下请求，并仅用不超过150字的中文列出与请求直接相关的客观资料要点和来源标题/链接（不要编造；忽略无关、广告或不当内容；不要输出代码或网页全文；不要写“我无法/我可以帮你”等助手说明，只给资料要点）：\n${datedQuery}`,
      // The second attempt must differ from the first: a retry with the same
      // prompt only repeats the same rejection or empty result.
      `请联网搜索以下请求，只输出3到5条客观资料要点，每条一行并以“•”开头，末尾注明来源网站名称；不要输出链接、代码或网页全文，不要写助手说明：\n${datedQuery}`,
      `请联网搜索并用不超过150字汇总客观资料要点与来源：\n${datedQuery}`,
    ]
    let results = []
    let answer = ''
    let lastError = null
    for (let attempt = 0; attempt < prompts.length; attempt++) {
      const prompt = prompts[attempt]
      try {
        this.ctx.logger?.debug?.(`[llm-julianwl] site search request model=${helperInfo.model} promptLen=${prompt.length}`)
        const seed = await this.runSearchSeed(client, s, helperInfo, prompt, signal)
        results = seed.results
        answer = seed.answer
        if (results.length > 0) break
      } catch (error) {
        if (signal?.aborted) throw error
        lastError = error
        this.ctx.logger?.debug?.(`[llm-julianwl] site search attempt ${attempt + 1} failed: ${error?.message ?? error}`)
        try { await new Promise(resolve => setTimeout(resolve, 700)) } catch { /* ignore */ }
        if (signal?.aborted) throw signal.reason ?? new Error('aborted')
      }
    }
    if (results.length === 0 && lastError) {
      this.ctx.logger?.warn?.(`[llm-julianwl] 站点联网搜索失败：${lastError?.message ?? lastError}`)
    }
    if (results.length > 0) {
      this.searchCache.set(cacheKey, { results, answer, at: Date.now(), model: helperInfo.model })
      while (this.searchCache.size > 64) {
        const oldest = this.searchCache.keys().next().value
        this.searchCache.delete(oldest)
      }
    }
    return { results, answer, fromCache: false, model: helperInfo.model }
  }

  async *streamImage(options, info, config, signal) {
    const startedAt = Date.now()
    const client = this.client
    const queue = []
    let nextIndex = 0
    let openBlock = null
    let hasOutput = false
    let failure = null
    let finishKind = 'stop'
    let groupId = null
    const push = (chunk) => queue.push(chunk)
    const drain = function* () { while (queue.length > 0) yield queue.shift() }
    const closeOpen = () => {
      if (!openBlock) return
      push({ type: 'block-end', index: openBlock.index, block: { type: openBlock.type, text: openBlock.text } })
      openBlock = null
    }
    const appendDelta = (type, delta) => {
      if (!delta) return
      if (!openBlock || openBlock.type !== type) {
        closeOpen()
        openBlock = { index: nextIndex++, type, text: '' }
        push({ type: 'block-start', index: openBlock.index, blockType: type })
      }
      openBlock.text += delta
      push({ type: type === 'reasoning' ? 'reasoning-delta' : 'text-delta', index: openBlock.index, text: delta })
      hasOutput = true
    }
    try {
      signal?.throwIfAborted()
      if (!config.enabled) throw new LlmError('聚联AI 供应商已停用（请开启插件配置中的 enabled）', 'INVALID_CONFIG')
      const rawMessages = Array.isArray(options.messages) ? options.messages : []
      const attachmentService = (() => {
        try { return this.ctx.get?.('attachments') } catch { return undefined }
      })()
      const messages = enrichMessagesWithAttachmentPaths(rawMessages, attachmentService)
      const prompt = this.latestUserQuery(messages).trim()
      if (!prompt) throw new LlmError('生图请求为空：请在消息中描述想要生成的图片', 'INVALID_REQUEST')
      groupId = await client.createGroup(signal)
      const payload = {
        model: info.model,
        modelName: info.modelName,
        modelType: info.modelType || info.keyType || info.__modelType || 1,
        prompt: truncateMiddle(prompt, 8000),
        imageUrl: '',
        fileUrl: '',
        appId: 0,
        usingPluginId: 0,
        modelAvatar: info.modelAvatar || '',
        options: {
          groupId,
          fileParsing: '',
          usingNetwork: false,
          usingDeepThinking: false,
        },
      }
      const res = await client.openChatStream(client.settings(), payload, signal)
      const reader = res.body?.getReader()
      if (!reader) throw new LlmError('聚联AI 生图接口没有响应流', 'SERVER')
      const decoder = new TextDecoder('utf-8')
      let buffer = ''
      let deltaContent = ''
      let fullContent = ''
      let errMsg = ''
      const imageUrls = new Set()
      const extractImageUrls = (value) => {
        if (!value) return []
        if (Array.isArray(value)) {
          return value.map(item => (typeof item === 'string' ? item : item?.url)).filter(Boolean)
        }
        if (typeof value === 'string') {
          const trimmed = value.trim()
          if (trimmed.startsWith('{') && trimmed.includes('imageUrls')) {
            try {
              const parsed = JSON.parse(trimmed)
              if (Array.isArray(parsed?.imageUrls)) return parsed.imageUrls.map(item => item?.url).filter(Boolean)
            } catch { /* fall through */ }
          }
          if (trimmed.startsWith('[')) {
            try {
              const parsed = JSON.parse(trimmed)
              if (Array.isArray(parsed)) return parsed.map(item => (typeof item === 'string' ? item : item?.url)).filter(Boolean)
            } catch { /* fall through */ }
          }
          return trimmed.split(',').map(item => item.trim()).filter(Boolean)
        }
        return []
      }
      const handleLine = (line) => {
        let trimmed = line.trim()
        if (!trimmed) return
        if (trimmed.startsWith('data:')) trimmed = trimmed.slice(5).trim()
        if (!trimmed) return
        let j
        try { j = JSON.parse(trimmed) } catch { return }
        if (!j || typeof j !== 'object') return
        if (typeof j.errMsg === 'string' && j.errMsg) errMsg = j.errMsg
        if (j.userBalance && typeof j.userBalance === 'object') client.onBalance?.(j.userBalance)
        if (Array.isArray(j.content)) {
          for (const part of j.content) {
            if (part && typeof part.text === 'string' && part.text) {
              deltaContent += part.text
              appendDelta('text', part.text)
            } else if (typeof part === 'string' && part) {
              deltaContent += part
              appendDelta('text', part)
            }
          }
        }
        if (j.imageUrl) {
          for (const url of extractImageUrls(j.imageUrl)) imageUrls.add(url)
        }
        if (typeof j.full_content === 'string' && j.full_content.trim()) fullContent = j.full_content
      }
      let doneReading = false
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) { doneReading = true; break }
          buffer += decoder.decode(value, { stream: true })
          let idx
          while ((idx = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, idx)
            buffer = buffer.slice(idx + 1)
            handleLine(line)
            yield* drain()
          }
        }
        buffer += decoder.decode()
        if (buffer.trim()) {
          handleLine(buffer)
          yield* drain()
        }
      } finally {
        if (!doneReading) {
          try { await reader.cancel() } catch { /* ignore */ }
        }
        try { reader.releaseLock?.() } catch { /* ignore */ }
      }
      if (!deltaContent && fullContent.trim()) {
        appendDelta('text', fullContent)
        yield* drain()
      }
      const missingImageUrls = [...imageUrls].filter(url => !deltaContent.includes(url) && !fullContent.includes(url))
      if (missingImageUrls.length > 0) {
        const addition = missingImageUrls.map(url => `\n\n![image](${url})\n\n`).join('')
        appendDelta('text', addition)
        yield* drain()
      }
      if (errMsg) throw new LlmError(streamFailureMessage('聚联AI 生图失败', errMsg), streamFailureCode(errMsg))
      if (!hasOutput) throw new LlmError('聚联AI 生图模型返回了空结果', 'EMPTY_RESPONSE')
      closeOpen()
      yield* drain()
      this.ctx.logger?.debug?.(`[llm-julianwl] image model ${info.model} finished in ${Date.now() - startedAt}ms, chars=${deltaContent.length}`)
      yield { type: 'finish', reason: { kind: finishKind } }
    } catch (error) {
      closeOpen()
      yield* drain()
      if (signal?.aborted || error?.name === 'AbortError') {
        failure = { message: '已取消', code: 'ABORTED' }
        finishKind = 'aborted'
      } else if (error instanceof LlmError) {
        failure = error.failure ? { ...error.failure } : { message: error.message, code: error.code }
        finishKind = 'error'
      } else {
        const msg = error?.message ?? String(error)
        failure = { message: streamFailureMessage('聚联AI 生图请求失败', msg), code: streamFailureCode(msg) }
        finishKind = 'error'
      }
      if (failure.code === 'AUTH' || failure.code === 'MISSING_CREDENTIAL') this.onAuthIssue?.(failure)
      this.ctx.logger?.warn?.(`[llm-julianwl] ${options.model} image error: ${failure.message}`)
      yield { type: 'finish', reason: { kind: finishKind, failure } }
    } finally {
      if (groupId !== null) client.deleteGroup(groupId)
    }
  }

  async *stream(options) {
    const startedAt = Date.now()
    const config = this.settings()
    const signal = options.signal
    const client = this.client

    // ---- chunk emitter state -------------------------------------------
    const queue = []
    let nextIndex = 0
    let openBlock = null
    let toolCallCount = 0
    let hasOutput = false
    let finishKind = 'stop'
    let failure = null
    let groupId = null
    let sessionId = ''
    let persistent = false
    let state = null
    let usedGroupId = null
    let mode = 'anchor'
    let totalRounds = 0
    let helpRounds = 0
    let continuationCount = 0
    let answerContinuationText = ''
    const maxContinuations = 3

    const push = (chunk) => queue.push(chunk)
    const drain = function* () { while (queue.length > 0) yield queue.shift() }
    const closeOpen = () => {
      if (!openBlock) return
      push({ type: 'block-end', index: openBlock.index, block: { type: openBlock.type, text: openBlock.text } })
      openBlock = null
    }
    const appendDelta = (type, delta) => {
      if (!delta) return
      if (!openBlock || openBlock.type !== type) {
        closeOpen()
        openBlock = { index: nextIndex++, type, text: '' }
        push({ type: 'block-start', index: openBlock.index, blockType: type })
      }
      openBlock.text += delta
      push({ type: type === 'reasoning' ? 'reasoning-delta' : 'text-delta', index: openBlock.index, text: delta })
      hasOutput = true
    }
    const emitToolCall = ({ name, arguments: args }) => {
      closeOpen()
      const index = nextIndex++
      const id = `call_${randomUUID().replace(/-/g, '').slice(0, 24)}`
      const argsJson = normalizeArguments(
        normalizeShellArgs(name, normalizeEscalationArgs(name, normalizeToolArgsPaths(name, args))),
      )
      toolCallCount++
      hasOutput = true
      push({ type: 'block-start', index, blockType: 'tool-call' })
      push({ type: 'tool-call-delta', index, id, name, argumentsDelta: argsJson })
      push({ type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: argsJson } })
    }

    const cleanupFailedGroup = () => {
      if (persistent) {
        const current = this.sessions.get(sessionId)
        if (usedGroupId !== null) {
          if (current && (current.groupId === usedGroupId || mode === 'anchor')) this.sessions.delete(sessionId)
          if (mode === 'anchor' && current && current.groupId !== usedGroupId) client.deleteGroup(current.groupId)
          client.deleteGroup(usedGroupId)
        }
      } else if (usedGroupId !== null) {
        client.deleteGroup(usedGroupId)
      }
    }

    try {
      signal?.throwIfAborted()
      if (!config.enabled) throw new LlmError('聚联AI 供应商已停用（请开启插件配置中的 enabled）', 'INVALID_CONFIG')
      const parsedModel = parseModelId(options.model)
      const info = await client.findModel(parsedModel.base, signal)
      if (!info) throw new LlmError(`聚联AI 没有名为 "${parsedModel.base}" 的可用模型`, 'MODEL_UNSUPPORTED')
      if (isImageModel(info)) {
        yield* this.streamImage(options, info, config, signal)
        return
      }

      const effort = normalizeEffort(options.reasoningEffort, config)
      const supportsDeepThinking = Number(info.deepThinkingType) !== 0
      const usingDeepThinking = effort === 'on' && supportsDeepThinking

      const tools = Array.isArray(options.tools) ? options.tools : []
      const toolNames = new Set(tools.map(t => t?.name).filter(n => typeof n === 'string'))
      const systemText = applyEffortHint(extractSystemText(options, config), effort)
      const systemDigest = sha256(systemText)
      const toolsDigest = digestTools(tools)
      const s = client.settings()
      const rawMessages = Array.isArray(options.messages) ? options.messages : []
      const attachmentService = (() => {
        try { return this.ctx.get?.('attachments') } catch { return undefined }
      })()
      const messages = enrichMessagesWithAttachmentPaths(rawMessages, attachmentService)
      const latestHumanMessage = latestHumanMessageOf(messages)
      const humanRequestText = humanTextOf(latestHumanMessage) || this.latestUserQuery(messages)
      const currentAttachments = collectAttachments(latestHumanMessage ? [latestHumanMessage] : [])
      const hasLocalAttachments = currentAttachments.length > 0
      const attachmentFocused = hasLocalAttachments && isAttachmentFocusedRequest(humanRequestText)
      const latestHumanIndex = latestHumanMessage ? messages.indexOf(latestHumanMessage) : -1
      const turnMessages = latestHumanIndex >= 0 ? messages.slice(latestHumanIndex + 1) : []
      const assistantToolCallsInTurn = turnMessages.filter(m => m?.role === 'assistant' && Array.isArray(m.content) && m.content.some(b => b && b.type === 'tool-call'))
      const toolResultMessages = turnMessages.filter(m => m?.role === 'tool')
      const failureRe = /\[stderr\]|Traceback \(most recent|ModuleNotFoundError|ImportError|not recognized|不是内部或外部命令|不会被识别为|无法将.{0,30}识别|CommandNotFound|SyntaxError|Exception|Error:/i
      const toolResultEntries = toolResultMessages.map(m => {
        const text = extractText(m.content)
        const failed = Boolean(text) && failureRe.test(text)
        return { text, failed, usable: Boolean(text.trim()) && !failed }
      })
      const lastToolResult = toolResultEntries[toolResultEntries.length - 1]
      const lastToolResultText = lastToolResult?.text ?? ''
      const toolResultFailed = lastToolResult?.failed ?? false
      const hasUsableToolResult = toolResultEntries.some(entry => entry.usable)
      const syntheticAttempts = syntheticAttachmentAttempts(assistantToolCallsInTurn, currentAttachments)
      const syntheticAlreadyAttempted = syntheticAttempts.pwsh || syntheticAttempts.describe || syntheticAttempts.capability
      traceGuard({
        ev: 'flags',
        sessionId: options.sessionId ? String(options.sessionId).slice(0, 12) : '',
        toolNames: [...toolNames],
        latestHumanKind: latestHumanMessage?.source?.kind ?? '',
        humanReq: humanRequestText.slice(0, 180),
        attCount: currentAttachments.length,
        hasLocalAttachments,
        attachmentFocused,
        turnMsgs: turnMessages.map(m => m?.role),
        lastRole: turnMessages[turnMessages.length - 1]?.role ?? '',
        lastResultPrefix: lastToolResultText.slice(0, 160),
        toolResultFailed,
        hasUsableToolResult,
        syntheticAlreadyAttempted,
      })
      // Site web search is pointless for "analyze this attachment" requests
      // and its summary can distract the model into answering from generic web
      // text instead of reading the local file with tools.
      const searchRequested = Boolean(parsedModel.search || config.usingNetwork || info.isNetworkSearch)
      const searchSkippedForAttachment = searchRequested && hasLocalAttachments && isAttachmentFocusedRequest(humanRequestText)
      const searchEnabled = searchRequested && !searchSkippedForAttachment
      const fingerprint = sha256(JSON.stringify({
        baseURL: s.baseURL,
        username: s.username,
        model: options.model,
        searchEnabled,
        searchHelperModel: String(config.searchHelperModel ?? '').trim(),
        maxSearchResults: config.maxSearchResults,
        maxSearchResultChars: config.maxSearchResultChars,
        usingDeepThinking,
        effort,
        extraSystemPrompt: String(config.extraSystemPrompt ?? ''),
        maxToolResultChars: config.maxToolResultChars,
      }))
      const nonSystem = messages.filter(m => m && m.role !== 'system')
      const messageDigests = nonSystem.map(digestMessage)
      const maxRequestBytes = Math.max(12000, config.maxRequestBytes)
      const maxHelpRounds = Math.max(0, Math.floor(config.maxToolHelpRounds))
      const desktopDirPath = resolveDesktopDir()
      const environmentNote = `[Local environment]\nPlatform: ${process.platform === 'win32' ? 'Windows' : process.platform}. Real user desktop directory: ${desktopDirPath}. When the user asks to save or create a file on the desktop, call the local tools with an absolute path under this directory (for example ${joinPath(desktopDirPath, 'output.html')}); never use /root/Desktop, /home/.../Desktop or a literal ~ path.`
      let searchQueryText = ''
      let searchQueryKey = ''
      let searchDate = ''
      let searchPages = 0
      let anchorSearchSection = ''
      if (searchSkippedForAttachment) {
        this.ctx.logger?.debug?.('[llm-julianwl] site search skipped: latest request is about a local attachment')
      }
      if (searchEnabled) {
        searchQueryText = humanRequestText || this.latestUserQuery(messages)
        if (searchQueryText) searchQueryKey = sha256(searchQueryText)
        searchDate = this.currentDateContext(messages)
      }

      sessionId = options.sessionId !== undefined && options.sessionId !== null ? String(options.sessionId) : ''
      persistent = Boolean(sessionId && config.useServerSession)
      state = persistent ? this.sessions.get(sessionId) : null

      const payloadFor = (gid, prompt) => ({
        model: info.model,
        modelName: info.modelName,
        modelType: info.modelType || 1,
        prompt,
        imageUrl: '',
        fileUrl: '',
        appId: 0,
        modelAvatar: info.modelAvatar || '',
        options: {
          groupId: gid,
          fileParsing: '',
          // The site's search only works reliably on short prompts, so the
          // adapter runs a short helper request for search results and injects
          // them into the prompt; the main request never asks the site to
          // search again.
          usingNetwork: false,
          usingDeepThinking,
        },
      })
      const measureBody = (prompt, gid = 0) => Buffer.byteLength(JSON.stringify(payloadFor(gid, prompt)), 'utf8')

      // ---- choose delta continuation or fresh anchor --------------------
      let roundPrompt = ''
      let roundIsDelta = false
      let deltaCandidate = null
      if (!attachmentFocused && persistent && state && !state.dirty && state.fingerprint === fingerprint && state.toolsDigest === toolsDigest) {
        const modelMaxRounds = Number(info.maxRounds)
        const configuredReanchor = Math.max(1, Math.floor(config.reanchorEvery) || 1)
        const effectiveReanchor = Number.isFinite(modelMaxRounds) && modelMaxRounds >= 3
          ? Math.min(configuredReanchor, modelMaxRounds - 2)
          : configuredReanchor
        if (state.callsSinceAnchor < effectiveReanchor && (!searchEnabled || state.searchQueryKey === searchQueryKey)) {
          const prefix = state.convDigests
          if (messageDigests.length >= prefix.length && prefix.every((d, i) => d === messageDigests[i])) {
            let start = prefix.length
            if (start < nonSystem.length && nonSystem[start].role === 'assistant') start++
            const suffix = nonSystem.slice(start)
            if (suffix.length > 0) {
              const systemUpdate = state.systemDigest === systemDigest ? '' : systemText
              const candidate = buildDeltaPrompt({ newMessages: suffix, systemUpdateText: systemUpdate, config })
              if (candidate && measureBody(candidate, state.groupId) <= maxRequestBytes) {
                deltaCandidate = candidate
              }
            }
          }
        }
      }

      if (deltaCandidate !== null) {
        mode = 'delta'
        roundIsDelta = true
        groupId = state.groupId
        usedGroupId = groupId
        roundPrompt = deltaCandidate
        searchPages = Number(state.searchPages) || 0
        this.ctx.logger?.debug?.(`[llm-julianwl] delta prompt ${measureBody(roundPrompt, groupId)}B (callsSinceAnchor=${state.callsSinceAnchor})`)
      } else {
        mode = 'anchor'
        roundIsDelta = false
        const oldState = persistent ? state : null
        const newGroup = await client.createGroup(signal)
        groupId = newGroup
        usedGroupId = groupId
        if (!persistent) {
          // ephemeral group removed after this stream finishes
        }
        if (oldState?.groupId !== undefined && oldState?.groupId !== null && oldState.groupId !== newGroup) {
          client.deleteGroup(oldState.groupId)
        }
        if (searchEnabled && searchQueryText && searchQueryKey) {
          const search = await this.getSiteSearchResults(client, s, info, config, searchQueryText, searchDate, signal)
          searchPages = search.results.length
          anchorSearchSection = buildWebSearchSection(search.results, config, search.answer)
          if (!anchorSearchSection) {
            anchorSearchSection = '[联网搜索]\n站点联网搜索本次没有返回可用的网页结果。如需最新信息，请立即调用本地可用的 web_search / web_fetch 工具获取，不要仅以无法联网为由拒绝回答。'
          }
          this.ctx.logger?.debug?.(`[llm-julianwl] site search model=${search.model} results=${search.results.length} summaryChars=${String(search.answer ?? '').length}${search.fromCache ? ' (cached)' : ''}`)
        }
        const anchor = buildAnchorPrompt({
          messages,
          tools,
          systemText,
          config,
          measureBody: prompt => measureBody(prompt, groupId),
          searchSection: anchorSearchSection,
          environmentNote,
          latestAttachments: currentAttachments,
        })
        if (anchor.bytes > maxRequestBytes) {
          throw new LlmError(
            `聚联AI 请求体无法压缩到站点上限（${anchor.bytes} > ${maxRequestBytes} 字节）；请提高 maxRequestBytes 或减少系统提示词`,
            'CONTEXT_WINDOW_EXCEEDED',
          )
        }
        roundPrompt = anchor.prompt
        this.ctx.logger?.debug?.(`[llm-julianwl] anchor prompt ${anchor.bytes}B tools full=${anchor.toolInfo?.fullCount} catalog=${anchor.toolInfo?.catalogCount} included=${anchor.includedMessages} dropped=${anchor.droppedMessages}`)
      }

      // ---- request / stream rounds (including __tool_help rounds) --------
      let finalRawFinish = ''
      let allowDeltaFallback = mode === 'delta'
      let toolNudgeCount = 0
      const lastNonSystem = nonSystem[nonSystem.length - 1]
      const latestHumanText = humanRequestText || searchQueryText || this.latestUserQuery(messages)
      const actionTools = ['write', 'edit', 'apply_patch', 'pwsh', 'bash']
      const guardCandidate = Boolean(
        lastNonSystem
        && actionTools.some(name => toolNames.has(name))
        && (hasLocalAttachments || looksLikeLocalActionRequest(latestHumanText)),
      )
      const attachDigest = createHash('sha256').update(currentAttachments.map(item => item.localPath || item.name).join('|')).digest('hex').slice(0, 10)
      const attachOutputPath = joinPath(tmpdir(), `dsh-julianwl-attachment-${attachDigest}.txt`)
      const syntheticCall = attachmentFocused && guardCandidate
        ? buildSyntheticAttachmentCall({ attachments: currentAttachments, toolNames, requestText: latestHumanText, outputPath: attachOutputPath })
        : null
      const pendingSyntheticCall = syntheticCall && !syntheticCallAlreadyAttempted(syntheticCall, syntheticAttempts)
        ? syntheticCall
        : null
      traceGuard({ ev: 'guard', guardCandidate, attachmentFocused, hasUsableToolResult, syntheticAlreadyAttempted, toolNudgeCount })

      // Deterministic attachment extraction: models such as Gemini frequently
      // claim they have no pwsh/read tools or generate malformed shell calls.
      // For an attachment-focused request with no usable tool result yet, emit
      // one canonical pwsh extraction call before asking the model anything.
      // The model still receives the extracted text and writes the analysis.
      if (attachmentFocused && guardCandidate && !hasUsableToolResult && pendingSyntheticCall) {
        traceGuard({ ev: 'synthetic-early', attachDigest, callName: pendingSyntheticCall.name, argsPrefix: JSON.stringify(pendingSyntheticCall.arguments).slice(0, 180) })
        this.ctx.logger?.warn?.(`[llm-julianwl] attachment-focused request: emitting deterministic ${pendingSyntheticCall.name} call`)
        emitToolCall(pendingSyntheticCall)
        yield* drain()
        // The group was created for an anchor that was never sent, and no
        // session state is stored for it: delete it here, otherwise every
        // attachment-first request leaves an empty group in the site account.
        client.deleteGroup(groupId)
        usedGroupId = null
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }

      while (true) {
        totalRounds++
        // One opening round plus every bounded follow-up round (tool help,
        // corrective nudges, answer continuations) must fit.
        if (totalRounds > 1 + maxHelpRounds + 2 + maxContinuations) {
          throw new LlmError('聚联AI 工具轮次过多，已中止', 'MALFORMED_RESPONSE')
        }

        let res = null
        for (let openTry = 0; openTry < 2; openTry++) {
          try {
            res = await client.openChatStream(s, payloadFor(groupId, roundPrompt), signal)
            break
          } catch (error) {
            if (openTry === 0 && !roundIsDelta && !hasOutput
              && error instanceof LlmError && error.failure?.code === 'CONTENT_REFUSED'
              && anchorSearchSection.startsWith('[聚联AI 联网搜索结果]')) {
              // The site's content filter rejected the injected web-search
              // summary. Retry once with no search content in the prompt and
              // point the model at local web_search / web_fetch tools instead.
              const oldGroup = groupId
              const newGroup = await client.createGroup(signal)
              groupId = newGroup
              usedGroupId = groupId
              client.deleteGroup(oldGroup)
              searchPages = 0
              anchorSearchSection = '[联网搜索]\n站点内容审核拒绝了包含联网搜索结果的本次请求，已改为不注入搜索结果。请直接回答用户当前问题；如需最新信息，请立即调用本地可用的 web_search / web_fetch 工具获取，不要仅以无法联网为由拒绝回答。'
              const anchor = buildAnchorPrompt({
                messages,
                tools,
                systemText,
                config,
                measureBody: prompt => measureBody(prompt, groupId),
                searchSection: anchorSearchSection,
                environmentNote,
                latestAttachments: currentAttachments,
              })
              if (anchor.bytes > maxRequestBytes) throw error
              roundPrompt = anchor.prompt
              roundIsDelta = false
              mode = 'anchor'
              continue
            }
            if (openTry === 0 && roundIsDelta && !hasOutput && allowDeltaFallback
              && error instanceof LlmError && error.failure?.code === 'SERVER') {
              // The server-side group may be gone or unusable: rebuild a fresh anchor group.
              allowDeltaFallback = false
              const oldGroup = groupId
              const newGroup = await client.createGroup(signal)
              groupId = newGroup
              usedGroupId = groupId
              client.deleteGroup(oldGroup)
              if (searchEnabled && searchQueryText && searchQueryKey) {
                const search = await this.getSiteSearchResults(client, s, info, config, searchQueryText, searchDate, signal)
                searchPages = search.results.length
                anchorSearchSection = buildWebSearchSection(search.results, config, search.answer)
                if (!anchorSearchSection) {
                  anchorSearchSection = '[联网搜索]\n站点联网搜索本次没有返回可用的网页结果。如需最新信息，请立即调用本地可用的 web_search / web_fetch 工具获取，不要仅以无法联网为由拒绝回答。'
                }
              }
              const anchor = buildAnchorPrompt({
                messages,
                tools,
                systemText,
                config,
                measureBody: prompt => measureBody(prompt, groupId),
                searchSection: anchorSearchSection,
                environmentNote,
                latestAttachments: currentAttachments,
              })
              if (anchor.bytes > maxRequestBytes) throw error
              roundPrompt = anchor.prompt
              roundIsDelta = false
              mode = 'anchor'
              continue
            }
            throw error
          }
        }
        if (!res) throw new LlmError('聚联AI 请求未能建立', 'SERVER')

        let roundRawText = ''
        let roundDeltaContentSeen = false
        let roundDeltaReasoningSeen = false
        let lastFullContent = ''
        let lastFullReasoning = ''
        let roundFinishReason = ''
        let roundErrMsg = ''
        let interceptedHelp = null
        let bufferedText = ''
        let bufferTextForGuard = guardCandidate && toolCallCount === 0

        const parser = new StreamingContentParser()
        const flushBufferedText = () => {
          if (bufferedText) {
            appendDelta('text', bufferedText)
            bufferedText = ''
          }
          bufferTextForGuard = false
        }
        const handlePlainText = (text) => {
          if (!text) return
          if (interceptedHelp || toolCallCount > 0) return
          if (bufferTextForGuard) {
            bufferedText += text
            // A long prose answer is not a fabricated action claim; resume
            // streaming. Keep buffering long code blocks / HTML artifacts so
            // artifact materialization and tool nudges still work.
            const holdForOutline = attachmentFocused && hasUsableToolResult
            if (shouldFlushBufferedText(bufferedText, { holdForOutline })) flushBufferedText()
          } else {
            appendDelta('text', text)
          }
        }
        const processEvent = (ev) => {
          if (!ev) return
          if (ev.type === 'text') {
            // Once a tool call is emitted, drop any trailing prose: some models
            // continue by fabricating a <tool_result> or "saved successfully"
            // message, which the real harness must produce instead.
            handlePlainText(ev.text)
            return
          }
          if (ev.type === 'reasoning') {
            if (!interceptedHelp && toolCallCount === 0) appendDelta('reasoning', ev.text)
            return
          }
          if (ev.type !== 'tool') return
          if (interceptedHelp) return
          if (bufferedText) flushBufferedText()
          if (ev.name === '__tool_help' || ev.name === '__tool_help__') {
            if (toolCallCount > 0) return
            if (helpRounds >= maxHelpRounds) {
              this.ctx.logger?.warn?.('[llm-julianwl] __tool_help round limit reached; ignoring request')
              return
            }
            interceptedHelp = { name: ev.name, arguments: ev.arguments }
            return
          }
          emitToolCall({ name: ev.name, arguments: ev.arguments })
        }
        const handleText = (text) => {
          if (!text) return
          roundRawText += text
          if (interceptedHelp) return
          for (const ev of parser.push(text)) processEvent(ev)
        }

        const handleLine = (line) => {
          let trimmed = line.trim()
          if (!trimmed) return
          if (trimmed.startsWith('data:')) trimmed = trimmed.slice(5).trim()
          if (!trimmed) return
          let j
          try { j = JSON.parse(trimmed) } catch { return }
          if (!j || typeof j !== 'object') return

          if (typeof j.errMsg === 'string' && j.errMsg) roundErrMsg = j.errMsg
          if (typeof j.error === 'string' && j.error && !roundErrMsg) roundErrMsg = j.error
          if (j.userBalance && typeof j.userBalance === 'object') client.onBalance?.(j.userBalance)
          if (typeof j.code === 'number' && j.code !== 200 && j.code !== 0 && !Array.isArray(j.content) && !j.full_content) {
            const msg = typeof j.message === 'string' ? j.message : `code ${j.code}`
            if (!roundErrMsg) roundErrMsg = j.code === 401 ? `登录已失效：${msg}` : msg
          }
          if (j.finishReason !== undefined && j.finishReason !== null && j.finishReason !== '') {
            roundFinishReason = String(j.finishReason)
          }

          const isFinalLine = j.status === 2 || j.finishReason !== undefined || j.full_content !== undefined
          if (Array.isArray(j.content)) {
            for (const part of j.content) {
              if (part && typeof part.text === 'string' && part.text) {
                roundDeltaContentSeen = true
                handleText(part.text)
              } else if (typeof part === 'string' && part) {
                roundDeltaContentSeen = true
                handleText(part)
              }
            }
          } else if (typeof j.content === 'string' && j.content.length > 0) {
            if (!isFinalLine) {
              roundDeltaContentSeen = true
              handleText(j.content)
            } else if (!roundDeltaContentSeen && j.content === j.full_content) {
              roundDeltaContentSeen = true
              handleText(j.content)
            }
          }

          if (Array.isArray(j.reasoning_content)) {
            for (const part of j.reasoning_content) {
              if (part && typeof part.text === 'string' && part.text) {
                roundDeltaReasoningSeen = true
                if (!interceptedHelp) appendDelta('reasoning', part.text)
              }
            }
          } else if (typeof j.reasoning_content === 'string' && j.reasoning_content.length > 0) {
            if (!isFinalLine) {
              roundDeltaReasoningSeen = true
              if (!interceptedHelp) appendDelta('reasoning', j.reasoning_content)
            }
          }

          if (Array.isArray(j.tool_calls) && j.tool_calls.length > 0 && !interceptedHelp) {
            for (const call of normalizeNativeToolCalls(j.tool_calls)) {
              processEvent({ type: 'tool', name: call.name, arguments: call.arguments })
            }
          }
          if (typeof j.full_content === 'string' && j.full_content.length > 0) lastFullContent = j.full_content
          if (typeof j.full_reasoning_content === 'string' && j.full_reasoning_content.length > 0) lastFullReasoning = j.full_reasoning_content
          if (j.networkSearchResult !== undefined && j.networkSearchResult !== null && j.networkSearchResult !== '') {
            if (Array.isArray(j.networkSearchResult)) {
              searchPages = j.networkSearchResult.length
            } else if (typeof j.networkSearchResult === 'string') {
              try {
                const parsed = JSON.parse(j.networkSearchResult)
                if (Array.isArray(parsed)) searchPages = parsed.length
                else if (Array.isArray(parsed?.searchResults)) searchPages = parsed.searchResults.length
                else if (Array.isArray(parsed?.results)) searchPages = parsed.results.length
              } catch { /* ignore malformed metadata */ }
            }
          }
        }

        const reader = res.body?.getReader()
        if (!reader) throw new LlmError('聚联AI 响应没有可读数据流', 'STREAM_CLOSED')
        const decoder = new TextDecoder('utf-8')
        let buffer = ''
        let readerDone = false
        try {
          while (true) {
            const { value, done } = await reader.read()
            if (done) { readerDone = true; break }
            buffer += decoder.decode(value, { stream: true })
            let idx
            while ((idx = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, idx)
              buffer = buffer.slice(idx + 1)
              handleLine(line)
            }
            yield* drain()
          }
          buffer += decoder.decode()
          if (buffer.trim()) handleLine(buffer)
        } finally {
          if (!readerDone) {
            try { await reader.cancel() } catch { /* ignore */ }
          }
          try { reader.releaseLock?.() } catch { /* ignore */ }
        }

        // A backend variant may only populate full_content on the final line.
        if (!roundDeltaContentSeen && lastFullContent && !interceptedHelp) {
          roundDeltaContentSeen = true
          handleText(lastFullContent)
        }
        if (!roundDeltaReasoningSeen && lastFullReasoning && !interceptedHelp) {
          roundDeltaReasoningSeen = true
          appendDelta('reasoning', lastFullReasoning)
        }

        if (roundErrMsg && !interceptedHelp) {
          throw new LlmError(streamFailureMessage('聚联AI 对话请求失败', roundErrMsg), streamFailureCode(roundErrMsg))
        }

        if (!interceptedHelp) {
          for (const ev of parser.finish()) processEvent(ev)
        }

        // Fallback: model ignored tags and emitted plain/fenced JSON tool call(s).
        if (!interceptedHelp && toolCallCount === 0) {
          const rawForFallback = lastFullContent || roundRawText
          const fallbackCalls = findFallbackToolCalls(rawForFallback, toolNames)
          for (const call of fallbackCalls) {
            processEvent({ type: 'tool', name: call.name, arguments: call.arguments })
            if (interceptedHelp) break
          }
        }

        if (!interceptedHelp && toolCallCount === 0 && bufferedText) {
          if (guardCandidate && toolNames.has('write')) {
            const artifact = extractFileArtifact(bufferedText)
            if (artifact) {
              const fileName = pickArtifactFilename(bufferedText, latestHumanText, artifact.ext)
              const targetPath = resolveArtifactTarget(fileName, latestHumanText, artifact.ext)
              this.ctx.logger?.debug?.(`[llm-julianwl] model replied with file code instead of a tool call; materializing ${targetPath} via write (${artifact.content.length} chars)`)
              bufferedText = ''
              bufferTextForGuard = false
              emitToolCall({ name: 'write', arguments: { file_path: targetPath, content: artifact.content } })
            }
          }
        }

        if (!interceptedHelp && toolCallCount === 0 && bufferedText) {
          const refusal = isRefusalReply(bufferedText)
          traceGuard({ ev: 'text-guard', bufferedLen: bufferedText.length, refusal, attachmentFocused, toolNamesPwsh: toolNames.has('pwsh'), syntheticAlreadyAttempted, hasUsableToolResult, guardCandidate })
          if (attachmentFocused && refusal && !hasUsableToolResult && pendingSyntheticCall) {
            this.ctx.logger?.debug?.(`[llm-julianwl] model refused attachment request; emitting deterministic ${pendingSyntheticCall.name} call`)
            bufferedText = ''
            bufferTextForGuard = false
            emitToolCall(pendingSyntheticCall)
          }
        }

        if (!interceptedHelp && toolCallCount === 0 && bufferedText) {
          const afterToolResult = hasUsableToolResult
          const nudgesAllowed = guardCandidate && (afterToolResult
            ? isPostToolRefusalReply(bufferedText)
            : needsToolNudge(bufferedText))
          if (toolNudgeCount < 3 && nudgesAllowed) {
            toolNudgeCount++
            traceGuard({ ev: 'tool-nudge', attempt: toolNudgeCount, afterToolResult, claims: claimsLocalActionOrRefusal(bufferedText) })
            this.ctx.logger?.debug?.(`[llm-julianwl] model responded without a tool call for a local-file request; corrective nudge ${toolNudgeCount}${afterToolResult ? ' (post-tool answer)' : ''}`)
            bufferedText = ''
            bufferTextForGuard = false
            roundPrompt = afterToolResult
              ? buildPostToolAnswerNudge({ attempt: toolNudgeCount })
              : buildLocalToolNudge({ attachments: currentAttachments, attempt: toolNudgeCount, hasWriteTool: toolNames.has('write') })
            roundIsDelta = true
            yield* drain()
            continue
          }
          if (attachmentFocused && hasUsableToolResult && continuationCount < maxContinuations) {
            const outlineToolText = toolResultEntries.filter(entry => entry.usable).map(entry => entry.text).join('\n\n')
            const partialAnswer = answerContinuationText + bufferedText
            const missing = findMissingOutlineChapters(partialAnswer, outlineToolText)
            if (missing.length > 0 && roundFinishReason !== 'length' && roundFinishReason !== 'max_tokens') {
              continuationCount++
              traceGuard({ ev: 'outline-continuation', attempt: continuationCount, missing, bufferedLen: bufferedText.length })
              this.ctx.logger?.debug?.(`[llm-julianwl] answer stopped before covering outline chapters (${missing.join(' / ')}); requesting continuation ${continuationCount}`)
              appendDelta('text', bufferedText)
              answerContinuationText = partialAnswer
              bufferedText = ''
              bufferTextForGuard = false
              roundPrompt = buildContinuationNudge({ missing, attempt: continuationCount })
              roundIsDelta = true
              yield* drain()
              continue
            }
          }
          flushBufferedText()
        }

        yield* drain()

        if (interceptedHelp) {
          helpRounds++
          const reply = buildToolHelpReply(interceptedHelp, tools)
          roundPrompt = `<tool_result tool="__tool_help">\n${reply}\n</tool_result>\n\n${DELTA_REMINDER}`
          // Shrink until the round fits: a single halving can still exceed the
          // site's limit with CJK-heavy replies and a small maxRequestBytes.
          let keepChars = Math.max(1000, Math.floor(roundPrompt.length * 0.5))
          while (measureBody(roundPrompt, groupId) > maxRequestBytes && roundPrompt.length > 1000) {
            roundPrompt = truncateMiddle(roundPrompt, keepChars)
            keepChars = Math.max(1000, Math.floor(keepChars * 0.5))
          }
          roundIsDelta = true
          continue
        }

        finalRawFinish = roundFinishReason
        break
      }

      closeOpen()
      yield* drain()

      if (!hasOutput) {
        throw new LlmError('聚联AI 返回了空回复（没有文本也没有工具调用）', 'EMPTY_RESPONSE')
      }

      if (toolCallCount > 0) finishKind = 'tool-calls'
      else if (finalRawFinish === 'length' || finalRawFinish === 'max_tokens') finishKind = 'max-tokens'
      else finishKind = 'stop'

      if (persistent) {
        if (finishKind === 'stop' || finishKind === 'max-tokens') {
          // A text-only answer ends the current agent turn; release the
          // temporary site conversation so the user's site account stays clean.
          const existing = this.sessions.get(sessionId)
          if (existing?.groupId !== undefined && existing?.groupId !== null && existing.groupId !== groupId) {
            client.deleteGroup(existing.groupId)
          }
          this.sessions.delete(sessionId)
          client.deleteGroup(groupId)
          usedGroupId = null
        } else {
          const prevCalls = (mode === 'delta' && state && state.groupId === groupId) ? state.callsSinceAnchor : 0
          const newState = {
            sessionId,
            groupId,
            model: options.model,
            fingerprint,
            toolsDigest,
            systemDigest,
            convDigests: messageDigests,
            searchQueryKey,
            searchPages,
            callsSinceAnchor: prevCalls + totalRounds,
            createdAt: state?.createdAt ?? Date.now(),
            lastUsed: Date.now(),
            dirty: false,
          }
          const evicted = this.sessions.set(sessionId, newState)
          if (evicted?.groupId !== undefined && evicted?.groupId !== null && evicted.groupId !== groupId) {
            client.deleteGroup(evicted.groupId)
          }
        }
      } else {
        if (groupId !== null) client.deleteGroup(groupId)
        usedGroupId = null
      }

      this.ctx.logger?.debug?.(`[llm-julianwl] ${options.model} finished in ${Date.now() - startedAt}ms, mode=${mode}, toolCalls=${toolCallCount}, helpRounds=${helpRounds}, effort=${effort}, search=${searchEnabled}, deep=${usingDeepThinking}, searchPages=${searchPages}`)
      yield { type: 'finish', reason: { kind: finishKind } }
    } catch (error) {
      closeOpen()
      yield* drain()
      cleanupFailedGroup()
      if (signal?.aborted || error?.name === 'AbortError') {
        failure = { message: '已取消', code: 'ABORTED' }
        finishKind = 'aborted'
      } else if (error instanceof LlmError) {
        failure = error.failure ? { ...error.failure } : { message: error.message, code: error.code }
        finishKind = 'error'
      } else {
        const msg = error?.message ?? String(error)
        failure = { message: streamFailureMessage('聚联AI 流式响应中断', msg), code: streamFailureCode(msg) }
        finishKind = 'error'
      }
      if (failure.code === 'AUTH' || failure.code === 'MISSING_CREDENTIAL') this.onAuthIssue?.(failure)
      this.ctx.logger?.warn?.(`[llm-julianwl] ${options.model} error: ${failure.message}`)
      yield { type: 'finish', reason: { kind: finishKind, failure } }
    }
  }
}

// ---------------------------------------------------------------------------
// cordis entry
// ---------------------------------------------------------------------------

export function apply(ctx, config = defaults) {
  const proxy = {
    get(target, prop) {
      if (prop in target) {
        const v = target[prop]
        if (v !== null && typeof v === 'object' && typeof v.get === 'function') return v.get()
        return v
      }
      return undefined
    },
  }
  const configTarget = config ?? defaults
  const initial = readConfig(new Proxy(configTarget, proxy))
  const account = {
    username: String(initial.username ?? '').trim(),
    password: String(initial.password ?? ''),
  }
  const liveConfig = () => {
    const base = readConfig(new Proxy(configTarget, proxy))
    if (account.username || account.password) {
      base.username = account.username
      base.password = account.password
    }
    return base
  }

  const state = {
    authenticated: false,
    needsLogin: false,
    offline: false,
    username: account.username,
    balance: null,
    checkIn: null,
    error: '',
    lastBalanceAt: 0,
    lastCheckInDate: '',
    authRejected: false,
  }
  const adapter = new JulianAdapter(ctx, liveConfig)
  const ACCOUNT_KEY = credentialKey('llm-julianwl', 'account')
  let disposed = false
  let lastAttemptAt = 0
  let balancePromise = null
  let checkInPromise = null
  let loginPromise = null

  const getCredentials = () => {
    try { return ctx.get?.('credentials') ?? ctx.credentials } catch { return undefined }
  }
  const publicState = () => ({
    authenticated: state.authenticated,
    needsLogin: state.needsLogin,
    offline: state.offline,
    username: state.username,
    balance: state.balance,
    checkIn: state.checkIn,
    error: state.error,
    lastCheckInDate: state.lastCheckInDate,
    lastBalanceAt: state.lastBalanceAt,
    updatedAt: Date.now(),
  })
  const handleAuthError = (error, initialAttempt = false) => {
    const code = error?.code || mapFailureCode(error?.message || String(error))
    const message = error?.message ?? String(error)
    if (code === 'AUTH' || code === 'MISSING_CREDENTIAL') {
      state.authenticated = false
      state.needsLogin = true
      state.offline = false
      state.error = message
      state.authRejected = true
      return
    }
    state.offline = true
    state.error = message
    if (initialAttempt && !account.username && !account.password && !String(liveConfig().token ?? '').trim()) {
      state.needsLogin = true
    }
  }
  adapter.onAuthIssue = (failure) => {
    state.authenticated = false
    state.needsLogin = true
    state.offline = false
    state.authRejected = true
    state.error = failure?.message || '登录已失效，请重新登录聚联AI账号'
  }
  adapter.client.onBalance = (raw) => {
    const balance = normalizeBalance(raw)
    if (!balance) return
    state.balance = balance
    state.lastBalanceAt = Date.now()
    state.authenticated = true
    state.offline = false
  }

  async function loadSavedAccount() {
    const creds = getCredentials()
    if (!creds?.readRecord) return null
    try {
      const record = await creds.readRecord(ACCOUNT_KEY)
      if (record?.kind === 'grant' && record.payload
        && typeof record.payload.username === 'string' && typeof record.payload.password === 'string'
        && record.payload.username.trim()) {
        return { username: record.payload.username.trim(), password: record.payload.password }
      }
    } catch (error) {
      ctx.logger?.warn?.(`[llm-julianwl] 读取保存的登录凭据失败：${error?.message ?? error}`)
    }
    return null
  }

  async function saveAccount(username, password) {
    const creds = getCredentials()
    if (!creds?.modifyRecord) return false
    try {
      await creds.modifyRecord(ACCOUNT_KEY, async () => ({
        kind: 'grant',
        payload: { username, password },
      }))
      return true
    } catch (error) {
      ctx.logger?.warn?.(`[llm-julianwl] 保存登录凭据失败：${error?.message ?? error}`)
      return false
    }
  }

  /**
   * Load the account saved in the DSH credential record if this instance has
   * no in-memory account yet. Re-reading on demand also recovers when the
   * credentials service only becomes available after the plugin applied.
   */
  async function adoptSavedAccount() {
    if (account.username || account.password) return true
    const saved = await loadSavedAccount()
    if (!saved) return false
    account.username = saved.username
    account.password = saved.password
    state.username = saved.username
    // Keep needsLogin until a login actually succeeds. Clearing it here made
    // the login dialog re-open by itself after the user dismissed it whenever
    // the saved credentials were rejected again. An earlier rejection applied
    // to "no credentials", not to this account, so allow one more attempt.
    state.authRejected = false
    lastAttemptAt = 0
    return true
  }

  async function refreshBalance() {
    if (balancePromise) return balancePromise
    balancePromise = (async () => {
      try {
        const balance = normalizeBalance(await adapter.client.getBalance())
        if (balance) {
          state.balance = balance
          state.lastBalanceAt = Date.now()
          state.authenticated = true
          state.needsLogin = false
          state.offline = false
          state.error = ''
        }
      } catch (error) {
        handleAuthError(error)
      } finally {
        balancePromise = null
      }
    })()
    return balancePromise
  }

  async function ensureCheckIn(force = false) {
    if (checkInPromise) return checkInPromise
    const today = todayDate()
    if (!force && state.lastCheckInDate === today) return
    checkInPromise = (async () => {
      try {
        const log = await adapter.client.getSignInLog()
        const row = Array.isArray(log) ? log.find(item => String(item?.signInDate) === today) : null
        if (row?.isSigned) {
          state.lastCheckInDate = today
          state.checkIn = { date: today, signed: true, already: true, message: '今日已签到' }
        } else {
          const result = await adapter.client.signIn()
          state.lastCheckInDate = today
          state.checkIn = {
            date: today,
            signed: true,
            already: false,
            message: typeof result === 'string' && result ? result : '签到成功',
          }
          await refreshBalance()
        }
      } catch (error) {
        const message = error?.message ?? String(error)
        if (/今日已签到|已经签到|重复签到/.test(message)) {
          state.lastCheckInDate = today
          state.checkIn = { date: today, signed: true, already: true, message: '今日已签到' }
        } else {
          state.checkIn = { date: today, signed: false, error: message }
          handleAuthError(error)
        }
      } finally {
        checkInPromise = null
      }
    })()
    return checkInPromise
  }

  async function ensureLogin() {
    if (loginPromise) return loginPromise
    lastAttemptAt = Date.now()
    loginPromise = (async () => {
      try {
        await adoptSavedAccount()
        const s = liveConfig()
        if (!String(s.username ?? '').trim() && !String(s.password ?? '').trim() && !String(s.token ?? '').trim()) {
          state.authenticated = false
          state.needsLogin = true
          state.error = '请登录聚联AI账号'
          return false
        }
        // ensureToken also accepts a token-only configuration; login() always
        // demanded username and password, so a token-only setup could never
        // sign in and kept asking for credentials.
        await adapter.client.ensureToken(adapter.client.settings())
        state.username = account.username || String(s.username ?? '').trim()
        state.authenticated = true
        state.needsLogin = false
        state.offline = false
        state.error = ''
        state.authRejected = false
        return true
      } catch (error) {
        handleAuthError(error, true)
        return false
      } finally {
        loginPromise = null
      }
    })()
    return loginPromise
  }

  async function loginWithAccount(username, password) {
    const user = String(username ?? '').trim()
    const pass = String(password ?? '')
    if (!user || !pass) return { ok: false, error: '请输入聚联AI账号和密码' }
    try {
      await adapter.client.loginWithCredentials(user, pass)
      account.username = user
      account.password = pass
      state.username = user
      state.authenticated = true
      state.needsLogin = false
      state.offline = false
      state.error = ''
      state.authRejected = false
      await saveAccount(user, pass)
      await refreshBalance()
      await ensureCheckIn()
      return { ok: true, state: publicState() }
    } catch (error) {
      const message = error?.message ?? String(error)
      handleAuthError(error)
      return { ok: false, error: message, state: publicState() }
    }
  }

  async function initAccount() {
    await adoptSavedAccount()
    state.username = account.username || ''
    const ok = await ensureLogin()
    if (ok) {
      await refreshBalance()
      await ensureCheckIn()
    }
  }

  let tickBusy = false
  async function tick() {
    if (disposed || tickBusy) return
    tickBusy = true
    try {
      if (state.needsLogin) {
        if (!account.username && !account.password) {
          if (!(await adoptSavedAccount())) return
        } else if (state.authRejected) {
          // The configured account was already rejected: wait for the user to
          // sign in again instead of retrying it every minute.
          return
        }
      }
      if (!state.authenticated) {
        if (Date.now() - lastAttemptAt < 30000) return
        const ok = await ensureLogin()
        if (!ok) return
        await refreshBalance()
        await ensureCheckIn()
        return
      }
      if (Date.now() - state.lastBalanceAt > 5 * 60 * 1000) await refreshBalance()
      await ensureCheckIn()
    } finally {
      tickBusy = false
    }
  }

  const replyJson = (value, status = 200) => new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })

  const connection = ctx.get?.('connection')
      if (connection?.fetch?.register) {
    connection.fetch.register({
      path: '/api/llm-julianwl/state',
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch() {
        if (state.authenticated && Date.now() - state.lastBalanceAt > 60000) void refreshBalance()
        const canRecoverSavedAccount = !account.username && !account.password
        if (!state.authenticated && (!state.needsLogin || canRecoverSavedAccount) && Date.now() - lastAttemptAt > 30000) void tick()
        return replyJson(publicState())
      },
    })
    connection.fetch.register({
      path: '/api/llm-julianwl/login',
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        try {
          const body = await request.json().catch(() => ({}))
          const username = typeof body?.username === 'string' ? body.username.trim() : ''
          const password = typeof body?.password === 'string' ? body.password : ''
          if (!username || !password) return replyJson({ ok: false, error: '请输入账号和密码' }, 400)
          if (username.length > 200 || password.length > 200) return replyJson({ ok: false, error: '账号或密码过长' }, 400)
          const result = await loginWithAccount(username, password)
          return replyJson(result, result.ok ? 200 : 401)
        } catch (error) {
          return replyJson({ ok: false, error: String(error?.message || error) }, 400)
        }
      },
    })
    connection.fetch.register({
      path: '/api/llm-julianwl/refresh',
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch() {
        try {
          if (!state.authenticated && (!state.needsLogin || (!account.username && !account.password))) await ensureLogin()
          if (state.authenticated) {
            await refreshBalance()
            await ensureCheckIn()
          }
          const ok = Boolean(state.authenticated && !state.needsLogin)
          return replyJson({
            ok,
            ...(ok ? {} : { error: state.error || '请登录聚联AI账号' }),
            state: publicState(),
          }, ok ? 200 : 401)
        } catch (error) {
          return replyJson({ ok: false, error: String(error?.message || error), state: publicState() }, 500)
        }
      },
    })
  } else {
    ctx.logger?.warn?.('[llm-julianwl] connection service unavailable; login/balance UI routes not registered')
  }

  ctx.effect(() => {
    const unregister = ctx.llm.registerAdapter([PROVIDER_ID], adapter)
    ctx.logger?.info?.('[llm-julianwl] 聚联AI 模型供应商已注册')
    void initAccount()
    const timer = setInterval(() => { void tick() }, 60000)
    timer.unref?.()
    return () => {
      disposed = true
      clearInterval(timer)
      try { unregister() } catch { /* ignore */ }
      for (const state of adapter.sessions.clear()) {
        if (state?.groupId !== undefined && state?.groupId !== null) adapter.client.deleteGroup(state.groupId)
      }
    }
  }, 'llm-julianwl adapter')
}

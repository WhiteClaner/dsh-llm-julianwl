/**
 * HTTP client for chat.julianwl.com (聚联AI).
 *
 * Handles login/token refresh, the model catalog, chat-group lifecycle, and
 * opening the NDJSON chat stream. Every request carries attribution headers.
 */
import { LlmError, attributionHeaders } from '@deepseek-ai/dsh-llm'

export const DEFAULT_BASE_URL = 'https://chat.julianwl.com'

export const DEFAULT_MODELS = [
  { model: 'gpt-5.3-codex-high', modelName: '🔵 Julian-5.3', modelDescription: '擅长代码与 Agent 任务（普通额度，1/次）', deduct: 1, deductType: 1, maxRounds: 12, isNetworkSearch: true, deepThinkingType: 2 },
  { model: 'gpt-4o-2024-08-06', modelName: '🔵 Julian-4o', modelDescription: 'GPT-4o（普通额度，1/次）', deduct: 1, deductType: 1, maxRounds: 12, isNetworkSearch: false, deepThinkingType: 2 },
  { model: 'gpt-4.1', modelName: '🔵 Julian-4.1', modelDescription: 'GPT-4.1（普通额度，10/次）', deduct: 10, deductType: 1, maxRounds: 12, isNetworkSearch: true, deepThinkingType: 0 },
  { model: 'gpt-5.4', modelName: '🟢 Julian-5.4', modelDescription: 'GPT-5.4（高级额度，10/次）', deduct: 10, deductType: 2, maxRounds: 12, isNetworkSearch: true, deepThinkingType: 2 },
  { model: 'gpt-5.6-sol', modelName: '🟢 Julian-5.6-sol', modelDescription: 'GPT-5.6-sol（高级额度，10/次）', deduct: 10, deductType: 2, maxRounds: 12, isNetworkSearch: false, deepThinkingType: 2 },
  { model: 'gpt-6-astra', modelName: '🟢 Julian-6-Astra', modelDescription: 'GPT-6-Astra（高级额度，20/次）', deduct: 20, deductType: 2, maxRounds: 12, isNetworkSearch: false, deepThinkingType: 2 },
  { model: 'grok-4', modelName: '🔵 Grok-4', modelDescription: 'Grok-4（普通额度，10/次）', deduct: 10, deductType: 1, maxRounds: 20, isNetworkSearch: false, deepThinkingType: 0 },
  { model: 'grok-4.1', modelName: '🔵 Grok-4.1', modelDescription: 'Grok-4.1（普通额度，10/次）', deduct: 10, deductType: 1, maxRounds: 20, isNetworkSearch: false, deepThinkingType: 0 },
  { model: 'grok-4.2', modelName: '🟢 Grok-4.2', modelDescription: 'Grok-4.2（高级额度，10/次）', deduct: 10, deductType: 2, maxRounds: 20, isNetworkSearch: false, deepThinkingType: 2 },
  { model: 'gemini-2.5-pro-exp-03-25', modelName: '🔵 Gemini-2.5-Pro-exp', modelDescription: 'Gemini 2.5 Pro（普通额度，10/次）', deduct: 10, deductType: 1, maxRounds: 12, isNetworkSearch: true, deepThinkingType: 2 },
  { model: 'gemini-3-pro', modelName: '🟢 Gemini-3-Pro', modelDescription: 'Gemini 3 Pro（高级额度，20/次）', deduct: 20, deductType: 2, maxRounds: 12, isNetworkSearch: false, deepThinkingType: 2 },
  { model: 'claude-4.5-sonnet', modelName: '🟢 Claude-4.6-sonnet', modelDescription: 'Claude 4.6 Sonnet（高级额度，50/次）', deduct: 50, deductType: 2, maxRounds: 12, isNetworkSearch: false, deepThinkingType: 2 },
  { model: 'claude-4-8-opus', modelName: '🟢 Claude-4.8-Opus', modelDescription: 'Claude 4.8 Opus（高级额度，50/次）', deduct: 50, deductType: 2, maxRounds: 12, isNetworkSearch: false, deepThinkingType: 2 },
  { model: 'gpt-image-2', modelName: '🟢 GPT-image-2', modelDescription: '最强绘图模型（绘画额度，15/次）', deduct: 15, deductType: 3, maxRounds: 12, isNetworkSearch: false, deepThinkingType: 0 },
]

export function mapFailureCode(message) {
  const text = String(message ?? '')
  if (/服务器内部错误|internal server error/i.test(text)) return 'SERVER'
  if (/登录.*失效|请重新登录|未登录|token.*(失效|过期|无效)|unauthor|401/i.test(text)) return 'AUTH'
  if (/余额|积分|额度|次数.*(不足|用完|耗尽)|quota|balance|insufficient|exhausted/i.test(text)) return 'QUOTA'
  if (/429|rate.?limit|频繁|too many|请求过多/i.test(text)) return 'RATE_LIMIT'
  if (/不存在|未知模型|unsupported model|model.*not found|does not exist|not found/i.test(text)) return 'MODEL_UNSUPPORTED'
  if (/timeout|timed out|超时/i.test(text)) return 'TIMEOUT'
  if (/context|too long|超过.*(长度|上限)|maximum.*token|上下文/i.test(text)) return 'CONTEXT_WINDOW_EXCEEDED'
  if (/content.?filter|敏感|违规|审核/i.test(text)) return 'CONTENT_REFUSED'
  return 'SERVER'
}

// Models listed by the site but currently unusable upstream (verified:
// deepseek-v3.1 -> 400 model does not exist; sora_image -> 503 no channel).
const UNUSABLE_SITE_MODELS = new Set(['deepseek-v3.1', 'sora_image'])

export function cleanModelName(name) {
  return String(name ?? '').replace(/^[^\p{L}\p{N}]+/u, '').trim()
}

export function contextWindowFor(model) {
  if (/claude/i.test(model)) return 200000
  if (/gemini-3/i.test(model)) return 1048576
  if (/gemini-2\.5/i.test(model)) return 1048576
  if (/grok-4/i.test(model)) return 256000
  if (/gpt-4\.1/i.test(model)) return 1000000
  if (/gpt-4o/i.test(model)) return 128000
  if (/gpt-5|gpt-6/i.test(model)) return 256000
  return 128000
}

export class JulianClient {
  constructor(getConfig, logger) {
    this.getConfig = getConfig
    this.logger = logger
    this.token = ''
    this.credentialKey = ''
    this.rejectedStaticToken = ''
    this.loginPromise = null
    this.catalog = null
    this.catalogAt = 0
    this.catalogPromise = null
    this.onBalance = null
  }

  settings() {
    const s = this.getConfig()
    const out = { ...s }
    out.baseURL = String(s.baseURL || DEFAULT_BASE_URL).replace(/\/+$/, '')
    return out
  }

  headers(s, token, extra = {}) {
    const h = {
      'content-type': 'application/json',
      'accept': 'application/json, application/octet-stream',
      'x-website-domain': s.baseURL,
      'origin': s.baseURL,
      'referer': s.baseURL + '/',
      ...attributionHeaders(),
      ...extra,
    }
    if (token) h.authorization = `Bearer ${token}`
    return h
  }

  timeoutSignal(signal, ms) {
    const timeout = AbortSignal.timeout(Math.max(1000, Number(ms) || 600000))
    if (!signal) return timeout
    if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout])
    return signal
  }

  syncCredentialCache(s) {
    const key = `${s.baseURL}\u0000${s.username ?? ''}\u0000${s.password ?? ''}\u0000${s.token ?? ''}`
    if (key !== this.credentialKey) {
      this.credentialKey = key
      this.token = ''
      this.rejectedStaticToken = ''
      this.catalog = null
      this.catalogAt = 0
    }
  }

  async rawFetch(s, path, { method = 'GET', body, token, signal, timeoutMs } = {}) {
    const url = s.baseURL + path
    try {
      return await fetch(url, {
        method,
        headers: this.headers(s, token),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: this.timeoutSignal(signal, timeoutMs ?? s.requestTimeoutMs),
      })
    } catch (error) {
      if (signal?.aborted) throw error
      const timeout = error?.name === 'TimeoutError'
      throw new LlmError(
        `聚联AI 请求失败（${path}）：${error?.message ?? error}`,
        timeout ? 'TIMEOUT' : 'TRANSPORT',
        { cause: error },
      )
    }
  }

  async readText(res) {
    try { return await res.text() } catch { return '' }
  }

  async errorFromResponse(res, path, fallbackText) {
    const text = fallbackText ?? await this.readText(res)
    let message = ''
    try {
      const j = JSON.parse(text)
      message = j.errMsg || j.message || j.msg || j.error || ''
      if (typeof message !== 'string') message = JSON.stringify(message)
    } catch { message = text.slice(0, 500) }
    if (!message) message = `HTTP ${res.status}`
    const code = res.status === 401 ? 'AUTH' : res.status === 429 ? 'RATE_LIMIT' : mapFailureCode(message)
    const finalCode = res.status >= 500 && code === 'SERVER' ? 'SERVER' : code
    return new LlmError(
      `聚联AI 接口错误（${path}，HTTP ${res.status}）：${message}`,
      finalCode,
      { status: res.status },
    )
  }

  async #doLogin(s, signal) {
    const username = String(s.username ?? '').trim()
    const password = String(s.password ?? '')
    if (!username || !password) {
      throw new LlmError('聚联AI 未配置账号：请在插件配置中填写 username 与 password（或有效的 token）', 'MISSING_CREDENTIAL')
    }
    const res = await this.rawFetch(s, '/api/auth/login', {
      method: 'POST',
      body: { username, password },
      signal,
      timeoutMs: 30000,
    })
    const text = await this.readText(res)
    let json
    try { json = JSON.parse(text) } catch { json = undefined }
    if (!res.ok || !json || json.success === false || typeof json.data !== 'string' || !json.data) {
      const msg = json?.message || json?.msg || text.slice(0, 300) || `HTTP ${res.status}`
      const code = mapFailureCode(msg)
      throw new LlmError(`聚联AI 登录失败：${msg}`, code === 'SERVER' ? 'AUTH' : code, { status: res.status })
    }
    this.token = json.data
    this.logger?.info?.(`[llm-julianwl] logged in as ${username}`)
    return this.token
  }

  async login(s, signal) {
    if (this.loginPromise) return this.loginPromise
    this.loginPromise = this.#doLogin(s, signal).then((token) => {
      this.credentialKey = `${s.baseURL}\u0000${s.username ?? ''}\u0000${s.password ?? ''}\u0000${s.token ?? ''}`
      return token
    }).finally(() => { this.loginPromise = null })
    return this.loginPromise
  }

  async ensureToken(s, signal) {
    this.syncCredentialCache(s)
    if (this.token) return this.token
    const staticToken = String(s.token ?? '').trim()
    if (staticToken && staticToken !== this.rejectedStaticToken) {
      this.token = staticToken
      return this.token
    }
    return this.login(s, signal)
  }

  invalidateToken(usedToken) {
    const s = this.settings()
    const staticToken = String(s.token ?? '').trim()
    if (staticToken && usedToken === staticToken) this.rejectedStaticToken = staticToken
    if (!usedToken || this.token === usedToken || this.token === staticToken) this.token = ''
  }

  /** JSON/text request with one automatic re-login after HTTP 401. */
  async request(s, path, { method = 'GET', body, signal, timeoutMs, retryOn401 = true } = {}) {
    let token = await this.ensureToken(s, signal)
    let res = await this.rawFetch(s, path, { method, body, token, signal, timeoutMs })
    if (res.status === 401 && retryOn401) {
      res.body?.cancel?.()?.catch?.(() => {})
      this.invalidateToken(token)
      token = await this.ensureToken(s, signal)
      res = await this.rawFetch(s, path, { method, body, token, signal, timeoutMs })
    }
    return res
  }

  /** Call a JSON API and return its `data` payload. */
  async api(s, path, { method = 'GET', body, signal, timeoutMs } = {}) {
    const res = await this.request(s, path, { method, body, signal, timeoutMs })
    const text = await this.readText(res)
    let json
    try { json = JSON.parse(text) } catch { json = undefined }
    if (!res.ok || (json && json.success === false)
      || (json && typeof json.code === 'number' && json.code !== 200 && json.code !== 0)) {
      const err = await this.errorFromResponse(res, path, text)
      throw err
    }
    if (!json) throw new LlmError(`聚联AI 返回了无法解析的数据（${path}）`, 'INVALID_RESPONSE', { status: res.status })
    return json.data !== undefined ? json.data : json
  }

  async listCatalog(force = false, signal) {
    const s = this.settings()
    const now = Date.now()
    if (!force && this.catalog && now - this.catalogAt < 10 * 60 * 1000) return this.catalog
    if (this.catalogPromise) return this.catalogPromise
    this.catalogPromise = (async () => {
      const data = await this.api(s, '/api/models/list', { timeoutMs: 30000, signal })
      const map = data?.modelMaps ?? {}
      const list = []
      for (const [typeKey, arr] of Object.entries(map)) {
        if (typeKey !== '1' || !Array.isArray(arr)) continue
        for (const info of arr) {
          if (!info || typeof info.model !== 'string') continue
          if (UNUSABLE_SITE_MODELS.has(String(info.model))) continue
          list.push({ ...info, __modelType: Number(typeKey) || 1 })
        }
      }
      this.catalog = list
      this.catalogAt = Date.now()
      return list
    })()
    try {
      return await this.catalogPromise
    } catch (error) {
      this.logger?.warn?.(`[llm-julianwl] 获取模型列表失败，使用内置列表：${error?.message ?? error}`)
      if (this.catalog) return this.catalog
      const fallback = DEFAULT_MODELS.map(m => ({ ...m, __modelType: 1, __fallback: true }))
      this.catalog = fallback
      this.catalogAt = Date.now() - 9 * 60 * 1000
      return fallback
    } finally {
      this.catalogPromise = null
    }
  }

  async findModel(model, signal) {
    const list = await this.listCatalog(false, signal)
    return list.find(m => m.model === model) ?? null
  }

  /** Login using explicit credentials without changing the configured account. */
  async loginWithCredentials(username, password, signal) {
    const base = this.settings()
    const probe = { ...base, username, password, token: '' }
    const token = await this.#doLogin(probe, signal)
    this.credentialKey = `${base.baseURL}\u0000${username}\u0000${password}\u0000${base.token ?? ''}`
    this.rejectedStaticToken = ''
    this.catalog = null
    this.catalogAt = 0
    return token
  }

  async getInfo(signal) {
    const s = this.settings()
    return this.api(s, '/api/auth/getInfo', { timeoutMs: 20000, signal })
  }

  async getBalance(signal) {
    const s = this.settings()
    return this.api(s, '/api/balance/query', { timeoutMs: 20000, signal })
  }

  async getSignInLog(signal) {
    const s = this.settings()
    return this.api(s, '/api/signin/signinLog', { timeoutMs: 20000, signal })
  }

  async signIn(signal) {
    const s = this.settings()
    return this.api(s, '/api/signin/sign', { method: 'POST', body: {}, timeoutMs: 20000, signal })
  }

  async createGroup(signal) {
    const s = this.settings()
    const data = await this.api(s, '/api/group/create', {
      method: 'POST',
      body: { appId: 0 },
      signal,
      timeoutMs: 30000,
    })
    const id = (data && typeof data === 'object' && data.id !== undefined) ? data.id : data
    if (id === undefined || id === null) throw new LlmError('聚联AI 创建会话分组失败（未返回 groupId）', 'SERVER')
    return id
  }

  deleteGroup(groupId) {
    if (groupId === undefined || groupId === null) return
    try {
      const s = this.settings()
      const token = this.token || String(s.token ?? '').trim()
      if (!token) return
      fetch(s.baseURL + '/api/group/del', {
        method: 'POST',
        headers: this.headers(s, token),
        body: JSON.stringify({ groupId }),
        signal: AbortSignal.timeout(15000),
      }).catch(() => {})
    } catch { /* best-effort cleanup */ }
  }

  /**
   * Open the chat-process stream. HTTP 401 is retried once after re-login;
   * non-2xx responses become typed LlmErrors.
   */
  async openChatStream(s, payload, signal) {
    const res = await this.request(s, '/api/chatgpt/chat-process', {
      method: 'POST',
      body: payload,
      signal,
      timeoutMs: s.requestTimeoutMs,
    })
    if (!res.ok) {
      throw await this.errorFromResponse(res, '/api/chatgpt/chat-process')
    }
    return res
  }
}

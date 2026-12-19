/**
 * Tool-call parsing for the 聚联AI text protocol.
 *
 * The site exposes a plain prompt/completion stream without native function
 * calling for the models we use, so tool calls travel inside the assistant
 * text as:
 *
 *   <tool_call>{"name":"...","arguments":{...}}</tool_call>
 *
 * Models occasionally deviate (fenced JSON, OpenAI-style tool_calls arrays,
 * concatenated objects, `arguments` as a JSON string), so the parser accepts
 * those shapes too.
 */

const OPEN_TAG_HINTS = ['<tool_call', '<tool_calls', '<function_call']
const OPEN_TAG_RE = /<\s*(tool_call|tool_calls|function_call)\b[^>]*>/i
const CLOSE_TAG_RE = /<\s*\/\s*(tool_call|tool_calls|function_call)\s*>/i

export function stripFences(text) {
  let s = String(text ?? '').trim()
  const fence = /^```[a-zA-Z0-9_:-]*\s*\n?([\s\S]*?)\n?```$/
  const m = fence.exec(s)
  if (m) s = m[1].trim()
  return s
}

/**
 * Normalize a model-produced arguments value into the raw JSON string the
 * harness expects on a tool-call block.
 */
export function normalizeArguments(raw) {
  if (raw === undefined || raw === null) return '{}'
  if (typeof raw === 'object') {
    try { return JSON.stringify(raw) } catch { return '{}' }
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed === '') return '{}'
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return JSON.stringify(parsed)
      return JSON.stringify(parsed)
    } catch {
      return JSON.stringify({ input: raw })
    }
  }
  return JSON.stringify({ value: raw })
}

function looksLikeToolName(value) {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * Normalize one arbitrary tool-call-shaped JSON value into an array of
 * `{ name, arguments }` objects (`arguments` is a JSON string).
 */
export function normalizeToolCallValue(value, inheritedName) {
  if (value === null || value === undefined) return []
  if (Array.isArray(value)) {
    const out = []
    for (const item of value) out.push(...normalizeToolCallValue(item, inheritedName))
    return out
  }
  if (typeof value !== 'object') return []

  // Wrapper shapes emitted by some models.
  for (const key of ['tool_calls', 'toolCalls', 'toolCall', 'function_call', 'functionCall', 'calls']) {
    if (value[key] !== undefined) {
      const nested = normalizeToolCallValue(value[key], inheritedName)
      if (nested.length > 0) return nested
    }
  }
  if (value.type === 'tool_use' || value.type === 'tool-call' || value.type === 'tool_call') {
    const name = value.name ?? value.tool ?? inheritedName
    if (looksLikeToolName(name)) {
      return [{ name: String(name).trim(), arguments: normalizeArguments(value.input ?? value.arguments ?? value.parameters ?? value.args) }]
    }
  }

  const fn = value.function && typeof value.function === 'object' ? value.function : undefined
  const rawName = value.name ?? value.tool ?? value.tool_name ?? value.toolName ?? fn?.name ?? inheritedName
  if (!looksLikeToolName(rawName)) return []
  let rawArgs = value.arguments ?? value.parameters ?? value.input ?? value.args ?? value.input_json ?? fn?.arguments ?? fn?.parameters

  // Some models flatten arguments onto the same object as `name`.
  if (rawArgs === undefined) {
    const control = new Set(['name', 'tool', 'tool_name', 'toolName', 'function', 'type', 'id', 'index', 'thought', 'thinking'])
    const extra = {}
    let hasExtra = false
    for (const [k, v] of Object.entries(value)) {
      if (!control.has(k)) { extra[k] = v; hasExtra = true }
    }
    if (hasExtra) rawArgs = extra
  }

  return [{ name: String(rawName).trim(), arguments: normalizeArguments(rawArgs) }]
}

function tryParseJson(text) {
  try { return { ok: true, value: JSON.parse(text) } } catch { return { ok: false } }
}

/**
 * Check whether a `,` at `pos` starts a JSON object key (`"key":`). Used when
 * repairing unescaped quotes inside a long string value: a raw inner quote in
 * text like `font-family:"A",sans-serif` looks like a closing quote followed
 * by a comma, but the text after the comma is not an object key.
 */
function looksLikeNextKey(text, pos) {
  let i = pos
  while (i < text.length && /\s/.test(text[i])) i++
  if (text[i] !== '"') return false
  i++
  while (i < text.length) {
    const c = text[i]
    if (c === '\\') { i += 2; continue }
    if (c === '"') { i++; break }
    i++
  }
  while (i < text.length && /\s/.test(text[i])) i++
  return text[i] === ':'
}

/**
 * Repair common model JSON mistakes inside a tool call:
 *   - unescaped double quotes inside string values (e.g. HTML attributes);
 *   - invalid backslash escapes such as Windows paths `C:\Users\...`;
 *   - raw newline/tab characters inside strings.
 * Valid JSON never reaches this function.
 */
export function repairMalformedJson(text) {
  const source = String(text ?? '')
  let out = ''
  let i = 0
  let inString = false
  let isKey = false
  let lastSig = ''
  const stack = []
  while (i < source.length) {
    const ch = source[i]
    if (!inString) {
      out += ch
      if (ch === '"') {
        inString = true
        isKey = stack[stack.length - 1] === '{' && (lastSig === '{' || lastSig === ',')
      } else if (ch === '{' || ch === '[') {
        stack.push(ch)
        lastSig = ch
      } else if (ch === '}' || ch === ']') {
        stack.pop()
        lastSig = ch
      } else if (!/\s/.test(ch)) {
        lastSig = ch
      }
      i++
      continue
    }
    if (ch === '\\') {
      const next = source[i + 1]
      const validSimple = next !== undefined && '"\\/bfnrt'.includes(next)
      const validUnicode = next === 'u' && /^[0-9a-fA-F]{4}$/.test(source.slice(i + 2, i + 6))
      if (validSimple) {
        out += ch + next
        i += 2
      } else if (validUnicode) {
        out += ch + next + source.slice(i + 2, i + 6)
        i += 6
      } else if (next === undefined) {
        out += '\\\\'
        i += 1
      } else {
        out += '\\\\' + next
        i += 2
      }
      continue
    }
    if (ch === '\n') { out += '\\n'; i++; continue }
    if (ch === '\r') { out += '\\r'; i++; continue }
    if (ch === '\t') { out += '\\t'; i++; continue }
    if (ch === '"') {
      let j = i + 1
      while (j < source.length && /\s/.test(source[j])) j++
      const next = source[j]
      const top = stack[stack.length - 1]
      let closes = false
      if (isKey) closes = next === ':'
      else if (next === undefined || next === '}' || next === ']') closes = true
      else if (next === ',') closes = top === '{' ? looksLikeNextKey(source, j + 1) : true
      if (closes) {
        out += '"'
        inString = false
        lastSig = '"'
        i++
        continue
      }
      out += '\\"'
      i++
      continue
    }
    out += ch
    i++
  }
  return out
}

/** Extract balanced JSON values (`{...}` or `[...]`) from arbitrary text. */
function scanJsonValues(text) {
  const values = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch !== '{' && ch !== '[') { i++; continue }
    const start = i
    const stack = []
    let inString = false
    let escape = false
    let end = -1
    for (let j = i; j < text.length; j++) {
      const c = text[j]
      if (inString) {
        if (escape) { escape = false; continue }
        if (c === '\\') { escape = true; continue }
        if (c === '"') inString = false
        continue
      }
      if (c === '"') { inString = true; continue }
      if (c === '{' || c === '[') stack.push(c)
      else if (c === '}' || c === ']') {
        const open = stack.pop()
        if ((open === '{' && c !== '}') || (open === '[' && c !== ']')) { stack.length = 0; break }
        if (stack.length === 0) { end = j; break }
      }
    }
    if (end > start) {
      const parsed = tryParseJson(text.slice(start, end + 1))
      if (parsed.ok) {
        values.push(parsed.value)
        i = end + 1
        continue
      }
    }
    i = start + 1
  }
  return values
}

/**
 * Parse the inner text of one tool-call tag (or a fenced JSON fallback).
 */
export function parseToolTag(raw) {
  const text = stripFences(raw)
  if (!text) return []

  const whole = tryParseJson(text)
  if (whole.ok) {
    const calls = normalizeToolCallValue(whole.value)
    if (calls.length > 0) return calls
  }

  // Malformed JSON from models (unescaped quotes, Windows paths, raw newlines).
  const repaired = repairMalformedJson(text)
  if (repaired !== text) {
    const repairedWhole = tryParseJson(repaired)
    if (repairedWhole.ok) {
      const calls = normalizeToolCallValue(repairedWhole.value)
      if (calls.length > 0) return calls
    }
  }

  // Concatenated or pretty-printed JSON values, possibly with stray prose.
  const calls = []
  for (const value of scanJsonValues(text)) {
    calls.push(...normalizeToolCallValue(value))
  }
  if (calls.length > 0) return calls
  if (repaired !== text) {
    for (const value of scanJsonValues(repaired)) {
      calls.push(...normalizeToolCallValue(value))
    }
    if (calls.length > 0) return calls
  }

  // Line-delimited JSON objects.
  for (const line of text.split(/\n+/)) {
    const s = stripFences(line)
    if (!s) continue
    const parsed = tryParseJson(s)
    if (!parsed.ok) continue
    calls.push(...normalizeToolCallValue(parsed.value))
  }
  return calls
}

/**
 * Fallback recovery when the model ignored the tool tags and emitted plain or
 * fenced JSON tool call(s). Only shapes that clearly look like tool calls are
 * accepted; ordinary JSON answers are left alone.
 */
export function findFallbackToolCalls(text, availableNames) {
  const source = String(text ?? '').trim()
  if (!source) return []
  const allowed = (call) => {
    if (!call || !looksLikeToolName(call.name)) return false
    if (call.name.startsWith('__')) return true
    if (!availableNames || availableNames.size === 0) return true
    return availableNames.has(call.name)
  }

  const collect = (candidate) => parseToolTag(candidate).filter(allowed)

  // Whole response is one fenced block or one JSON value.
  if (source.startsWith('{') || source.startsWith('[') || source.startsWith('```')) {
    const whole = collect(source)
    if (whole.length > 0) return whole
  }

  // Fenced blocks only when there is no meaningful prose outside them.
  const fences = [...source.matchAll(/```[a-zA-Z0-9_:-]*\s*\n?([\s\S]*?)\n?```/g)]
  if (fences.length > 0) {
    const outside = source.replace(/```[a-zA-Z0-9_:-]*\s*\n?([\s\S]*?)\n?```/g, '').trim()
    if (outside.length === 0) {
      const calls = []
      for (const f of fences) calls.push(...collect(f[1]))
      if (calls.length > 0) return calls
    }
  }
  return []
}

/** Longest suffix of `text` that could still grow into an opening tag. */
function holdbackLength(text) {
  const max = Math.min(text.length, 24)
  for (let k = max; k > 0; k--) {
    const suffix = text.slice(text.length - k)
    if (!suffix.startsWith('<')) continue
    const compact = suffix.toLowerCase().replace(/\s+/g, '')
    if (OPEN_TAG_HINTS.some(tag => tag.startsWith(compact))) return k
  }
  return 0
}

/**
 * Incremental text parser that turns streamed content deltas into text events
 * and complete tool-call events.
 */
export class IncrementalToolParser {
  constructor() {
    this.buf = ''
    this.inTag = false
    this.openTagText = ''
  }

  /** Reset per-round state. */
  reset() {
    this.buf = ''
    this.inTag = false
    this.openTagText = ''
  }

  /** Feed one content delta; returns events `{type:'text'|'tool', ...}`. */
  push(delta) {
    if (!delta) return []
    const events = []
    this.buf += delta
    this.#drain(events, false)
    return events
  }

  /** Flush buffered text or an unclosed tag at end of stream. */
  finish() {
    const events = []
    this.#drain(events, true)
    return events
  }

  #drain(events, finishing) {
    for (;;) {
      if (!this.inTag) {
        const m = OPEN_TAG_RE.exec(this.buf)
        if (m) {
          const before = this.buf.slice(0, m.index)
          if (before) events.push({ type: 'text', text: before })
          this.openTagText = m[0]
          this.buf = this.buf.slice(m.index + m[0].length)
          this.inTag = true
          continue
        }
        if (finishing) {
          if (this.buf) events.push({ type: 'text', text: this.buf })
          this.buf = ''
          return
        }
        const hold = holdbackLength(this.buf)
        const safeLen = this.buf.length - hold
        if (safeLen > 0) {
          events.push({ type: 'text', text: this.buf.slice(0, safeLen) })
          this.buf = this.buf.slice(safeLen)
        }
        return
      }

      const m = CLOSE_TAG_RE.exec(this.buf)
      if (m) {
        const inner = this.buf.slice(0, m.index)
        this.buf = this.buf.slice(m.index + m[0].length)
        this.inTag = false
        const calls = parseToolTag(inner)
        if (calls.length > 0) {
          for (const call of calls) events.push({ type: 'tool', name: call.name, arguments: call.arguments })
        } else {
          events.push({ type: 'text', text: `${this.openTagText}${inner}${m[0]}` })
        }
        this.openTagText = ''
        continue
      }
      if (finishing) {
        const calls = parseToolTag(this.buf)
        if (calls.length > 0) {
          for (const call of calls) events.push({ type: 'tool', name: call.name, arguments: call.arguments })
        } else if (this.buf || this.openTagText) {
          events.push({ type: 'text', text: `${this.openTagText}${this.buf}` })
        }
        this.buf = ''
        this.openTagText = ''
        this.inTag = false
      }
      return
    }
  }
}

/** Extract tool calls from a native `tool_calls` stream field, when present. */
export function normalizeNativeToolCalls(value) {
  return normalizeToolCallValue(value)
}

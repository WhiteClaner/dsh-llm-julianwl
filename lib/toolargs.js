/**
 * Tool-argument normalization for the text tool-calling protocol.
 *
 * Some models (notably gpt-4o) emit DSH's optional `justification` escalation
 * field on ordinary write/edit/pwsh calls without `sandbox_permissions`. DSH
 * validates those two fields as a pair and rejects the whole call with
 * "invalid escalation: justification is only valid together with
 * sandbox_permissions". Stripping an incomplete escalation request keeps the
 * underlying action executable under the session's effective sandbox mode; if
 * the action is actually denied, DSH returns its denial and escalation hint so
 * the model can retry with both fields.
 */

const ESCALATION_TOOL_NAMES = new Set(['write', 'edit', 'pwsh', 'bash', 'apply_patch'])

/**
 * Normalize incomplete sandbox escalation fields on a tool call.
 * @param {string} name Tool name.
 * @param {unknown} args Raw arguments (object or JSON string).
 * @param {Set<string> | undefined} [extraToolNames] Additional escalation-capable tool names.
 * @returns {unknown} The original value when unchanged, otherwise a cleaned object.
 */
export function normalizeEscalationArgs(name, args, extraToolNames) {
  if (!ESCALATION_TOOL_NAMES.has(name) && !extraToolNames?.has?.(name)) return args
  let obj = args
  if (typeof obj === 'string') {
    try { obj = JSON.parse(obj) } catch { return args }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return args
  const hasPermsKey = Object.prototype.hasOwnProperty.call(obj, 'sandbox_permissions')
  const hasJustKey = Object.prototype.hasOwnProperty.call(obj, 'justification')
  if (!hasPermsKey && !hasJustKey) return args
  const permsValid = typeof obj.sandbox_permissions === 'string' && obj.sandbox_permissions.trim().length > 0
  const justValid = typeof obj.justification === 'string' && obj.justification.trim().length > 0
  if (permsValid && justValid) return args
  const next = { ...obj }
  if (hasPermsKey) delete next.sandbox_permissions
  if (hasJustKey) delete next.justification
  return next
}

const CONTROL_ESCAPES = {
  '\x00': '\\0',
  '\x07': '\\a',
  '\x08': '\\b',
  '\x0b': '\\v',
  '\x0c': '\\f',
}

/**
 * Re-escape control characters that JSON decoding turned into real characters
 * inside the Python string literals of a `python -c` argument. Only newlines
 * and tabs inside a literal are rewritten: a real newline between statements
 * is legitimate Python code and must stay a newline (turning it into `\n`
 * breaks the script with "unexpected character after line continuation").
 */
function escapeNewlinesInPythonLiterals(command) {
  const m = /\bpython(?:3)?(?:\.exe)?\b[^;|&'"\r\n]*\s-c\s*(['"])/i.exec(command)
  if (!m) return command
  const quote = m[1]
  const other = quote === "'" ? '"' : "'"
  const start = m.index + m[0].length
  let out = command.slice(0, start)
  let inLiteral = false
  let i = start
  for (; i < command.length; i++) {
    const ch = command[i]
    if (ch === '\\') {
      out += ch + (command[i + 1] ?? '')
      i++
      continue
    }
    // The shell quote that opened the -c argument closes it.
    if (ch === quote) break
    if (ch === other) {
      if (command[i + 1] === other && command[i + 2] === other) {
        inLiteral = !inLiteral
        out += other.repeat(3)
        i += 2
        continue
      }
      inLiteral = !inLiteral
      out += ch
      continue
    }
    if (inLiteral && (ch === '\n' || ch === '\r' || ch === '\t')) {
      out += ch === '\t' ? '\\t' : ch === '\r' ? '\\r' : '\\n'
      continue
    }
    out += ch
  }
  return out + command.slice(i)
}

/**
 * Repair common JSON-decoding damage in shell commands produced by models:
 * - a single backslash in a Windows path such as `\files` is decoded by
 *   JSON.parse as a form-feed/vertical-tab/etc. control character and turns
 *   the path into `\x0ciles`; restore the intended `\f`/`\v`/`\b`/`\a` text.
 * - `\n`/`\t` written with only one JSON escape level inside `python -c`
 *   single-quoted code become real newlines/tabs and break the Python string;
 *   re-escape them inside single-quoted strings for python -c commands.
 */
export function normalizeShellCommand(command) {
 let text = String(command ?? '')
 text = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ch => CONTROL_ESCAPES[ch] ?? `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`)
  // `C:\temp` written with one backslash decodes to `C:` + TAB + `emp`.
  // A control character directly after a drive colon is never legitimate
  // whitespace, so the escape is restored there. Anywhere else a real tab or
  // newline is indistinguishable from intentional whitespace and is kept.
  text = text.replace(/([A-Za-z]:)([\t\n\r])/g, (_, drive, ch) => drive + (ch === '\t' ? '\\t' : ch === '\n' ? '\\n' : '\\r'))
  text = escapeNewlinesInPythonLiterals(text)
 return text
}

/**
 * Normalize shell tool arguments after JSON parsing.
 * @param {string} name Tool name.
 * @param {unknown} args Raw arguments (object or JSON string).
 * @returns {unknown} Original value when unchanged, otherwise updated arguments.
 */
export function normalizeShellArgs(name, args) {
  if (name !== 'pwsh' && name !== 'bash') return args
  let obj = args
  if (typeof obj === 'string') {
    try { obj = JSON.parse(obj) } catch { return args }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return args
  if (typeof obj.command !== 'string') return args
  const command = normalizeShellCommand(obj.command)
  return command === obj.command ? args : { ...obj, command }
}

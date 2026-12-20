import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeArguments, parseToolTag } from '../lib/parser.js'
import { containsArtifactPayload } from '../lib/guard.js'
import { buildAnchorPrompt } from '../lib/prompt.js'

test('parseToolTag keeps arguments from a type=tool_call wrapper with function payload', () => {
  const calls = parseToolTag('{"type":"tool_call","name":"pwsh","function":{"arguments":{"command":"echo hi"}}}')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'pwsh')
  assert.deepEqual(JSON.parse(calls[0].arguments), { command: 'echo hi' })
})

test('parseToolTag keeps flattened arguments on a tool_use object', () => {
  const calls = parseToolTag('{"type":"tool_use","name":"pwsh","command":"echo hi"}')
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].arguments), { command: 'echo hi' })
})

test('parseToolTag repairs a trailing comma inside the tool call', () => {
  const calls = parseToolTag('{"name":"pwsh","arguments":{"command":"echo hi"},}')
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].arguments), { command: 'echo hi' })
})

test('normalizeArguments wraps parsed JSON scalars and arrays as an object', () => {
  assert.deepEqual(JSON.parse(normalizeArguments('null')), { value: null })
  assert.deepEqual(JSON.parse(normalizeArguments('5')), { value: 5 })
  assert.deepEqual(JSON.parse(normalizeArguments('[1,2]')), { value: [1, 2] })
})

test('containsArtifactPayload ignores a short closed snippet followed by prose', () => {
  const text = 'Here is an example:\n```js\nconst x=1\n```\n' + 'a long explanation '.repeat(20)
  assert.equal(containsArtifactPayload(text), false)
  const artifact = '```html\n' + '<div>row</div>\n'.repeat(20) + '```'
  assert.equal(containsArtifactPayload(artifact), true)
})

test('buildAnchorPrompt keeps genuine history ahead of optional context notices', () => {
  const messages = [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'HISTORY_MARKER ' + 'A'.repeat(2500) }] },
    { role: 'assistant', content: [{ type: 'text', text: 'ASSISTANT_MARKER ' + 'B'.repeat(2500) }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'CURRENT_REQUEST_MARKER' }] },
    { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'RUNTIME_NOISE_MARKER ' + 'C'.repeat(1800) }] },
    { role: 'user', source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: 'SKILL_NOISE_MARKER ' + 'D'.repeat(1200) }] },
  ]
  const config = {
    maxRequestBytes: 12500, toolPromptBudget: 3000,
    maxSystemPromptChars: 500, maxToolResultChars: 2000,
  }
  const result = buildAnchorPrompt({
    messages, tools: [], systemText: 'sys', config,
    measureBody: prompt => Buffer.byteLength(JSON.stringify({ prompt }), 'utf8'),
  })
  assert.match(result.prompt, /HISTORY_MARKER/)
  assert.match(result.prompt, /ASSISTANT_MARKER/)
  assert.match(result.prompt, /CURRENT_REQUEST_MARKER/)
  assert.ok(result.bytes <= config.maxRequestBytes)
  assert.doesNotMatch(result.prompt, /RUNTIME_NOISE_MARKER/)
})
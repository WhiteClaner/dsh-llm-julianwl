import test from 'node:test'
import assert from 'node:assert/strict'
import {
  IncrementalToolParser,
  findFallbackToolCalls,
  normalizeArguments,
  normalizeNativeToolCalls,
  parseToolTag,
  repairMalformedJson,
  stripFences,
} from '../lib/parser.js'

test('stripFences unwraps fenced JSON', () => {
  assert.equal(stripFences('```json\n{"a":1}\n```'), '{"a":1}')
  assert.equal(stripFences('{"a":1}'), '{"a":1}')
})

test('parseToolTag parses a valid tool call', () => {
  const calls = parseToolTag('{"name":"write","arguments":{"file_path":"a.txt","content":"hi"}}')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'write')
  assert.deepEqual(JSON.parse(calls[0].arguments), { file_path: 'a.txt', content: 'hi' })
})

test('parseToolTag accepts OpenAI-style tool_calls wrappers', () => {
  const calls = parseToolTag(JSON.stringify({
    tool_calls: [{ function: { name: 'pwsh', arguments: '{"command":"echo hi"}' } }],
  }))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'pwsh')
  assert.deepEqual(JSON.parse(calls[0].arguments), { command: 'echo hi' })
})

test('repairMalformedJson repairs raw newlines, Windows paths, and unescaped quotes', () => {
  const raw = '{"name":"write","arguments":{"file_path":"C:\\Users\\demo\\a.html","content":"<div class="x">\nhi</div>"}}'
  const repaired = repairMalformedJson(raw)
  const parsed = JSON.parse(repaired)
  assert.equal(parsed.name, 'write')
  assert.equal(parsed.arguments.file_path, 'C:\\Users\\demo\\a.html')
  assert.equal(parsed.arguments.content, '<div class="x">\nhi</div>')
})

test('parseToolTag recovers a malformed write call', () => {
  const raw = '{"name":"write","arguments":{"file_path":"C:\\Users\\demo\\a.html","content":"<div class="x">\nhi</div>"}}'
  const calls = parseToolTag(raw)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'write')
  const args = JSON.parse(calls[0].arguments)
  assert.equal(args.file_path, 'C:\\Users\\demo\\a.html')
  assert.match(args.content, /class="x"/)
})

test('normalizeArguments handles objects, JSON strings, and empty values', () => {
  assert.equal(normalizeArguments(undefined), '{}')
  assert.deepEqual(JSON.parse(normalizeArguments({ a: 1 })), { a: 1 })
  assert.deepEqual(JSON.parse(normalizeArguments('{"a":1}')), { a: 1 })
})

test('IncrementalToolParser parses calls split across chunks and keeps text', () => {
  const parser = new IncrementalToolParser()
  const first = parser.push('Intro <tool_call>{"name":"pwsh","arg')
  assert.equal(first.filter(e => e.type === 'text').map(e => e.text).join(''), 'Intro ')
  const second = parser.push('uments":{"command":"echo hi"}}</tool_call> Outro')
  const tools = [...first, ...second].filter(e => e.type === 'tool')
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, 'pwsh')
  assert.deepEqual(JSON.parse(tools[0].arguments), { command: 'echo hi' })
})

test('IncrementalToolParser flushes an unclosed tool tag at end of stream', () => {
  const parser = new IncrementalToolParser()
  const pushed = parser.push('<tool_call>{"name":"pwsh","arguments":{"command":"echo hi"}}')
  const finished = parser.finish()
  const tools = [...pushed, ...finished].filter(e => e.type === 'tool')
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, 'pwsh')
})

test('findFallbackToolCalls accepts fenced JSON only for available tools', () => {
  const calls = findFallbackToolCalls('```json\n{"name":"write","arguments":{"file_path":"a.txt"}}\n```', new Set(['write']))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'write')
  assert.equal(findFallbackToolCalls('{"name":"write","arguments":{}}', new Set(['pwsh'])).length, 0)
})

test('normalizeNativeToolCalls handles native tool_calls arrays', () => {
  const calls = normalizeNativeToolCalls([{ id: '1', type: 'function', function: { name: 'write', arguments: '{"x":1}' } }])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'write')
  assert.equal(calls[0].arguments, '{"x":1}')
})

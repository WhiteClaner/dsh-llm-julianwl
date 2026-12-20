import test from 'node:test'
import assert from 'node:assert/strict'
import {
  IncrementalToolParser,
  StreamingContentParser,
  ThinkTagStream,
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

test('ThinkTagStream splits inline reasoning across chunks', () => {
  const stream = new ThinkTagStream()
  const events = [
    ...stream.push('Hello <thi'),
    ...stream.push('nk>Thinking about it</th'),
    ...stream.push('ink>\n\nFinal answer'),
    ...stream.finish(),
  ]
  assert.deepEqual(events.filter(e => e.type === 'text').map(e => e.text).join(''), 'Hello \n\nFinal answer')
  assert.equal(events.filter(e => e.type === 'reasoning').map(e => e.text).join(''), 'Thinking about it')
})

test('ThinkTagStream keeps a final <think> block out of the answer', () => {
  const stream = new ThinkTagStream()
  const events = [...stream.push('<think>internal plan</think>'), ...stream.finish()]
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), '')
  assert.equal(events.filter(e => e.type === 'reasoning').map(e => e.text).join(''), 'internal plan')
})

test('ThinkTagStream flushes an unclosed think block as reasoning', () => {
  const stream = new ThinkTagStream()
  const events = [...stream.push('<think>unfinished thought'), ...stream.finish()]
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), '')
  assert.equal(events.filter(e => e.type === 'reasoning').map(e => e.text).join(''), 'unfinished thought')
})

test('IncrementalToolParser ignores a literal closing tag inside write content', () => {
  const content = 'Example:\n<tool_call>{"name":"echo","arguments":{}}</tool_call>\nDone.'
  const raw = `<tool_call>${JSON.stringify({ name: 'write', arguments: { file_path: 'README.md', content } })}</tool_call>`
  const parser = new IncrementalToolParser()
  const events = [...parser.push(raw.slice(0, 70)), ...parser.push(raw.slice(70)), ...parser.finish()]
  const tools = events.filter(e => e.type === 'tool')
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, 'write')
  assert.equal(JSON.parse(tools[0].arguments).content, content)
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), '')
})

test('StreamingContentParser keeps think tags literal inside tool-call payloads', () => {
  const content = 'Parser handles <think>reasoning</think> and </tool_call> safely.'
  const raw = `<tool_call>${JSON.stringify({ name: 'write', arguments: { file_path: 'parser.js', content } })}</tool_call>`
  const parser = new StreamingContentParser()
  const events = []
  for (let i = 0; i < raw.length; i += 17) events.push(...parser.push(raw.slice(i, i + 17)))
  events.push(...parser.finish())
  const tools = events.filter(e => e.type === 'tool')
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, 'write')
  assert.equal(JSON.parse(tools[0].arguments).content, content)
  assert.equal(events.filter(e => e.type === 'text' || e.type === 'reasoning').length, 0)
})

test('StreamingContentParser splits reasoning outside tool calls without running tags inside it', () => {
  const raw = 'Hello <think>I should not run <tool_call>{"name":"pwsh","arguments":{"command":"echo bad"}}</tool_call> yet.</think>Final <tool_call>{"name":"pwsh","arguments":{"command":"echo ok"}}</tool_call> end'
  const parser = new StreamingContentParser()
  const events = []
  for (let i = 0; i < raw.length; i += 9) events.push(...parser.push(raw.slice(i, i + 9)))
  events.push(...parser.finish())
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), 'Hello Final  end')
  assert.match(events.filter(e => e.type === 'reasoning').map(e => e.text).join(''), /I should not run/)
  const tools = events.filter(e => e.type === 'tool')
  assert.equal(tools.length, 1)
  assert.deepEqual(JSON.parse(tools[0].arguments), { command: 'echo ok' })
})

test('StreamingContentParser detects attribute-style tool tags split across chunks', () => {
  const OPEN = '<' + 'tool_call'
  const CLOSE = '</' + 'tool_call>'
  const raw = `${OPEN} type="function">${JSON.stringify({ name: 'pwsh', arguments: { command: 'ls' } })}${CLOSE}`
  for (const size of [1, 2, 3, 7, 20]) {
    const parser = new StreamingContentParser()
    const events = []
    for (let i = 0; i < raw.length; i += size) events.push(...parser.push(raw.slice(i, i + size)))
    events.push(...parser.finish())
    const tools = events.filter(e => e.type === 'tool')
    assert.equal(tools.length, 1, `chunk size ${size}`)
    assert.equal(tools[0].name, 'pwsh')
    assert.deepEqual(JSON.parse(tools[0].arguments), { command: 'ls' })
    assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), '')
  }
})

test('StreamingContentParser keeps text that only looks like a longer tag name', () => {
  const raw = '<' + 'tool_called>{"name":"pwsh"}</' + 'tool_called> done'
  const parser = new StreamingContentParser()
  const events = []
  for (let i = 0; i < raw.length; i += 3) events.push(...parser.push(raw.slice(i, i + 3)))
  events.push(...parser.finish())
  assert.equal(events.filter(e => e.type === 'tool').length, 0)
  assert.equal(events.filter(e => e.type === 'text').map(e => e.text).join(''), raw)
})

test('findFallbackToolCalls returns nothing when the request has no tools', () => {
  assert.deepEqual(findFallbackToolCalls('{"name":"John","age":30}', new Set()), [])
  assert.deepEqual(findFallbackToolCalls('```json\n{"name":"John"}\n```', new Set()), [])
})

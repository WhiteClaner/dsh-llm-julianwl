import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildAnchorPrompt,
  buildToolSection,
  buildWebSearchSection,
  compactSchema,
  extractText,
  truncateMiddle,
} from '../lib/prompt.js'

const baseConfig = {
  maxRequestBytes: 94000,
  toolPromptBudget: 8000,
  maxSystemPromptChars: 4000,
  maxToolResultChars: 2000,
  maxSearchResults: 5,
  maxSearchResultChars: 300,
  maxSearchSummaryChars: 300,
}

test('extractText joins text blocks', () => {
  assert.equal(extractText('hello'), 'hello')
  assert.equal(extractText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'a\nb')
  const withImage = extractText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }])
  assert.ok(withImage.startsWith('a\n'))
  assert.ok(withImage.endsWith('\nb'))
})

test('truncateMiddle preserves both ends and reports omission', () => {
  const long = 'A'.repeat(100) + 'B'.repeat(100)
  const out = truncateMiddle(long, 120)
  assert.ok(out.length > 0 && out.length < long.length)
  assert.ok(out.startsWith('A'))
  assert.ok(out.endsWith('B'))
})

test('compactSchema removes verbose metadata and keeps structure', () => {
  const schema = {
    title: 'Tool',
    description: 'A long description',
    type: 'object',
    additionalProperties: false,
    properties: {
      path: { type: 'string', description: 'Path to read', default: 'x' },
    },
    required: ['path'],
  }
  const compact = compactSchema(schema, 40)
  assert.equal(compact.title, undefined)
  assert.equal(compact.additionalProperties, undefined)
  assert.equal(compact.properties.path.type, 'string')
  assert.equal(compact.properties.path.default, undefined)
  assert.deepEqual(compact.required, ['path'])
})

test('buildToolSection lists large MCP tools in a catalog', () => {
  const tools = [
    { name: 'write', description: 'Write a file', parameters: { type: 'object', properties: { file_path: { type: 'string' } } } },
    { name: 'mcp__demo__long_tool', description: 'A long MCP tool description', parameters: { type: 'object', properties: {} } },
  ]
  const section = buildToolSection(tools, 1000)
  assert.equal(section.fullCount, 1)
  assert.equal(section.catalogCount, 1)
  assert.match(section.text, /write/)
  assert.match(section.text, /mcp__demo__long_tool/)
})

test('buildWebSearchSection strips fenced code and keeps sources', () => {
  const summary = 'Summary line\n```js\nconst secret = 1\n```\n`more info`'
  const section = buildWebSearchSection(
    [{ title: 'Example source', link: 'https://example.com/a' }],
    { ...baseConfig, maxSearchSummaryChars: 300 },
    summary,
  )
  assert.match(section, /Example source/)
  assert.match(section, /https:\/\/example\.com\/a/)
  assert.doesNotMatch(section, /const secret/)
})

test('buildWebSearchSection returns empty string without results or summary', () => {
  assert.equal(buildWebSearchSection([], baseConfig, ''), '')
})

test('buildAnchorPrompt includes environment note and search section within budget', () => {
  const messages = [
    { role: 'system', content: [{ type: 'text', text: 'system rule' }] },
    { role: 'user', content: [{ type: 'text', text: 'hello' }] },
  ]
  const tools = [{ name: 'write', description: 'Write a file', parameters: { type: 'object', properties: {} } }]
  const measureBody = (prompt) => Buffer.byteLength(JSON.stringify({ prompt }), 'utf8')
  const result = buildAnchorPrompt({
    messages,
    tools,
    systemText: 'system rule',
    config: baseConfig,
    measureBody,
    environmentNote: '[Local environment]\nDesktop: C:\\Users\\demo\\Desktop',
    searchSection: '[search]\nResult A',
  })
  assert.match(result.prompt, /\[Local environment\]/)
  assert.match(result.prompt, /Result A/)
  assert.match(result.prompt, /Tool calling protocol/)
  assert.ok(result.bytes <= baseConfig.maxRequestBytes)
})

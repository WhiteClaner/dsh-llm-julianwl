import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeEscalationArgs, normalizeShellArgs, normalizeShellCommand } from '../lib/toolargs.js'

test('strips justification when sandbox_permissions is absent', () => {
  const args = { file_path: 'F:\\test2\\index.html', content: 'x', justification: 'because' }
  const out = normalizeEscalationArgs('write', args)
  assert.deepEqual(out, { file_path: 'F:\\test2\\index.html', content: 'x' })
})

test('strips justification from JSON-string arguments', () => {
  const raw = JSON.stringify({ command: 'echo hi', description: 'test', justification: 'reason' })
  const out = normalizeEscalationArgs('pwsh', raw)
  assert.deepEqual(out, { command: 'echo hi', description: 'test' })
})

test('strips the partial escalation pair when justification is blank', () => {
  const args = { command: 'echo hi', sandbox_permissions: 'workspace-write', justification: '   ' }
  assert.deepEqual(normalizeEscalationArgs('pwsh', args), { command: 'echo hi' })
})

test('keeps a complete valid escalation request', () => {
  const args = { file_path: 'F:\\test2\\a.txt', content: 'x', sandbox_permissions: 'danger-full-access', justification: 'write outside workspace' }
  assert.equal(normalizeEscalationArgs('write', args), args)
})

test('leaves unrelated tools and arguments untouched', () => {
  const args = { justification: 'not an escalation field here' }
  assert.equal(normalizeEscalationArgs('read', args), args)
})

test('normalizeShellCommand restores control chars decoded from Windows paths', () => {
  const command = "python -c \"r = open(r'C:\\Users\\demo\\attachments\\v1\x0ciles\\a.pdf')\""
  const out = normalizeShellCommand(command)
  assert.match(out, /\\files\\a\.pdf/)
  assert.ok(!/\x0c/.test(out))
})

test('normalizeShellCommand re-escapes newlines inside python -c single-quoted strings', () => {
  const command = "python -c \"print('\n--- PAGE 1 ---\n', 1)\""
  const out = normalizeShellCommand(command)
  assert.match(out, /print\('\\n--- PAGE 1 ---\\n'/)
  const withFlags = normalizeShellCommand("python -X utf8 -c 'print(\"\n===== PAGE 1 =====\n\")'")
  assert.match(withFlags, /print\("\\n===== PAGE 1 =====\\n"\)/)
})

test('normalizeShellArgs only touches pwsh/bash command strings', () => {
  const args = { command: "python -c \"print('\nhi')\"", description: 'x' }
  const out = normalizeShellArgs('pwsh', args)
  assert.match(out.command, /\\nhi/)
  assert.equal(normalizeShellArgs('write', args), args)
})

test('normalizeShellCommand keeps real newlines between python statements', () => {
  const statements = "python -c 'import os\nprint(os.getcwd())'"
  assert.equal(normalizeShellCommand(statements), statements)
  const literal = "python -c 'print(\"line1\nline2\")'"
  assert.equal(normalizeShellCommand(literal), "python -c 'print(\"line1\\nline2\")'")
})

test('normalizeShellCommand restores a drive path decoded into control characters', () => {
  // A single backslash in `C:\temp` becomes a real tab after JSON decoding.
  assert.equal(normalizeShellCommand('Get-ChildItem C:\temp'), 'Get-ChildItem C:\\temp')
  assert.equal(normalizeShellCommand('Get-ChildItem C:\new'), 'Get-ChildItem C:\\new')
  // A tab used as ordinary whitespace stays a tab.
  assert.equal(normalizeShellCommand('echo a\tb'), 'echo a\tb')
})

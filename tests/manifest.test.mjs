import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(join(root, path), 'utf8')
const readJson = (path) => JSON.parse(read(path))

test('package manifest has GitHub-ready metadata', () => {
  const pkg = readJson('package.json')
  assert.equal(pkg.name, 'dsh-llm-julianwl')
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/)
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.type, 'module')
  assert.ok(pkg.dsh?.bundle?.patch)
  assert.ok(pkg.dsh?.client)
  assert.ok(pkg.exports?.['.'])
  assert.ok(pkg.exports?.['./client'])
  assert.ok(pkg.exports?.['./locale/*.json'])
  assert.ok(pkg.exports?.['./icon'])
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('lib'))
  for (const entry of pkg.files) {
    if (entry.includes('*')) continue
    assert.ok(existsSync(join(root, entry)), `files entry missing: ${entry}`)
  }
})

test('bundle patch and client module id match the package name', () => {
  const pkg = readJson('package.json')
  const patch = read('cordis.patch.yml')
  assert.match(patch, /id:\s*llm-julianwl/)
  assert.ok(patch.includes(pkg.name))
  const client = read('client.js')
  const id = /id:\s*['"]([^'"]+)['"]/.exec(client)
  assert.equal(id?.[1], pkg.name)
})

test('locale metadata exists in English and Chinese', () => {
  for (const locale of ['en', 'zh']) {
    const data = readJson(`locale/${locale}.json`)
    assert.equal(typeof data.meta?.title, 'string')
    assert.ok(data.meta.title.trim().length > 0)
    assert.equal(typeof data.meta?.description, 'string')
    assert.ok(data.meta.description.trim().length > 0)
  }
})

test('documentation and community files exist', () => {
  for (const file of [
    'README.md',
    'README.en.md',
    'LICENSE',
    'CHANGELOG.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'CODE_OF_CONDUCT.md',
    '.gitignore',
    '.gitattributes',
    '.editorconfig',
    'docs/ARCHITECTURE.md',
    '.github/workflows/ci.yml',
    '.github/ISSUE_TEMPLATE/bug_report.md',
    '.github/ISSUE_TEMPLATE/feature_request.md',
    '.github/PULL_REQUEST_TEMPLATE.md',
  ]) {
    assert.ok(existsSync(join(root, file)), `missing ${file}`)
  }
})

test('repository files do not reference the old local package name', () => {
  const files = ['package.json', 'cordis.patch.yml', 'client.js', 'lib/index.js', 'README.md', 'README.en.md']
  for (const file of files) {
    assert.ok(!read(file).includes('@local/dsh-llm-julianwl'), `${file} still uses @local package name`)
  }
})

test('icon is an SVG resource', () => {
  const icon = read('icon.svg')
  assert.match(icon, /<svg[\s>]/)
  assert.match(icon, /<\/svg>/)
})

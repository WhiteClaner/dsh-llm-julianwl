#!/usr/bin/env node
/**
 * Lightweight repository verification used by `npm run check`.
 * It intentionally requires no npm dependencies or DSH installation.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []

function fail(message) {
  failures.push(message)
}

function mustExist(path) {
  if (!existsSync(join(root, path))) fail(`missing required file: ${path}`)
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(join(root, path), 'utf8'))
  } catch (error) {
    fail(`invalid JSON in ${path}: ${error.message}`)
    return null
  }
}

function listFiles(dir, suffix) {
  const out = []
  const full = join(root, dir)
  if (!existsSync(full)) return out
  for (const name of readdirSync(full)) {
    const path = join(full, name)
    const stat = statSync(path)
    if (stat.isDirectory()) out.push(...listFiles(join(dir, name), suffix))
    else if (!suffix || name.endsWith(suffix)) out.push(join(dir, name).replaceAll('\\', '/'))
  }
  return out
}

const requiredFiles = [
  'package.json',
  'cordis.patch.yml',
  'client.js',
  'icon.svg',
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
  'lib/index.js',
  'lib/http.js',
  'lib/prompt.js',
  'lib/parser.js',
  'lib/toolargs.js',
  'locale/en.json',
  'locale/zh.json',
]
for (const path of requiredFiles) mustExist(path)

const pkg = readJson('package.json')
if (pkg) {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(pkg.name) || pkg.name.startsWith('@local/')) {
    fail(`package.json name should be a publishable name, got: ${pkg.name}`)
  }
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(pkg.version)) fail(`invalid version: ${pkg.version}`)
  if (pkg.license !== 'MIT') fail('package.json license should be MIT')
  if (!pkg.dsh?.bundle?.patch) fail('package.json missing dsh.bundle.patch')
  if (!pkg.dsh?.client) fail('package.json missing dsh.client')
  if (!pkg.exports?.['.'] || !pkg.exports?.['./client']) fail('package.json missing exports . or ./client')
  for (const [subpath, target] of Object.entries(pkg.exports || {})) {
    if (String(target).includes('*')) continue
    const rel = String(target).replace(/^\.\//, '')
    if (!existsSync(join(root, rel))) fail(`export ${subpath} points to missing file ${target}`)
  }
  if (!existsSync(join(root, pkg.main || ''))) fail(`main entry missing: ${pkg.main}`)
  if (pkg.dsh?.bundle?.patch) {
    const patchPath = String(pkg.dsh.bundle.patch).replace(/^\.\//, '')
    if (!existsSync(join(root, patchPath))) fail(`dsh.bundle.patch missing: ${pkg.dsh.bundle.patch}`)
    else {
      const patch = readFileSync(join(root, patchPath), 'utf8')
      if (!patch.includes(pkg.name)) fail(`patch ${patchPath} does not reference package name ${pkg.name}`)
    }
  }
  if (!existsSync(join(root, 'client.js'))) fail('client.js missing')
  else {
    const client = readFileSync(join(root, 'client.js'), 'utf8')
    const idMatch = /id:\s*['"]([^'"]+)['"]/.exec(client)
    if (!idMatch) fail('client.js is missing a module loader id')
    else if (idMatch[1] !== pkg.name) fail(`client.js id (${idMatch[1]}) does not match package name (${pkg.name})`)
  }
  for (const entry of pkg.files || []) {
    if (String(entry).includes('*')) continue
    if (!existsSync(join(root, entry))) fail(`package.json files entry missing: ${entry}`)
  }
}

for (const locale of ['en', 'zh']) {
  const data = readJson(`locale/${locale}.json`)
  if (data) {
    if (typeof data.meta?.title !== 'string' || !data.meta.title.trim()) fail(`locale/${locale}.json missing meta.title`)
    if (typeof data.meta?.description !== 'string' || !data.meta.description.trim()) fail(`locale/${locale}.json missing meta.description`)
  }
}

const jsFiles = [
  'client.js',
  ...listFiles('lib', '.js'),
  ...listFiles('tests', '.mjs'),
  'scripts/verify.mjs',
]
for (const file of jsFiles) {
  const result = spawnSync(process.execPath, ['--check', join(root, file)], { encoding: 'utf8' })
  if (result.error) fail(`syntax check could not run for ${file}: ${result.error.message}`)
  else if (result.status !== 0) fail(`syntax error in ${file}:\n${result.stderr || result.stdout}`)
}

// The repository must not contain obvious local-only markers.
for (const file of ['package.json', 'cordis.patch.yml', 'client.js', ...listFiles('lib', '.js')]) {
  if (!existsSync(join(root, file))) continue
  const content = readFileSync(join(root, file), 'utf8')
  if (content.includes('@local/dsh-llm-julianwl')) fail(`${file} still references the old @local package name`)
}

if (failures.length > 0) {
  console.error(`Verification failed (${failures.length}):`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}

console.log(`Verification passed: ${pkg?.name}@${pkg?.version} (${jsFiles.length} JS files checked)`)

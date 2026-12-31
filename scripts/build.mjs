import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const testBuild = process.argv.includes('--test')
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8')
const write = (relative, content) => {
  const target = path.join(root, relative)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
}

const TEST_TTL = `
      const override = (typeof window !== 'undefined' && window.__voiceEnhanceTest)
        ? window.__voiceEnhanceTest.ttlMs
        : undefined
      if (override !== undefined && override !== null) return core.clampTtlMs(override)`

function stripMarkers(source) {
  return source
    .replace('/*__TEST_BUILD__*/ false', `/*__TEST_BUILD__*/ ${testBuild ? 'true' : 'false'}`)
    .replace('/*__CORE__*/', () => read('src/core.cjs'))
    .replace('/*__TEST_TTL__*/', testBuild ? TEST_TTL : '')
}

function validate(code) {
  const requires = Array.from(code.matchAll(/\brequire\s*\(\s*(['"])(.*?)\1\s*\)/g), (match) => match[2])
  const bad = requires.filter((id) => id !== 'react')
  if (bad.length > 0) throw new Error(`client bundle has unsupported runtime require: ${bad.join(', ')}`)
  if (/^\s*import\s/m.test(code)) throw new Error('client bundle contains an import statement')
  if (!code.includes('window.__ModuleLoader__.load')) throw new Error('client bundle is not wrapped for __ModuleLoader__')
  if (!code.includes("id: 'dsh-voice-enhance'")) throw new Error('client bundle id is missing')
  for (const token of [
    'VOICE_CLOUD_PAID_OK',
    'contextTerms',
    'autoUpdate',
    'MAX_CONTEXT_CHARS',
    'plugins.detail.section',
    'plugins.row.config',
    'dsh-voice-asr-qwen',
    'openai-compatible-asr',
  ]) {
    if (code.includes(token)) throw new Error(`client bundle must not contain removed feature token: ${token}`)
  }
  if (!testBuild && code.includes('__voiceEnhanceTest')) throw new Error('production bundle contains the test probe')
  if (testBuild && !code.includes('__voiceEnhanceTest')) throw new Error('test bundle is missing the test probe')
  return requires
}

let code = stripMarkers(read('src/client.template.js'))
if (!testBuild) {
  code = code.replace(/\/\*__TEST_START__\*\/[\s\S]*?\/\*__TEST_END__\*\//g, '')
}
code = stripMarkers(code)
const requires = validate(code)

const hostFiles = ['src/index.js', 'src/provider.js']
for (const sourceFile of hostFiles) {
  const target = path.join('lib', path.basename(sourceFile))
  write(target, read(sourceFile))
}
write('lib/client.js', code)
for (const stale of ['core.js', 'terms.js', 'auto-update.js']) {
  fs.rmSync(path.join(root, 'lib', stale), { force: true })
}

if (testBuild) {
  write('test-build/client.js', code)
  console.log('TEST build written to lib/client.js and test-build/client.js')
  console.log('Run `npm run build` to restore the production bundle before delivery/rollout.')
} else {
  fs.rmSync(path.join(root, 'test-build'), { recursive: true, force: true })
  console.log('production build written to lib/client.js and lib/index.js')
}

for (const file of ['lib/client.js', 'lib/index.js', 'lib/provider.js']) {
  const check = spawnSync(process.execPath, ['--check', path.join(root, file)], { encoding: 'utf8' })
  if (check.status !== 0) {
    console.error(check.stderr || check.stdout)
    process.exit(1)
  }
}
console.log(`client.js ${code.length} bytes; runtime require: ${JSON.stringify(requires)}; mode=${testBuild ? 'test' : 'production'}`)

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8')
const client = read('lib/client.js')
const host = read('lib/index.js')
const provider = read('lib/provider.js')
const pkg = JSON.parse(read('package.json'))
const requires = Array.from(client.matchAll(/\brequire\s*\(\s*([\'"])(.*?)\1\s*\)/g), (match) => match[2])
const failures = []

function expect(condition, message) {
  if (!condition) failures.push(message)
}

expect(requires.every((id) => id === 'react'), `unexpected runtime require: ${requires.join(', ')}`)
expect(!/^\s*import\s/m.test(client), 'client bundle contains an import statement')
expect(client.includes('window.__ModuleLoader__.load'), 'missing __ModuleLoader__ wrapper')
expect(client.includes("id: 'dsh-voice-enhance'"), 'missing bundle id')
expect(!client.includes('__voiceEnhanceTest'), 'production bundle exposes the test probe')
expect(!client.includes('ttlMs'), 'production bundle reads a TTL override')
expect(!client.includes('VOICE_CLOUD_PAID_OK'), 'client bundle must not contain a paid-test gate')
for (const token of [
  'contextTerms',
  'autoUpdate',
  'MAX_CONTEXT_CHARS',
  'plugins.detail.section',
  'plugins.row.config',
  'dsh-voice-asr-qwen',
]) {
  expect(!client.includes(token), `client bundle still contains removed feature token: ${token}`)
}
expect(client.includes("'conversation.input.activity'"), 'client bundle is missing the activity slot')
expect(client.includes("'plugins.bundle.config'"), 'client bundle is missing the plugin-page config slot')
expect(!client.includes('settings.section'), 'configuration must stay on the plugin page, not Settings')
expect(client.includes('data-voice-enhance-config'), 'client bundle is missing the config card')
expect(client.includes('customProviders'), 'client bundle is missing custom provider management')
expect(client.includes("'data-testid': 'provider-add'"), 'client bundle is missing the add-provider action')
expect(client.includes("'data-testid': 'provider-form-protocol'"), 'client bundle is missing protocol selection')
expect(client.includes("'data-testid': 'provider-form-apiKeyMode'"), 'client bundle is missing API key mode selection')
expect(client.includes('providers.protocolDashScope'), 'client bundle is missing the DashScope protocol option')
expect(!client.includes('openai-compatible-asr'), 'client bundle must not contain a fixed OpenAI-compatible provider id')
expect(client.includes('configureProvider'), 'client bundle is missing provider switching')
expect(client.includes('normalizeRetrySettings'), 'client bundle is missing retry settings parsing')
expect(client.includes('retryDelayMs'), 'client bundle is missing exponential backoff')
expect(client.includes('backgroundActionFor'), 'client bundle is missing background continuation logic')
expect(client.includes("action === 'keep-transcribing'"), 'client bundle must keep submitted recognition running')
expect(client.includes("action === 'finish-recording'"), 'client bundle must finalize an active recording on leave')
expect(client.includes('queueBackgroundText'), 'client bundle is missing deferred background result delivery')
expect(client.includes('registerBackgroundDeliverer'), 'client bundle is missing mounted-composer delivery')
expect(client.includes('probeAudioBase64'), 'client bundle is missing the connectivity probe audio')
expect(client.includes("'data-testid': 'provider-check'"), 'client bundle is missing the connectivity check action')
expect(client.includes('retryJitterRatio'), 'client bundle is missing the retry jitter ratio')
expect(client.includes('retryingAttempt'), 'client bundle is missing the retrying status')
expect(client.includes('extractFailureDetail'), 'client bundle is missing failure detail extraction')
expect(client.includes('voice-error-detail'), 'client bundle is missing the error detail element')
expect(!client.includes("rec.phase === 'recording') cancelCurrent()"), 'leaving the view must not cancel an active recording')
expect(client.includes('retryTranscribe'), 'client bundle is missing same-recording retry')
expect(client.includes('submitSessionMessage'), 'client bundle is missing background send delivery')

expect(host.includes("export const name = 'voice-enhance'"), 'Host bundle is missing the plugin name')
expect(host.includes("export const inject = ['speechToText']"), 'Host bundle must inject speechToText')
expect(host.includes('ctx.speechToText.register'), 'Host bundle must register the custom provider')
expect(host.includes('customProviders'), 'Host bundle must read custom provider entries')
expect(host.includes('loader/volatile-update'), 'Host bundle must react to live provider changes')
expect(host.includes('transcribeProvider'), 'Host bundle must dispatch both provider protocols')
expect(host.includes('apiKeyMode'), 'Host bundle must read the API key mode')
expect(host.includes('retryJitterRatio'), 'Host Config must expose the retry jitter ratio')
expect(host.includes("from './provider.js'"), 'Host bundle must import its provider helper')
for (const token of ['baseUrl', 'model', 'apiKey', 'apiKeyEnv', 'retryMax']) {
  expect(host.includes(token), `Host Config is missing ${token}`)
}
for (const token of [
  'qwen3-asr-flash',
  'DASHSCOPE_API_KEY',
  'contextTerms',
  'autoUpdate',
  'VOICE_CLOUD_PAID_OK',
  'plugins.bundle.config',
]) {
  expect(!host.includes(token), `Host bundle must not contain removed feature token: ${token}`)
}
expect(provider.includes('/audio/transcriptions'), 'provider helper must call the OpenAI-compatible path')
expect(provider.includes('multimodal-generation/generation'), 'provider helper must call the DashScope path')
expect(provider.includes('input_audio'), 'provider helper must support Qwen-Audio-ASR messages')
expect(provider.includes('X-DashScope-SSE'), 'provider helper must request a non-streaming Qwen-Audio-ASR response')
expect(provider.includes('resolveProviderApiKey'), 'provider helper must resolve direct and environment keys')
expect(provider.includes('process.env'), 'provider helper must read the Host environment')

expect(pkg.version === '0.8.0', 'package version must be 0.8.0')
expect(!/context.?terms|vocabulary|auto.?update/i.test(pkg.description || ''), 'package description still mentions removed features')
expect(pkg.description.includes('OpenAI-compatible'), 'package description is missing the custom provider')
expect(pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch === './cordis.patch.yml', 'missing dsh.bundle.patch')
expect(pkg.dsh && pkg.dsh.client && pkg.dsh.client.platform === 'web', 'missing dsh.client.platform')
expect(pkg.exports && pkg.exports['./client'] === './lib/client.js', 'missing ./client export')
for (const file of ['lib/index.js', 'lib/client.js', 'lib/provider.js', 'src/provider.js']) {
  expect(fs.existsSync(path.join(root, file)), `missing ${file}`)
}
for (const file of ['lib/core.js', 'lib/terms.js', 'lib/auto-update.js', 'src/terms.js', 'src/auto-update.js', 'src/core.js']) {
  expect(!fs.existsSync(path.join(root, file)), `stale file still exists: ${file}`)
}
expect(fs.existsSync(path.join(root, 'cordis.patch.yml')), 'missing cordis.patch.yml')
expect(fs.existsSync(path.join(root, 'locale', 'zh.json')) && fs.existsSync(path.join(root, 'locale', 'en.json')), 'missing locale metadata')
expect(fs.existsSync(path.join(root, 'icon.svg')), 'missing icon.svg')

if (failures.length > 0) {
  console.error(failures.map((failure) => `- ${failure}`).join('\n'))
  process.exit(1)
}
console.log(`check ok: ${requires.length} runtime require (react); custom providers (OpenAI-compatible + DashScope) + retry`)

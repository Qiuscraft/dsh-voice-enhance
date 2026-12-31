import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { validateWave } from '@deepseek-ai/dsh-experimental-speech-to-text/wave'

const require = createRequire(import.meta.url)
const { createCore } = require('../src/core.cjs')
const core = createCore()

test('blank detection covers whitespace, full-width, NBSP, and zero-width characters', () => {
  for (const value of ['', ' ', '\n', '\t \n', '\u00A0', '\u3000', '\u200B', '\u200B \u3000\n', '\u2060', '\uFEFF']) {
    assert.equal(core.isBlankText(value), true, JSON.stringify(value))
  }
  assert.equal(core.isBlankText('a'), false)
  assert.equal(core.isBlankText('a\u200B'), false)
  assert.equal(core.isBlankText('dsh agent'), false)
  assert.equal(core.isBlankText(null), true)
})

test('failure codes and message keys map known speech failures and stay generic otherwise', () => {
  assert.equal(core.extractFailureCode({ ok: true, value: { text: 'x' } }), null)
  assert.equal(core.extractFailureCode({ ok: false, error: { code: 'speech/invalid-audio' } }), 'invalid-audio')
  assert.equal(core.extractFailureCode({
    ok: false,
    error: { code: 'speech/transcription-failed', details: { code: 'rate-limited' } },
  }), 'rate-limited')
  assert.equal(core.extractFailureCode({ ok: false, error: { code: 'speech/transcription-failed', details: {} } }), null)
  assert.equal(core.extractFailureCode({ ok: false, error: { code: 'other' } }), null)
  for (const code of ['sign-in-required', 'api-key-invalid', 'rate-limited', 'quota-exceeded',
    'service-unavailable', 'invalid-audio', 'timeout', 'service-error']) {
    assert.notEqual(core.failureMessageKey(code), 'failure.generic')
  }
  assert.equal(core.failureMessageKey('nope'), 'failure.generic')
  assert.equal(core.failureMessageKey(null), 'failure.generic')
  assert.equal(core.failureMessageKey('api-key-invalid'), 'failure.apiKeyInvalid')
})

test('failure details expose the Host diagnostic, sanitize control text, and truncate', () => {
  const structured = {
    ok: false,
    error: {
      code: 'speech/transcription-failed',
      message: 'raw fallback message',
      details: { reason: 'DashScope transcription failed (HTTP 429): too many requests', code: 'rate-limited' },
    },
  }
  assert.equal(core.extractFailureDetail(structured),
    'DashScope transcription failed (HTTP 429): too many requests')
  assert.equal(core.extractFailureDetail({
    ok: false,
    error: { code: 'speech/transcription-failed', message: 'fallback message' },
  }), 'fallback message')
  assert.equal(core.extractFailureDetail({
    ok: false,
    error: { code: 'speech/invalid-audio', message: 'Audio is invalid or exceeds the configured byte limit' },
  }), 'Audio is invalid or exceeds the configured byte limit')
  assert.equal(core.extractFailureDetail({ ok: true, value: { text: 'ok' } }), '')
  assert.equal(core.extractFailureDetail({ ok: false, error: { code: 'speech/transcription-failed', details: {} } }), '')
  assert.equal(core.normalizeFailureDetail('  line one\n\tline two\u0000  '), 'line one line two')
  const truncated = core.normalizeFailureDetail('x'.repeat(300), 100)
  assert.equal(truncated.length, 100)
  assert.equal(truncated.endsWith('…'), true)
  const noWords = {
    ok: false,
    error: {
      code: 'speech/transcription-failed',
      details: {
        code: 'invalid-audio',
        reason: 'DashScope transcription failed (HTTP 400): asr_response_have_no_words',
      },
    },
  }
  assert.equal(core.isNoSpeechProbeFailure(noWords), true)
  assert.equal(core.isNoSpeechProbeFailure({
    ok: false,
    error: {
      code: 'speech/transcription-failed',
      details: { code: 'invalid-audio', reason: 'DashScope transcription failed (HTTP 400): bad format' },
    },
  }), false)
  assert.equal(core.isNoSpeechProbeFailure({ ok: true, value: { text: 'x' } }), false)
})

test('provider readiness follows the selected provider preparation phase', () => {
  const catalog = (phase, id = 'deepseek-asr') => ({
    selection: { mode: 'auto', providerId: id, language: 'auto' },
    providers: [{ id, name: 'test', location: 'cloud', languages: ['auto'], preparation: { phase } }],
  })
  assert.equal(core.canUseCatalog(catalog('ready'), true), true)
  assert.equal(core.canUseCatalog(catalog('standby'), true), true)
  assert.equal(core.canUseCatalog(catalog('waking'), true), true)
  assert.equal(core.canUseCatalog(catalog('unprepared'), true), false)
  assert.equal(core.canUseCatalog(catalog('failed'), true), false)
  assert.equal(core.canUseCatalog(catalog('ready'), false), false)
  assert.equal(core.canUseCatalog(null, true), false)
  assert.equal(core.canUseCatalog({ selection: { providerId: 'missing' }, providers: [] }, true), false)
  assert.equal(core.findSelectedProvider(catalog('ready')).id, 'deepseek-asr')
})

test('TTL clamp accepts small test values and bounds production overrides', () => {
  assert.equal(core.clampTtlMs(3000), 3000)
  assert.equal(core.clampTtlMs(10), 50)
  assert.equal(core.clampTtlMs(999999999), 600000)
  assert.equal(core.clampTtlMs('abc'), 600000)
  assert.equal(core.clampTtlMs(undefined), 600000)
})

test('retry defaults are 5 retries, 500 ms initial delay, 2x factor, 10 s cap, and 0.1 jitter', () => {
  assert.deepEqual(core.normalizeRetrySettings(undefined), {
    maxRetries: 5,
    initialDelayMs: 500,
    backoffFactor: 2,
    maxDelayMs: 10000,
    jitterRatio: 0.1,
  })
  assert.deepEqual(core.normalizeRetrySettings({}), {
    maxRetries: 5,
    initialDelayMs: 500,
    backoffFactor: 2,
    maxDelayMs: 10000,
    jitterRatio: 0.1,
  })
  assert.deepEqual(core.CONFIG_DEFAULTS, {
    retryMax: 5,
    retryInitialDelayMs: 500,
    retryBackoffFactor: 2,
    retryMaxDelayMs: 10000,
    retryJitterRatio: 0.1,
  })
  assert.deepEqual(core.PROVIDER_DEFAULTS, {
    openai: {
      baseUrl: 'https://api.openai.com/v1',
      model: 'whisper-1',
      apiKeyEnv: 'OPENAI_API_KEY',
    },
    dashscope: {
      baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
      model: 'qwen3-asr-flash',
      apiKeyEnv: 'DASHSCOPE_API_KEY',
    },
  })
})

test('retry waits grow exponentially, apply symmetric jitter, and stop at the configured cap', () => {
  const defaults = core.normalizeRetrySettings(null)
  const middle = () => 0.5
  assert.equal(core.retryDelayMs(defaults, 1, middle), 500)
  assert.equal(core.retryDelayMs(defaults, 2, middle), 1000)
  assert.equal(core.retryDelayMs(defaults, 3, middle), 2000)
  assert.equal(core.retryDelayMs(defaults, 5, middle), 8000)
  assert.equal(core.retryDelayMs(defaults, 6, middle), 10000)
  assert.equal(core.retryDelayMs(defaults, 7, middle), 10000)
  assert.equal(core.retryDelayMs(defaults, 1, () => 0), 450)
  assert.equal(core.retryDelayMs(defaults, 1, () => 1), 550)
  assert.equal(core.retryDelayMs(defaults, 6, () => 0), 9000)
  assert.equal(core.retryDelayMs(defaults, 6, () => 1), 10000)

  const custom = {
    retryMax: 3, retryInitialDelayMs: 100, retryBackoffFactor: 3, retryMaxDelayMs: 1000, retryJitterRatio: 0,
  }
  assert.deepEqual(core.normalizeRetrySettings(custom), {
    maxRetries: 3,
    initialDelayMs: 100,
    backoffFactor: 3,
    maxDelayMs: 1000,
    jitterRatio: 0,
  })
  assert.equal(core.retryDelayMs(custom, 1), 100)
  assert.equal(core.retryDelayMs(custom, 2), 300)
  assert.equal(core.retryDelayMs(custom, 3), 900)
  assert.equal(core.retryDelayMs(custom, 4), 1000)
})

test('retry settings clamp invalid or string values and allow zero retries', () => {
  assert.deepEqual(core.normalizeRetrySettings({
    retryMax: '0', retryInitialDelayMs: '250', retryBackoffFactor: '1.5', retryMaxDelayMs: '5000',
    retryJitterRatio: '0.25',
  }), {
    maxRetries: 0,
    initialDelayMs: 250,
    backoffFactor: 1.5,
    maxDelayMs: 5000,
    jitterRatio: 0.25,
  })
  const clamped = core.normalizeRetrySettings({
    retryMax: 999, retryInitialDelayMs: -10, retryBackoffFactor: 0, retryMaxDelayMs: 9999999,
    retryJitterRatio: 5,
  })
  assert.deepEqual(clamped, {
    maxRetries: 50,
    initialDelayMs: 0,
    backoffFactor: 1,
    maxDelayMs: 300000,
    jitterRatio: 1,
  })
  assert.equal(core.retryDelayMs(clamped, 3), 0)
  assert.equal(core.retryDelayMs({ retryInitialDelayMs: 0, retryBackoffFactor: 4 }, 4), 0)
})

test('probe audio is a valid 1-second WAV and base64 encodes to the same bytes', () => {
  const wave = core.buildProbeWave(1)
  assert.equal(validateWave(wave, 5), 1)
  assert.equal(wave.length, 44 + 32000)
  const encoded = core.encodeBase64(wave)
  assert.equal(Buffer.from(encoded, 'base64').equals(Buffer.from(wave)), true)
  assert.equal(core.encodeBase64(new Uint8Array([0, 1, 2, 250, 255])), 'AAEC+v8=')
  assert.equal(validateWave(core.buildProbeWave(0.1), 5), 0.1)
})

test('leaving the view keeps submitted recognition alive and finalizes an active recording', () => {
  assert.equal(core.backgroundActionFor('transcribing', true), 'keep-transcribing')
  assert.equal(core.backgroundActionFor('recording', true), 'finish-recording')
  for (const phase of ['idle', 'requesting', 'feedback']) {
    assert.equal(core.backgroundActionFor(phase, true), 'cancel', phase)
  }
  for (const phase of ['idle', 'requesting', 'recording', 'transcribing', 'feedback']) {
    assert.equal(core.backgroundActionFor(phase, false), 'cancel', `${phase} explicit cancel`)
    assert.equal(core.backgroundActionFor(phase, undefined), 'cancel', `${phase} unknown detach`)
  }
})

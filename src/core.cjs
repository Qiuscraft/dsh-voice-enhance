'use strict'

/**
 * Pure helpers shared by the browser bundle and the Node tests.
 * This file is concatenated into the browser factory by scripts/build.mjs.
 * It has no dependency on DSH, React, or browser globals at definition time.
 */
function createCore() {
  const RETAIN_TTL_MS = 10 * 60 * 1000
  const INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g
  const CONFIG_DEFAULTS = Object.freeze({
    retryMax: 5,
    retryInitialDelayMs: 500,
    retryBackoffFactor: 2,
    retryMaxDelayMs: 10000,
    retryJitterRatio: 0.1,
  })
  const PROVIDER_DEFAULTS = Object.freeze({
    openai: Object.freeze({
      baseUrl: 'https://api.openai.com/v1',
      model: 'whisper-1',
      apiKeyEnv: 'OPENAI_API_KEY',
    }),
    dashscope: Object.freeze({
      baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
      model: 'qwen3-asr-flash',
      apiKeyEnv: 'DASHSCOPE_API_KEY',
    }),
  })

  const FAILURE_KEYS = Object.freeze({
    'sign-in-required': 'failure.signInRequired',
    'api-key-invalid': 'failure.apiKeyInvalid',
    'rate-limited': 'failure.rateLimited',
    'quota-exceeded': 'failure.quotaExceeded',
    'service-unavailable': 'failure.serviceUnavailable',
    'invalid-audio': 'failure.invalidAudio',
    'timeout': 'failure.timeout',
    'service-error': 'failure.serviceError',
  })

  function visibleText(value) {
    return String(value == null ? '' : value).replace(INVISIBLE_RE, '')
  }

  function isBlankText(value) {
    return visibleText(value).trim() === ''
  }

  /** Extract the classified SpeechFailureCode from a speech RemoteResult. */
  function extractFailureCode(result) {
    if (!result || result.ok) return null
    const error = result.error || {}
    if (error.code === 'speech/invalid-audio') return 'invalid-audio'
    if (error.code === 'speech/transcription-failed') {
      const details = error.details || {}
      return typeof details.code === 'string' ? details.code : null
    }
    return null
  }

  /** One-line Host or Remote diagnostic, bounded for display under the status. */
  function normalizeFailureDetail(value, limit) {
    if (typeof value !== 'string') return ''
    const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 240
    const text = value
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (text === '') return ''
    return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text
  }

  /** Extract the Host diagnostic from a speech RemoteResult, if present. */
  function extractFailureDetail(result) {
    if (!result || result.ok) return ''
    const error = result.error || {}
    const details = error.details || {}
    const primary = typeof details.reason === 'string' && details.reason.trim() !== ''
      ? details.reason
      : typeof error.message === 'string' ? error.message : ''
    return normalizeFailureDetail(primary)
  }

  /**
   * Some ASR models return HTTP 400 when the probe audio contains no words.
   * That still proves the endpoint, key, model, and request schema were accepted.
   */
  function isNoSpeechProbeFailure(result) {
    return extractFailureCode(result) === 'invalid-audio'
      && /asr_response_have_no_words/i.test(extractFailureDetail(result))
  }

  function failureMessageKey(code) {
    return (typeof code === 'string' && FAILURE_KEYS[code]) || 'failure.generic'
  }

  function isRecordablePhase(phase) {
    return phase === 'ready' || phase === 'standby' || phase === 'waking'
  }

  function findSelectedProvider(catalog) {
    if (!catalog || !Array.isArray(catalog.providers) || !catalog.selection) return null
    const id = catalog.selection.providerId
    for (const provider of catalog.providers) {
      if (provider && provider.id === id) return provider
    }
    return null
  }

  /** Recording is allowed only while the selected provider can record. */
  function canUseCatalog(catalog, connected) {
    if (connected !== true) return false
    const provider = findSelectedProvider(catalog)
    if (!provider) return false
    return isRecordablePhase(provider.preparation && provider.preparation.phase)
  }

  function clampTtlMs(value) {
    const numeric = Number(value)
    if (!Number.isFinite(numeric)) return RETAIN_TTL_MS
    return Math.min(Math.max(Math.floor(numeric), 50), RETAIN_TTL_MS)
  }

  function integerOr(value, fallback, min, max) {
    const numeric = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
    if (typeof numeric !== 'number' || !Number.isFinite(numeric)) return fallback
    const integer = Math.round(numeric)
    return Math.min(max, Math.max(min, integer))
  }

  function numberOr(value, fallback, min, max) {
    const numeric = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
    if (typeof numeric !== 'number' || !Number.isFinite(numeric)) return fallback
    return Math.min(max, Math.max(min, numeric))
  }

  /** Read retry settings from resolved plugin config, falling back per field. */
  function normalizeRetrySettings(value) {
    const source = value && typeof value === 'object' ? value : {}
    return {
      maxRetries: integerOr(source.retryMax, CONFIG_DEFAULTS.retryMax, 0, 50),
      initialDelayMs: integerOr(source.retryInitialDelayMs, CONFIG_DEFAULTS.retryInitialDelayMs, 0, 60000),
      backoffFactor: numberOr(source.retryBackoffFactor, CONFIG_DEFAULTS.retryBackoffFactor, 1, 10),
      maxDelayMs: integerOr(source.retryMaxDelayMs, CONFIG_DEFAULTS.retryMaxDelayMs, 0, 300000),
      jitterRatio: numberOr(source.retryJitterRatio, CONFIG_DEFAULTS.retryJitterRatio, 0, 1),
    }
  }

  /**
   * Delay before automatic retry number `retryNumber` (1-based).
   * Jitter multiplies the capped exponential delay by a uniform factor in
   * [1 - jitterRatio, 1 + jitterRatio], matching the Host retry policy.
   */
  function retryDelayMs(settings, retryNumber, random = Math.random) {
    const retry = settings && typeof settings === 'object'
      && Object.prototype.hasOwnProperty.call(settings, 'initialDelayMs')
      ? normalizeRetrySettings({
        retryMax: settings.maxRetries,
        retryInitialDelayMs: settings.initialDelayMs,
        retryBackoffFactor: settings.backoffFactor,
        retryMaxDelayMs: settings.maxDelayMs,
        retryJitterRatio: settings.jitterRatio,
      })
      : normalizeRetrySettings(settings)
    const exponent = Math.min(1024, Math.max(0, Math.trunc(Number(retryNumber) || 1) - 1))
    const exponential = Math.min(retry.initialDelayMs * Math.pow(retry.backoffFactor, exponent), retry.maxDelayMs)
    if (!Number.isFinite(exponential)) return retry.maxDelayMs
    const sample = typeof random === 'function' ? Number(random()) : 0.5
    const normalizedSample = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5
    const jitter = 1 - retry.jitterRatio + 2 * retry.jitterRatio * normalizedSample
    return Math.max(0, Math.min(retry.maxDelayMs, Math.round(exponential * jitter)))
  }

  /** Build a canonical 1-second 16 kHz mono PCM16 test WAV for connectivity checks. */
  function buildProbeWave(seconds = 1) {
    const requested = Number(seconds)
    const duration = Number.isFinite(requested) ? Math.min(5, Math.max(0.1, requested)) : 1
    const sampleRate = 16000
    const samples = Math.max(1, Math.round(sampleRate * duration))
    const dataBytes = samples * 2
    const bytes = new Uint8Array(44 + dataBytes)
    const view = new DataView(bytes.buffer)
    const writeAscii = (offset, text) => {
      for (let index = 0; index < text.length; index += 1) bytes[offset + index] = text.charCodeAt(index)
    }
    writeAscii(0, 'RIFF')
    view.setUint32(4, 36 + dataBytes, true)
    writeAscii(8, 'WAVE')
    writeAscii(12, 'fmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, sampleRate, true)
    view.setUint32(28, sampleRate * 2, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    writeAscii(36, 'data')
    view.setUint32(40, dataBytes, true)
    for (let index = 0; index < samples; index += 1) {
      const sample = Math.round(Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 2000)
      view.setInt16(44 + index * 2, sample, true)
    }
    return bytes
  }

  /** Encode bytes as standard base64 without relying on browser or Node globals. */
  function encodeBase64(bytes) {
    if (!(bytes instanceof Uint8Array)) return ''
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    let result = ''
    for (let index = 0; index < bytes.length; index += 3) {
      const first = bytes[index]
      const hasSecond = index + 1 < bytes.length
      const hasThird = index + 2 < bytes.length
      const second = hasSecond ? bytes[index + 1] : 0
      const third = hasThird ? bytes[index + 2] : 0
      const triple = (first << 16) | (second << 8) | third
      result += alphabet[(triple >> 18) & 63]
      result += alphabet[(triple >> 12) & 63]
      result += hasSecond ? alphabet[(triple >> 6) & 63] : '='
      result += hasThird ? alphabet[triple & 63] : '='
    }
    return result
  }

  /**
   * What leaving the current view (unmount, session switch, or page/panel
   * change) should do with the active voice operation. Once audio has been
   * submitted, recognition must keep running; a recording that is still in
   * progress is finalized and sent to recognition instead of being discarded.
   */
  function backgroundActionFor(phase, detach) {
    if (detach !== true) return 'cancel'
    if (phase === 'transcribing') return 'keep-transcribing'
    if (phase === 'recording') return 'finish-recording'
    return 'cancel'
  }

  return {
    RETAIN_TTL_MS,
    CONFIG_DEFAULTS,
    PROVIDER_DEFAULTS,
    visibleText,
    isBlankText,
    extractFailureCode,
    normalizeFailureDetail,
    extractFailureDetail,
    isNoSpeechProbeFailure,
    failureMessageKey,
    isRecordablePhase,
    findSelectedProvider,
    canUseCatalog,
    clampTtlMs,
    normalizeRetrySettings,
    retryDelayMs,
    buildProbeWave,
    encodeBase64,
    backgroundActionFor,
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createCore }
}

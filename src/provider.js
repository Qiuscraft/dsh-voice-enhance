/**
 * Speech provider protocols: OpenAI-compatible Audio Transcriptions and
 * Alibaba DashScope multimodal generation.
 *
 * Both providers receive one canonical WAV recording. OpenAI-compatible
 * endpoints receive multipart/form-data at `/audio/transcriptions`; DashScope
 * receives JSON at its multimodal-generation endpoint. An API key comes from
 * either a literal value or a named Host environment variable, selected by
 * `apiKeyMode`. With no key available the request carries no Authorization
 * header, which supports local services.
 */
import { randomUUID } from 'node:crypto'
import { SpeechTranscriptionError } from '@deepseek-ai/dsh-experimental-speech-to-text'
import { validateWave } from '@deepseek-ai/dsh-experimental-speech-to-text/wave'

export const OPENAI_TRANSCRIPTIONS_PATH = '/audio/transcriptions'
export const DASHSCOPE_GENERATION_PATH = '/services/aigc/multimodal-generation/generation'

/** Protocol defaults shared with the browser configuration UI. */
export const PROVIDER_DEFAULTS = Object.freeze({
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

export const DEFAULT_BASE_URL = PROVIDER_DEFAULTS.openai.baseUrl
export const DEFAULT_MODEL = PROVIDER_DEFAULTS.openai.model
export const DEFAULT_API_KEY_ENV = PROVIDER_DEFAULTS.openai.apiKeyEnv
export const DEFAULT_TIMEOUT_MS = 60_000
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024
export const MAX_DURATION_SECONDS = 120
export const MAX_RESPONSE_BYTES = 256 * 1024
const DIAGNOSTIC_LIMIT = 200
const PROTOCOLS = new Set(['openai', 'dashscope'])

function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Resolve the effective configuration of one user-created provider.
 * @param {unknown} entry - configured provider entry.
 * @returns {{protocol: string, baseUrl: string, model: string, apiKeyMode: string, apiKey: string, apiKeyEnv: string}} effective values.
 */
export function resolveProviderOptions(entry) {
  const source = entry && typeof entry === 'object' ? entry : {}
  const protocol = PROTOCOLS.has(source.protocol) ? source.protocol : 'openai'
  const defaults = PROVIDER_DEFAULTS[protocol]
  return {
    protocol,
    baseUrl: trimString(source.baseUrl) || defaults.baseUrl,
    model: trimString(source.model) || defaults.model,
    apiKeyMode: source.apiKeyMode === 'value' ? 'value' : 'env',
    apiKey: typeof source.apiKey === 'string' ? source.apiKey : '',
    apiKeyEnv: trimString(source.apiKeyEnv) || defaults.apiKeyEnv,
  }
}

function endpointFacts(url) {
  if (typeof url !== 'string' || url.trim() === '') throw new Error('Service URL is empty')
  let parsed
  try {
    parsed = new URL(url.trim())
  } catch (_error) {
    throw new Error('Service URL is not a valid URL')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Service URL must use http or https')
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Service URL must not include credentials')
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Service URL must not include a query or fragment')
  }
  const base = parsed.toString().replace(/\/+$/, '')
  const path = parsed.pathname.replace(/\/+$/, '').toLowerCase()
  const host = parsed.hostname.toLowerCase()
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  return { base, path, host, loopback }
}

function resolveServiceEndpoint(baseUrl, path) {
  const facts = endpointFacts(baseUrl)
  const endpoint = facts.path.endsWith(path) ? facts.base : `${facts.base}${path}`
  return { url: endpoint, host: facts.host, loopback: facts.loopback }
}

/**
 * Normalize an OpenAI-compatible base URL into the transcription endpoint.
 * A full `/audio/transcriptions` endpoint is kept as-is.
 * @param {unknown} baseUrl - configured base URL.
 * @returns {{url: string, host: string, loopback: boolean}} endpoint facts.
 */
export function resolveTranscriptionEndpoint(baseUrl) {
  return resolveServiceEndpoint(baseUrl, OPENAI_TRANSCRIPTIONS_PATH)
}

/**
 * Normalize a DashScope base URL into the multimodal-generation endpoint.
 * A full generation endpoint is kept as-is.
 * @param {unknown} baseUrl - configured base URL.
 * @returns {{url: string, host: string, loopback: boolean}} endpoint facts.
 */
export function resolveDashScopeEndpoint(baseUrl) {
  return resolveServiceEndpoint(baseUrl, DASHSCOPE_GENERATION_PATH)
}

function normalizeKeyValue(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().replace(/^bearer\s+/i, '').trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * Select the API key for one request according to `apiKeyMode`:
 * `value` reads the literal key and `env` reads the named Host environment
 * variable. No implicit fallback crosses modes.
 * @param {unknown} entry - configured provider entry.
 * @param {Record<string, string | undefined>} [env] - Host environment.
 * @returns {string | undefined} key, or undefined when the selected mode has none.
 */
export function resolveProviderApiKey(entry, env = process.env) {
  const options = resolveProviderOptions(entry)
  if (options.apiKeyMode === 'value') return normalizeKeyValue(options.apiKey)
  return normalizeKeyValue(env ? env[options.apiKeyEnv] : undefined)
}

/**
 * Build a multipart/form-data body from plain fields and one WAV file.
 * @param {readonly [string, string][]} fields - text fields.
 * @param {{data: Uint8Array, filename: string, contentType: string}} file - uploaded recording.
 * @returns {{body: Buffer, contentType: string}} encoded body and header value.
 */
export function multipartBody(fields, file) {
  const boundary = `dsh-voice-enhance-${randomUUID()}`
  const chunks = []
  for (const [name, value] of fields) {
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${String(value)}\r\n`,
      'utf8',
    ))
  }
  chunks.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
    'utf8',
  ))
  chunks.push(Buffer.from(file.data.buffer, file.data.byteOffset, file.data.byteLength))
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'))
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` }
}

class ResponseTooLarge extends Error {}

async function readBounded(response, limit) {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        try { await reader.cancel() } catch (_cancelFailed) { /* best effort */ }
        throw new ResponseTooLarge(`response exceeds ${limit} bytes`)
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    try { reader.releaseLock() } catch (_releaseFailed) { /* already closed */ }
  }
  return Buffer.concat(chunks).toString('utf8')
}

function diagnosticText(value) {
  return String(value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, DIAGNOSTIC_LIMIT)
}

function parseErrorBody(text) {
  let json
  try { json = JSON.parse(text) } catch (_notJson) { json = undefined }
  const error = json && typeof json.error === 'object' && json.error !== null ? json.error : {}
  const code = json && typeof json.code === 'string' ? json.code
    : typeof error.code === 'string' ? error.code
      : typeof error.type === 'string' ? error.type : ''
  const message = json && typeof json.message === 'string' ? json.message
    : typeof error.message === 'string' ? error.message : ''
  return { code: code.toLowerCase(), message: message.toLowerCase() }
}

/**
 * Classify a non-success HTTP response into the shared speech failure codes.
 * @param {number} status - HTTP status.
 * @param {string} text - response body.
 * @param {'openai'|'dashscope'} [protocol] - protocol label used in the diagnostic.
 * @returns {{code: string, message: string}} failure code and diagnostic.
 */
export function classifyHttpError(status, text, protocol = 'openai') {
  const { code, message } = parseErrorBody(text)
  const haystack = `${code} ${message}`
  let failure
  if (/insufficient[_-]?quota|quota|billing|arrearage|allocationquota/.test(haystack) || status === 402) failure = 'quota-exceeded'
  else if (/invalid[_-]?api[_-]?key|authentication|unauthorized|invalid[_-]?token/.test(haystack) || status === 401) failure = 'api-key-invalid'
  else if (/rate[_-]?limit|too many requests|throttl/.test(haystack) || status === 429) failure = 'rate-limited'
  else if (/model[_-]?not[_-]?found|not found/.test(haystack) || status === 404) failure = 'service-unavailable'
  else if (/timeout/.test(haystack) || status === 408 || status === 504) failure = 'timeout'
  else if (/audio|file|format|codec|sample rate|duration|too large|unsupported/.test(haystack) || status === 413 || status === 415) failure = 'invalid-audio'
  else if (status === 400) failure = 'invalid-audio'
  else if (status === 403) failure = 'service-unavailable'
  else if (status >= 500) failure = 'service-error'
  else failure = 'service-unavailable'
  const detail = message === '' ? '' : `: ${diagnosticText(message)}`
  const label = protocol === 'dashscope' ? 'DashScope transcription' : 'OpenAI-compatible transcription'
  return { code: failure, message: `${label} failed (HTTP ${status})${detail}` }
}

function parseOpenAISuccess(text) {
  let json
  try { json = JSON.parse(text) } catch (_notJson) { throw new Error('response is not JSON') }
  if (!json || typeof json !== 'object' || typeof json.text !== 'string') {
    throw new Error('recognition result is missing text')
  }
  return json.text
}

/** Qwen-Audio-ASR (3.x) uses the input_audio message schema and `output.text`. */
function isQwenAudioAsrModel(model) {
  return typeof model === 'string' && /^qwen-audio-3\.[01]-asr-flash$/.test(model.trim())
}

function parseDashScopeSuccess(text) {
  let json
  try { json = JSON.parse(text) } catch (_notJson) { throw new Error('response is not JSON') }
  if (json && typeof json === 'object' && json.output && typeof json.output.text === 'string') {
    return json.output.text
  }
  const content = json?.output?.choices?.[0]?.message?.content
  let result
  if (typeof content === 'string') result = content
  else if (Array.isArray(content)) {
    const first = content.find((item) => item && typeof item.text === 'string')
    if (first) result = first.text
  }
  if (typeof result !== 'string') throw new Error('recognition result is missing text')
  return result
}

function prepareAudio(input) {
  const audio = input && input.audio
  if (!(audio instanceof Uint8Array) || audio.byteLength === 0) {
    throw new SpeechTranscriptionError('invalid-audio', 'Audio is empty')
  }
  let audioSeconds
  try {
    audioSeconds = validateWave(audio, MAX_DURATION_SECONDS)
  } catch (error) {
    throw new SpeechTranscriptionError('invalid-audio', error instanceof Error ? error.message : String(error), { cause: error })
  }
  if (audio.byteLength > MAX_AUDIO_BYTES) {
    throw new SpeechTranscriptionError('invalid-audio', `Recording is ${audio.byteLength} bytes; the provider accepts at most ${MAX_AUDIO_BYTES}`)
  }
  return { audio, audioSeconds }
}

async function postRequest(request, runtime, signal) {
  const timeoutMs = Number.isFinite(runtime && runtime.timeoutMs) ? runtime.timeoutMs : DEFAULT_TIMEOUT_MS
  const fetchImpl = runtime && typeof runtime.fetchImpl === 'function' ? runtime.fetchImpl : fetch
  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = AbortSignal.any([signal, timeout])
  let response
  try {
    response = await fetchImpl(request.url, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      redirect: 'error',
      signal: combined,
    })
  } catch (error) {
    if (signal.aborted) signal.throwIfAborted()
    if (timeout.aborted) throw new SpeechTranscriptionError('timeout', `No response within ${timeoutMs} ms`)
    throw new SpeechTranscriptionError('service-unavailable', `Request failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  let text
  try {
    text = await readBounded(response, MAX_RESPONSE_BYTES)
  } catch (error) {
    if (signal.aborted) signal.throwIfAborted()
    if (timeout.aborted) throw new SpeechTranscriptionError('timeout', `Response not completed within ${timeoutMs} ms`)
    if (error instanceof ResponseTooLarge) throw new SpeechTranscriptionError('service-error', error.message)
    throw new SpeechTranscriptionError('service-unavailable', `Response read failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  if (signal.aborted) signal.throwIfAborted()
  return { status: response.status, text }
}

async function transcribeConfigured(options, input, signal, runtime) {
  signal.throwIfAborted()
  const { audio, audioSeconds } = prepareAudio(input)
  const started = performance.now()

  let endpoint
  try {
    endpoint = options.protocol === 'dashscope'
      ? resolveDashScopeEndpoint(options.baseUrl)
      : resolveTranscriptionEndpoint(options.baseUrl)
  } catch (error) {
    throw new SpeechTranscriptionError('service-error', `Service URL is invalid: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }

  const key = resolveProviderApiKey(options, runtime && runtime.env)
  const headers = { accept: 'application/json' }
  if (key !== undefined) headers.authorization = `Bearer ${key}`

  let body
  if (options.protocol === 'dashscope') {
    const dataUrl = `data:audio/wav;base64,${Buffer.from(audio).toString('base64')}`
    if (isQwenAudioAsrModel(options.model)) {
      const parameters = { format: 'wav', sample_rate: '16000' }
      if (typeof input.language === 'string' && input.language !== '' && input.language !== 'auto') {
        parameters.language_hints = [input.language]
      }
      body = JSON.stringify({
        model: options.model,
        input: {
          messages: [{
            role: 'user',
            content: [{ type: 'input_audio', input_audio: { data: dataUrl } }],
          }],
        },
        parameters,
      })
      headers['X-DashScope-SSE'] = 'disable'
    } else {
      body = JSON.stringify({
        model: options.model,
        input: {
          messages: [{
            role: 'user',
            content: [{ audio: dataUrl }],
          }],
        },
        parameters: { asr_options: { enable_itn: true } },
      })
    }
    headers['content-type'] = 'application/json'
  } else {
    const fields = [['model', options.model]]
    if (typeof input.language === 'string' && input.language !== '' && input.language !== 'auto') {
      fields.push(['language', input.language])
    }
    const multipart = multipartBody(fields, {
      data: audio,
      filename: 'recording.wav',
      contentType: 'audio/wav',
    })
    body = multipart.body
    headers['content-type'] = multipart.contentType
  }

  const { status, text } = await postRequest({ url: endpoint.url, headers, body }, runtime || {}, signal)
  if (status >= 200 && status < 300) {
    let transcript
    try {
      transcript = options.protocol === 'dashscope' ? parseDashScopeSuccess(text) : parseOpenAISuccess(text)
    } catch (error) {
      throw new SpeechTranscriptionError('service-error', `Invalid response: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
    }
    return {
      text: transcript,
      audioSeconds,
      inferenceSeconds: (performance.now() - started) / 1000,
    }
  }
  const classified = classifyHttpError(status, text, options.protocol)
  throw new SpeechTranscriptionError(classified.code, classified.message)
}

/**
 * Transcribe one recording with a resolved user-created provider.
 * @param {unknown} entry - provider entry, including protocol and key settings.
 * @param {{audio: Uint8Array, language?: string}} input - recording and language hint.
 * @param {AbortSignal} signal - caller cancellation.
 * @param {{env?: Record<string, string | undefined>, timeoutMs?: number, fetchImpl?: typeof fetch}} [runtime] - request dependencies.
 * @returns {Promise<{text: string, audioSeconds: number, inferenceSeconds: number}>} transcript.
 */
export async function transcribeProvider(entry, input, signal, runtime = {}) {
  return transcribeConfigured(resolveProviderOptions(entry), input, signal, runtime)
}

/**
 * Convenience wrapper for an OpenAI-compatible provider.
 * @param {unknown} options - provider entry and optional request dependencies.
 * @param {{audio: Uint8Array, language?: string}} input - recording and language hint.
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<{text: string, audioSeconds: number, inferenceSeconds: number}>} transcript.
 */
export async function transcribeOpenAICompatible(options, input, signal) {
  const source = options && typeof options === 'object' ? options : {}
  return transcribeProvider(
    { ...source, protocol: 'openai' },
    input,
    signal,
    { env: source.env, timeoutMs: source.timeoutMs, fetchImpl: source.fetchImpl },
  )
}

/**
 * Convenience wrapper for a DashScope provider.
 * @param {unknown} options - provider entry and optional request dependencies.
 * @param {{audio: Uint8Array, language?: string}} input - recording and language hint.
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<{text: string, audioSeconds: number, inferenceSeconds: number}>} transcript.
 */
export async function transcribeDashScope(options, input, signal) {
  const source = options && typeof options === 'object' ? options : {}
  return transcribeProvider(
    { ...source, protocol: 'dashscope' },
    input,
    signal,
    { env: source.env, timeoutMs: source.timeoutMs, fetchImpl: source.fetchImpl },
  )
}

import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createRequire } from 'node:module'
import { Config, apply } from '../src/index.js'
import {
  PROVIDER_DEFAULTS,
  classifyHttpError,
  multipartBody,
  resolveDashScopeEndpoint,
  resolveProviderApiKey,
  resolveProviderOptions,
  resolveTranscriptionEndpoint,
  transcribeOpenAICompatible,
  transcribeProvider,
} from '../src/provider.js'

const require = createRequire(import.meta.url)
const core = require('../src/core.cjs').createCore()
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

function makeWave(samples = 1600) {
  const dataBytes = samples * 2
  const buffer = Buffer.alloc(44 + dataBytes)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + dataBytes, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(16000, 24)
  buffer.writeUInt32LE(32000, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < samples; i += 1) buffer.writeInt16LE(1000, 44 + i * 2)
  return new Uint8Array(buffer)
}

function readRequest(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

async function withServer(handler, run) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await run(`http://127.0.0.1:${port}`)
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
}

test('endpoint resolution follows the selected protocol and validates URLs', () => {
  assert.deepEqual(resolveTranscriptionEndpoint('https://api.openai.com/v1'), {
    url: 'https://api.openai.com/v1/audio/transcriptions',
    host: 'api.openai.com',
    loopback: false,
  })
  assert.equal(
    resolveTranscriptionEndpoint('http://localhost:8000/v1//').url,
    'http://localhost:8000/v1/audio/transcriptions',
  )
  assert.equal(
    resolveTranscriptionEndpoint('https://example.test/openai/v1/audio/transcriptions/').url,
    'https://example.test/openai/v1/audio/transcriptions',
  )
  assert.equal(
    resolveDashScopeEndpoint('https://dashscope.aliyuncs.com/api/v1').url,
    'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
  )
  assert.equal(
    resolveDashScopeEndpoint('https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation/').url,
    'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
  )
  assert.equal(resolveTranscriptionEndpoint('http://127.0.0.1:9000').loopback, true)
  for (const invalid of ['', 'ftp://example.test/v1', 'https://user:pass@example.test/v1',
    'https://example.test/v1?api-version=1', 'https://example.test/v1#x', 'not a url']) {
    assert.throws(() => resolveTranscriptionEndpoint(invalid), JSON.stringify(invalid))
    assert.throws(() => resolveDashScopeEndpoint(invalid), JSON.stringify(invalid))
  }
})

test('providers resolve protocol defaults and select only the configured API key mode', () => {
  assert.deepEqual(resolveProviderOptions({ protocol: 'dashscope' }), {
    protocol: 'dashscope',
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    model: 'qwen3-asr-flash',
    apiKeyMode: 'env',
    apiKey: '',
    apiKeyEnv: 'DASHSCOPE_API_KEY',
  })
  assert.deepEqual(resolveProviderOptions({
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:9000/v1',
    model: 'custom-whisper',
    apiKeyMode: 'value',
    apiKey: ' sk-direct ',
    apiKeyEnv: 'IGNORED_ENV',
  }), {
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:9000/v1',
    model: 'custom-whisper',
    apiKeyMode: 'value',
    apiKey: ' sk-direct ',
    apiKeyEnv: 'IGNORED_ENV',
  })
  assert.deepEqual(core.PROVIDER_DEFAULTS, PROVIDER_DEFAULTS)

  assert.equal(resolveProviderApiKey({
    protocol: 'openai', apiKeyMode: 'value', apiKey: '  sk-direct  ', apiKeyEnv: 'CUSTOM_KEY',
  }, { CUSTOM_KEY: 'sk-env' }), 'sk-direct')
  assert.equal(resolveProviderApiKey({
    protocol: 'openai', apiKeyMode: 'value', apiKey: '', apiKeyEnv: 'CUSTOM_KEY',
  }, { CUSTOM_KEY: 'sk-env' }), undefined)
  assert.equal(resolveProviderApiKey({
    protocol: 'openai', apiKeyMode: 'value', apiKey: 'Bearer sk-direct',
  }, {}), 'sk-direct')
  assert.equal(resolveProviderApiKey({
    protocol: 'openai', apiKeyMode: 'env', apiKey: 'sk-ignored', apiKeyEnv: 'CUSTOM_KEY',
  }, { CUSTOM_KEY: 'sk-env' }), 'sk-env')
  assert.equal(resolveProviderApiKey({
    protocol: 'dashscope', apiKeyMode: 'env',
  }, { DASHSCOPE_API_KEY: 'sk-default' }), 'sk-default')
  assert.equal(resolveProviderApiKey({ protocol: 'openai', apiKeyMode: 'env' }, {}), undefined)
})

test('HTTP errors map to speech failure classes', () => {
  assert.equal(classifyHttpError(401, '{"error":{"code":"invalid_api_key","message":"bad key"}}').code, 'api-key-invalid')
  assert.equal(classifyHttpError(401, '{"code":"InvalidApiKey","message":"bad key"}', 'dashscope').code, 'api-key-invalid')
  assert.equal(classifyHttpError(402, '').code, 'quota-exceeded')
  assert.equal(classifyHttpError(400, '{"code":"Arrearage","message":"account overdue"}', 'dashscope').code, 'quota-exceeded')
  assert.equal(classifyHttpError(429, '{"code":"Throttling","message":"too many requests"}', 'dashscope').code, 'rate-limited')
  assert.equal(classifyHttpError(429, '{"error":{"code":"insufficient_quota","message":"quota"}}').code, 'quota-exceeded')
  assert.equal(classifyHttpError(404, '{"error":{"code":"model_not_found"}}').code, 'service-unavailable')
  assert.equal(classifyHttpError(400, '{"error":{"message":"unsupported audio format"}}').code, 'invalid-audio')
  assert.equal(classifyHttpError(403, '{"error":{"message":"region not supported"}}').code, 'service-unavailable')
  assert.equal(classifyHttpError(500, 'oops').code, 'service-error')
  assert.match(classifyHttpError(401, '', 'dashscope').message, /DashScope/)
})

test('multipart bodies include text fields and the WAV file', () => {
  const wave = makeWave(4)
  const form = multipartBody([['model', 'whisper-1'], ['language', 'zh']], {
    data: wave,
    filename: 'recording.wav',
    contentType: 'audio/wav',
  })
  assert.match(form.contentType, /^multipart\/form-data; boundary=/)
  const boundary = form.contentType.split('boundary=')[1]
  const text = form.body.toString('latin1')
  assert.ok(text.includes(`--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-1\r\n`))
  assert.ok(text.includes(`--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\nzh\r\n`))
  assert.ok(text.includes('name="file"; filename="recording.wav"\r\nContent-Type: audio/wav\r\n\r\n'))
  assert.ok(text.endsWith(`\r\n--${boundary}--\r\n`))
})

test('OpenAI-compatible providers post multipart audio with the selected key mode', async () => {
  const requests = []
  await withServer(async (request, response) => {
    const body = await readRequest(request)
    requests.push({ url: request.url, headers: request.headers, body })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ text: '你好，世界' }))
  }, async (origin) => {
    const audio = makeWave()
    const direct = await transcribeProvider({
      protocol: 'openai',
      baseUrl: `${origin}/v1`,
      model: 'custom-whisper',
      apiKeyMode: 'value',
      apiKey: 'sk-direct',
      apiKeyEnv: 'CUSTOM_KEY',
    }, { audio, language: 'auto' }, new AbortController().signal, {
      env: { CUSTOM_KEY: 'sk-env' },
      timeoutMs: 5_000,
    })
    assert.equal(direct.text, '你好，世界')
    assert.equal(direct.audioSeconds, 0.1)
    assert.equal(typeof direct.inferenceSeconds, 'number')

    const fromEnv = await transcribeProvider({
      protocol: 'openai',
      baseUrl: `${origin}/v1`,
      model: 'custom-whisper',
      apiKeyMode: 'env',
      apiKey: 'sk-ignored',
      apiKeyEnv: 'CUSTOM_KEY',
    }, { audio, language: 'zh' }, new AbortController().signal, {
      env: { CUSTOM_KEY: 'sk-env' },
      timeoutMs: 5_000,
    })
    assert.equal(fromEnv.text, '你好，世界')

    const anonymous = await transcribeOpenAICompatible({
      baseUrl: `${origin}/v1`,
      model: 'custom-whisper',
      apiKeyMode: 'env',
      apiKeyEnv: 'MISSING',
      env: {},
      timeoutMs: 5_000,
    }, { audio, language: 'auto' }, new AbortController().signal)
    assert.equal(anonymous.text, '你好，世界')
  })
  assert.equal(requests[0].url, '/v1/audio/transcriptions')
  assert.equal(requests[0].headers.authorization, 'Bearer sk-direct')
  assert.equal(requests[1].headers.authorization, 'Bearer sk-env')
  assert.equal(requests[2].headers.authorization, undefined)
  const bodyText = requests[0].body.toString('latin1')
  assert.ok(bodyText.includes('name="model"\r\n\r\ncustom-whisper\r\n'))
  assert.ok(bodyText.includes('name="file"; filename="recording.wav"'))
  assert.ok(!bodyText.includes('name="language"'))
  assert.ok(requests[1].body.toString('latin1').includes('name="language"\r\n\r\nzh\r\n'))
})

test('DashScope providers post JSON audio and parse multimodal-generation responses', async () => {
  const requests = []
  await withServer(async (request, response) => {
    const body = await readRequest(request)
    requests.push({ url: request.url, headers: request.headers, body })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({
      output: { choices: [{ message: { content: '你好，世界' } }] },
    }))
  }, async (origin) => {
    const audio = makeWave()
    const direct = await transcribeProvider({
      protocol: 'dashscope',
      baseUrl: `${origin}/api/v1`,
      model: 'qwen3-asr-flash',
      apiKeyMode: 'value',
      apiKey: 'sk-dash',
    }, { audio, language: 'auto' }, new AbortController().signal, { timeoutMs: 5_000 })
    assert.equal(direct.text, '你好，世界')
    assert.equal(direct.audioSeconds, 0.1)

    const fromEnv = await transcribeProvider({
      protocol: 'dashscope',
      baseUrl: `${origin}/api/v1`,
      model: 'qwen3-asr-flash',
      apiKeyMode: 'env',
      apiKey: 'sk-ignored',
      apiKeyEnv: 'DASHSCOPE_KEY',
    }, { audio, language: 'auto' }, new AbortController().signal, {
      env: { DASHSCOPE_KEY: 'sk-dash-env' },
      timeoutMs: 5_000,
    })
    assert.equal(fromEnv.text, '你好，世界')
  })
  assert.equal(requests[0].url, '/api/v1/services/aigc/multimodal-generation/generation')
  assert.equal(requests[0].headers.authorization, 'Bearer sk-dash')
  assert.equal(requests[1].headers.authorization, 'Bearer sk-dash-env')
  assert.match(requests[0].headers['content-type'], /^application\/json/)
  const payload = JSON.parse(requests[0].body.toString('utf8'))
  assert.equal(payload.model, 'qwen3-asr-flash')
  assert.equal(payload.input.messages[0].role, 'user')
  assert.match(payload.input.messages[0].content[0].audio, /^data:audio\/wav;base64,/)
  assert.equal(payload.parameters.asr_options.enable_itn, true)
})

test('Qwen-Audio-ASR models use input_audio messages and parse output.text', async () => {
  let captured = null
  await withServer(async (request, response) => {
    const body = await readRequest(request)
    captured = { url: request.url, headers: request.headers, body }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({
      output: {
        text: '音频模型识别结果',
        sentence: { sentence_id: 1, text: '音频模型识别结果', sentence_end: true },
      },
      usage: { duration: 1, input_tokens: 10, output_tokens: 6, total_tokens: 16 },
    }))
  }, async (origin) => {
    const audio = makeWave()
    const result = await transcribeProvider({
      protocol: 'dashscope',
      baseUrl: `${origin}/api/v1`,
      model: 'qwen-audio-3.1-asr-flash',
      apiKeyMode: 'value',
      apiKey: 'sk-qwen',
    }, { audio, language: 'zh' }, new AbortController().signal, { timeoutMs: 5_000 })
    assert.equal(result.text, '音频模型识别结果')
    assert.equal(result.audioSeconds, 0.1)
  })
  assert.equal(captured.url, '/api/v1/services/aigc/multimodal-generation/generation')
  assert.equal(captured.headers.authorization, 'Bearer sk-qwen')
  assert.equal(captured.headers['x-dashscope-sse'], 'disable')
  assert.match(captured.headers['content-type'], /^application\/json/)
  const payload = JSON.parse(captured.body.toString('utf8'))
  assert.equal(payload.model, 'qwen-audio-3.1-asr-flash')
  assert.equal(payload.input.messages[0].role, 'user')
  assert.equal(payload.input.messages[0].content[0].type, 'input_audio')
  assert.match(payload.input.messages[0].content[0].input_audio.data, /^data:audio\/wav;base64,/)
  assert.deepEqual(payload.parameters, {
    format: 'wav',
    sample_rate: '16000',
    language_hints: ['zh'],
  })
})

test('transcription classifies server failures, timeouts, cancellation, and invalid audio', async () => {
  const audio = makeWave()
  await withServer(async (request, response) => {
    await readRequest(request)
    response.writeHead(401, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: { code: 'invalid_api_key', message: 'bad key' } }))
  }, async (origin) => {
    await assert.rejects(
      transcribeOpenAICompatible({
        baseUrl: `${origin}/v1`, apiKeyMode: 'value', apiKey: 'bad',
      }, { audio }, new AbortController().signal),
      (error) => error.code === 'api-key-invalid',
    )
  })

  await withServer(async (request, response) => {
    await readRequest(request)
    response.writeHead(401, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ code: 'InvalidApiKey', message: 'bad key' }))
  }, async (origin) => {
    await assert.rejects(
      transcribeProvider({
        protocol: 'dashscope', baseUrl: `${origin}/api/v1`, apiKeyMode: 'value', apiKey: 'bad',
      }, { audio }, new AbortController().signal),
      (error) => error.code === 'api-key-invalid',
    )
  })

  await withServer((request) => { request.resume() }, async (origin) => {
    await assert.rejects(
      transcribeOpenAICompatible({
        baseUrl: `${origin}/v1`, apiKeyMode: 'env', apiKeyEnv: 'MISSING', timeoutMs: 30,
      }, { audio }, new AbortController().signal),
      (error) => error.code === 'timeout',
    )
    const controller = new AbortController()
    const pending = transcribeOpenAICompatible({
      baseUrl: `${origin}/v1`, apiKeyMode: 'env', apiKeyEnv: 'MISSING', timeoutMs: 5_000,
    }, { audio }, controller.signal)
    controller.abort(new Error('cancelled by test'))
    await assert.rejects(pending, /cancelled by test/)
  })

  await assert.rejects(
    transcribeProvider({
      protocol: 'openai', baseUrl: 'https://api.openai.com/v1', apiKeyMode: 'env',
    }, { audio: new Uint8Array([1, 2, 3]) }, new AbortController().signal),
    (error) => error.code === 'invalid-audio',
  )
  await assert.rejects(
    transcribeProvider({
      protocol: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com/api/v1', apiKeyMode: 'env',
    }, { audio: new Uint8Array(0) }, new AbortController().signal),
    (error) => error.code === 'invalid-audio',
  )
})

test('Config keeps retry defaults and exposes custom providers as a volatile secret-bearing array', () => {
  const empty = Config({})
  assert.deepEqual(empty.customProviders.get(), [])
  assert.equal(empty.retryMax.get(), core.CONFIG_DEFAULTS.retryMax)
  assert.equal(empty.retryInitialDelayMs.get(), core.CONFIG_DEFAULTS.retryInitialDelayMs)
  assert.equal(empty.retryBackoffFactor.get(), core.CONFIG_DEFAULTS.retryBackoffFactor)
  assert.equal(empty.retryMaxDelayMs.get(), core.CONFIG_DEFAULTS.retryMaxDelayMs)
  assert.equal(empty.retryJitterRatio.get(), core.CONFIG_DEFAULTS.retryJitterRatio)
  assert.equal(Config.dict.customProviders.meta.volatile, true)
  assert.equal(Config.dict.customProviders.inner.dict.apiKey.meta.role, 'secret')
  for (const field of [
    'retryMax', 'retryInitialDelayMs', 'retryBackoffFactor', 'retryMaxDelayMs', 'retryJitterRatio',
  ]) {
    assert.equal(Config.dict[field].meta.volatile, true, `${field} must be volatile`)
  }

  const config = Config({
    customProviders: [
      { id: 've-one', name: 'One', protocol: 'openai', apiKeyMode: 'value', apiKey: 'sk-one' },
      { id: 've-two', name: 'Two', protocol: 'dashscope' },
    ],
  })
  assert.deepEqual(config.customProviders.get(), [
    {
      id: 've-one', name: 'One', protocol: 'openai', baseUrl: '', model: '',
      apiKeyMode: 'value', apiKeyEnv: '', apiKey: 'sk-one',
    },
    {
      id: 've-two', name: 'Two', protocol: 'dashscope', baseUrl: '', model: '',
      apiKeyMode: 'env', apiKeyEnv: '',
    },
  ])
})

test('legacy profile fields remain accepted while custom providers stay empty', () => {
  const config = Config({
    baseUrl: 'http://127.0.0.1:9000/v1',
    apiKey: 'sk-saved',
    autoUpdateEnabled: true,
    contextTerms: ['legacy'],
    autoUpdateModel: 'legacy-model',
  })
  assert.deepEqual(config.customProviders.get(), [])
  assert.equal(config.retryMax.get(), core.CONFIG_DEFAULTS.retryMax)
})

test('Host apply registers, renames, removes, and cleans up custom providers live', async () => {
  const registered = new Map()
  const disposed = []
  let listener = null
  let cleanup = null
  const ctx = {
    effect(callback) {
      cleanup = callback()
    },
    on(event, callback) {
      if (event === 'loader/volatile-update') listener = callback
      return () => { listener = null }
    },
    speechToText: {
      register(provider) {
        registered.set(provider.info.id, provider)
        return async () => {
          disposed.push(provider.info.id)
          if (registered.get(provider.info.id) === provider) registered.delete(provider.info.id)
        }
      },
    },
  }
  let current = [
    { id: 've-alpha', name: 'Alpha', protocol: 'openai', apiKeyMode: 'env' },
    { id: 've-beta', name: 'Beta', protocol: 'dashscope', apiKeyMode: 'value', apiKey: 'sk-beta' },
  ]
  const config = { customProviders: { get: () => current } }
  apply(ctx, config)
  await settle()

  assert.deepEqual([...registered.keys()].sort(), ['ve-alpha', 've-beta'])
  assert.equal(registered.get('ve-alpha').info.name, 'Alpha')
  assert.equal(registered.get('ve-alpha').info.location, 'cloud')
  assert.deepEqual(registered.get('ve-alpha').info.languages, ['auto'])
  assert.equal('preparation' in registered.get('ve-alpha'), false)
  assert.equal(typeof registered.get('ve-alpha').transcribe, 'function')

  current = [...current, { id: 've-gamma', name: 'Gamma', protocol: 'openai' }]
  listener([])
  await settle()
  assert.deepEqual([...registered.keys()].sort(), ['ve-alpha', 've-beta', 've-gamma'])

  current = [
    { id: 've-beta', name: 'Beta 2', protocol: 'dashscope', apiKeyMode: 'value', apiKey: 'sk-beta' },
    current[2],
  ]
  listener([])
  await settle()
  assert.deepEqual([...registered.keys()].sort(), ['ve-beta', 've-gamma'])
  assert.equal(registered.get('ve-beta').info.name, 'Beta 2')
  assert.ok(disposed.includes('ve-alpha'))

  current = [{ id: 've-gamma', name: 'Gamma', protocol: 'openai' }]
  listener([])
  await settle()
  assert.deepEqual([...registered.keys()], ['ve-gamma'])
  assert.ok(disposed.includes('ve-beta'))

  await cleanup()
  assert.equal(registered.size, 0)
  assert.ok(disposed.includes('ve-gamma'))
})

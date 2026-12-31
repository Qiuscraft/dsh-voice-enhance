import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const clientPath = path.join(root, 'lib', 'client.js')

function loadPlugin() {
  const code = fs.readFileSync(clientPath, 'utf8')
  const loaded = []
  const fakeWindow = {
    __ModuleLoader__: {
      load(registration) { loaded.push(registration) },
    },
  }
  new Function('window', code)(fakeWindow)
  assert.equal(loaded.length, 1)
  assert.equal(loaded[0].id, 'dsh-voice-enhance')
  const requires = []
  const fakeReact = {
    createElement() { return null },
    useState(initial) { return [initial, () => {}] },
    useEffect() {},
    useLayoutEffect() {},
    useRef(initial) { return { current: initial } },
  }
  const plugin = loaded[0].factory((id) => {
    requires.push(id)
    if (id !== 'react') throw new Error(`unexpected require: ${id}`)
    return fakeReact
  })
  return { plugin, requires, code }
}

function makeHarness() {
  const state = {
    registrations: [],
    locales: [],
    disposers: [],
    injected: [],
    opened: [],
    remoteMountCalls: 0,
    registerOutsideInject: 0,
    activeInjectDepth: 0,
    streamOptions: null,
    configFormRequests: [],
    configureCalls: [],
  }

  function effect(callback) {
    const disposer = callback()
    if (typeof disposer === 'function') state.disposers.push(disposer)
  }

  function makeSlots() {
    return {
      inject(name, callback) {
        state.injected.push(name)
        state.activeInjectDepth += 1
        let disposer
        try {
          disposer = callback()
        } finally {
          state.activeInjectDepth -= 1
        }
        return disposer
      },
      register(options, component) {
        if (state.activeInjectDepth === 0) state.registerOutsideInject += 1
        state.registrations.push({ options, component })
        return () => {}
      },
    }
  }

  const nav = {
    openBundle(id) { state.opened.push(id) },
  }

  const fakeRemote = {
    $mount() { state.remoteMountCalls += 1; throw new Error('plugin must not mount speech Remote') },
    $stream(options) {
      state.streamOptions = options
      return {
        async *[Symbol.asyncIterator]() {},
        async dispose() {},
      }
    },
    speech: {
      follow() { throw new Error('follow must only be opened through $stream') },
      async transcribe() { throw new Error('transcribe must not run during registration') },
      async configure(patch) {
        state.configureCalls.push(patch)
        return { ok: true }
      },
    },
  }

  function makeScope(withRemote) {
    const scope = {
      effect,
      slots: makeSlots(),
    }
    if (withRemote) scope.remote = fakeRemote
    return scope
  }

  const ctx = {
    effect,
    configForms: {
      get(entryId) {
        state.configFormRequests.push(entryId)
        return { getSnapshot() { return {} }, subscribe() { return () => {} } }
      },
    },
    locale: {
      register(ns, locale, dict) {
        state.locales.push({ ns, locale, dict })
        return () => {}
      },
    },
    get(name) {
      if (name === 'pluginNavigation') return nav
      return undefined
    },
    inject(services, callback) {
      if (services.includes('remote.speech')) {
        return Promise.resolve(callback(makeScope(true)))
      }
      if (services.includes('pluginNavigation')) {
        callback(makeScope(false))
        return Promise.resolve()
      }
      return Promise.resolve()
    },
  }
  return { ctx, state }
}

test('production bundle only requires react and contains no vocabulary, auto-update, or settings UI', () => {
  const { code, requires } = loadPlugin()
  assert.deepEqual(requires, ['react'])
  assert.equal(code.includes('__voiceEnhanceTest'), false)
  assert.equal(code.includes('ttlMs'), false)
  assert.equal(/^\s*import\s/m.test(code), false)
  assert.equal(/\brequire\s*\(\s*['"]@deepseek-ai\//.test(code), false)
  assert.equal(code.includes('VOICE_CLOUD_PAID_OK'), false)

  for (const token of [
    'contextTerms',
    'MAX_CONTEXT_CHARS',
    'autoUpdate',
    'plugins.detail.section',
    'plugins.row.config',
    'ConnectionSettingsPanel',
    'data-voice-enhance-connection',
    'auto-update-model',
    'data-voice-enhance-auto-update',
    'terms.liveHint',
    'fallbackRetry',
  ]) {
    assert.equal(code.includes(token), false, `removed feature token leaked: ${token}`)
  }

  // Retry, recording-send, background delivery, and same-recording retry remain.
  assert.equal(code.includes('scheduleAutoRetry'), true)
  assert.equal(code.includes('const AUTO_RETRY_MAX = 5'), false)
  assert.equal(code.includes('AUTO_RETRY_DELAY_MS'), false)
  assert.equal(code.includes('normalizeRetrySettings'), true)
  assert.equal(code.includes('retryDelayMs'), true)
  assert.equal(code.includes('backgroundActionFor'), true)
  assert.equal(code.includes("action === 'keep-transcribing'"), true)
  assert.equal(code.includes("action === 'finish-recording'"), true)
  assert.equal(code.includes('queueBackgroundText(rec.sessionId, text)'), true)
  assert.equal(code.includes('registerBackgroundDeliverer'), true)
  assert.equal(code.includes('pendingBackgroundText'), true)
  assert.equal(code.includes("rec.phase === 'transcribing' && rec.retainRef"), false)
  assert.equal(code.includes("rec.phase === 'recording') cancelCurrent()"), false)
  assert.equal(code.includes("rec.phase === 'recording') void finishRecording(rec)"), true)
  assert.equal(code.includes('data-voice-enhance-recording-send'), true)
  assert.equal(code.includes('data-voice-enhance-send-overlay'), true)
  assert.equal(code.includes('recordingSendClick'), true)
  assert.equal(code.includes('findOfficialSendButton'), true)
  assert.equal(code.includes('findOfficialStopButton'), true)
  assert.equal(code.includes('findOfficialRecordingSendTarget'), true)
  assert.equal(code.includes('OFFICIAL_STOP_LABELS'), true)
  assert.equal(code.includes('data-voice-enhance-send-kind'), true)
  assert.equal(code.includes('停止生成'), true)
  assert.equal(code.includes('dsh-ve-action--outline'), true)
  assert.equal(code.includes('submitSessionMessage'), true)
  assert.equal(code.includes('retainSession'), true)
  assert.equal(code.includes('detached'), true)
  assert.equal(code.includes('rec.inputActions.insertText('), true)
  // Historical auto-send settings and old gates stay absent.
  assert.equal(code.includes('submitAutoSend'), false)
  assert.equal(code.includes('autoSendGate'), false)
  assert.equal(code.includes('dsh-voice-enhance.settings.v1'), false)

  // The plugin page exposes its own configuration and provider selection.
  assert.equal(code.includes("'plugins.bundle.config'"), true)
  assert.equal(code.includes("key: BUNDLE_ID"), true)
  assert.equal(code.includes('data-voice-enhance-config'), true)
  assert.equal(code.includes("'data-voice-enhance-section': 'providers'"), true)
  assert.equal(code.includes("'data-testid': 'config-save'"), true)
  assert.equal(code.includes("'data-testid': 'config-' + field.key"), true)
  assert.equal(code.includes("'data-testid': 'retry-summary'"), true)
  assert.equal(code.includes("'data-testid': 'provider-select'"), true)
  assert.equal(code.includes("'data-testid': 'provider-add'"), true)
  assert.equal(code.includes("'data-testid': 'provider-edit'"), true)
  assert.equal(code.includes("'data-testid': 'provider-delete'"), true)
  assert.equal(code.includes("'data-testid': 'provider-form-save'"), true)
  assert.equal(code.includes("'data-testid': 'provider-form-protocol'"), true)
  assert.equal(code.includes("'data-testid': 'provider-form-apiKeyMode'"), true)
  assert.equal(code.includes("'data-testid': 'provider-check'"), true)
  assert.equal(code.includes("'data-testid': 'provider-check-result'"), true)
  assert.equal(code.includes('buildNewProviderEntry'), true)
  assert.equal(code.includes('buildProviderUpdateOps'), true)
  assert.equal(code.includes('validateProviderDraft'), true)
  assert.equal(code.includes('customProviders'), true)
  assert.equal(code.includes('probeAudioBase64'), true)
  assert.equal(code.includes('retryJitterRatio'), true)
  assert.equal(code.includes('retryingAttempt'), true)
  assert.equal(code.includes('setRetryInfo'), true)
  assert.equal(code.includes('extractFailureDetail'), true)
  assert.equal(code.includes('isNoSpeechProbeFailure'), true)
  assert.equal(code.includes("'data-testid': 'voice-error-detail'"), true)
  assert.equal(code.includes("'data-voice-enhance-retrying'"), true)
  assert.equal(code.includes('openai-compatible-asr'), false, 'no fixed OpenAI-compatible provider id')
  assert.equal(code.includes("'config.section.connection'"), false)
  assert.equal(code.includes('configureProvider'), true)
  assert.equal(code.includes('settings.section'), false)
})

test('plugin apply registers the activity shadow and the plugin-page configuration through slots.inject', async () => {
  const { plugin } = loadPlugin()
  assert.deepEqual(plugin.inject, ['remote', 'slots', 'locale', 'sessions', 'configForms'])
  const { ctx, state } = makeHarness()
  await plugin.apply(ctx)

  assert.equal(state.remoteMountCalls, 0, 'plugin must not mount the speech Remote')
  assert.equal(state.registerOutsideInject, 0, 'every register call must happen inside slots.inject')
  assert.deepEqual(state.injected, ['conversation.input.activity', 'plugins.bundle.config'])
  assert.equal(state.registrations.length, 2)
  assert.deepEqual(state.configFormRequests, ['voice-enhance'])
  assert.deepEqual(state.configureCalls, [], 'registration must not change the selected provider')

  const [activity, configCard] = state.registrations
  assert.equal(activity.options.name, 'conversation.input.activity')
  assert.equal(activity.options.priority, -1)
  assert.equal(activity.options.locale, 'voiceEnhance')
  assert.equal(typeof activity.component, 'function')
  assert.equal('inject' in activity.options, false, 'registration must not rely on a synchronous inject face')
  assert.equal(configCard.options.name, 'plugins.bundle.config')
  assert.equal(configCard.options.key, 'dsh-voice-enhance')
  assert.equal(configCard.options.locale, 'voiceEnhance')
  assert.equal(typeof configCard.component, 'function')

  assert.deepEqual(state.locales.map((entry) => entry.locale).sort(), ['en', 'zh'])
  const zh = state.locales.find((entry) => entry.locale === 'zh')
  const en = state.locales.find((entry) => entry.locale === 'en')
  assert.deepEqual(Object.keys(zh.dict).sort(), Object.keys(en.dict).sort())
  assert.equal(zh.ns, 'voiceEnhance')
  for (const key of ['start', 'openSettings', 'stop', 'recordingSend', 'retryTranscribe', 'retrying', 'retryingAttempt',
    'rerecord', 'expired', 'settingsUnavailable', 'failure.generic',
    'providers.heading', 'providers.add', 'providers.edit', 'providers.delete',
    'providers.protocolOpenAI', 'providers.protocolDashScope',
    'providers.keyModeEnv', 'providers.keyModeValue', 'providers.apiKey',
    'providers.check', 'providers.checkOk', 'providers.checkOkNoSpeech', 'providers.checkHint',
    'config.retryJitter', 'config.retryInvalidJitter',
    'config.retrySummary', 'provider.heading',
    'provider.selectLabel', 'config.apiKeyEnv', 'config.invalidUrl']) {
    assert.ok(zh.dict[key], `missing zh key ${key}`)
    assert.ok(en.dict[key], `missing en key ${key}`)
  }
  for (const key of ['qwenFailure.apiKeyInvalid', 'terms.heading', 'auto.heading', 'billing.qwen', 'fallbackRetry']) {
    assert.equal(key in zh.dict, false, `removed key still present: ${key}`)
    assert.equal(key in en.dict, false, `removed key still present: ${key}`)
  }

  assert.ok(state.streamOptions, 'readiness must subscribe through remote.$stream')
  assert.equal(state.streamOptions.name, 'Voice enhance readiness')
  assert.equal(state.streamOptions.ended().code, 'gateway/carrier-lost')

  assert.ok(state.disposers.length >= 2)
  for (const dispose of state.disposers) dispose()
})

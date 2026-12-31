window.__ModuleLoader__.load({
  id: 'dsh-voice-enhance',
  factory(require) {
    'use strict';

    // The test build keeps a read-only probe and an injectable TTL. The
    // production build strips every block between the TEST markers and the TTL
    // override marker, so no probe or global TTL reader ships.
    const TEST_BUILD = /*__TEST_BUILD__*/ false;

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

    const core = createCore();

    const React = require('react');
    const h = React.createElement;
    const { useEffect, useLayoutEffect, useRef, useState } = React;

    const NS = 'voiceEnhance';
    const OFFICIAL_BUNDLE_ID = '@deepseek-ai/dsh-experimental-voice-input-bundle';
    const STYLE_ID = 'dsh-voice-enhance-style';
    const RETAIN_TTL_MS = core.RETAIN_TTL_MS;
    const BUNDLE_ID = 'dsh-voice-enhance';
    const CONFIG_NAMESPACE = 'voice-enhance';
    const CONFIG_DEFAULTS = core.CONFIG_DEFAULTS;
    const PROVIDER_DEFAULTS = core.PROVIDER_DEFAULTS;
    const PROVIDER_PROTOCOLS = ['openai', 'dashscope'];
    const RETRY_FIELDS = [
      {
        key: 'retryMax', label: 'config.retryMax', placeholder: String(CONFIG_DEFAULTS.retryMax),
        min: 0, max: 50, integer: true, errorKey: 'config.retryInvalidMax',
      },
      {
        key: 'retryInitialDelayMs', label: 'config.retryInitial', placeholder: String(CONFIG_DEFAULTS.retryInitialDelayMs),
        min: 0, max: 60000, integer: true, errorKey: 'config.retryInvalidInitial',
      },
      {
        key: 'retryMaxDelayMs', label: 'config.retryMaxDelay', placeholder: String(CONFIG_DEFAULTS.retryMaxDelayMs),
        min: 0, max: 300000, integer: true, errorKey: 'config.retryInvalidMaxDelay',
      },
      {
        key: 'retryBackoffFactor', label: 'config.retryFactor', placeholder: String(CONFIG_DEFAULTS.retryBackoffFactor),
        min: 1, max: 10, integer: false, errorKey: 'config.retryInvalidFactor',
      },
      {
        key: 'retryJitterRatio', label: 'config.retryJitter', placeholder: String(CONFIG_DEFAULTS.retryJitterRatio),
        min: 0, max: 1, integer: false, errorKey: 'config.retryInvalidJitter',
      },
    ];

    function now() {
      return typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    }

    function makeStore(initial) {
      let value = initial;
      const listeners = new Set();
      return {
        get() { return value; },
        set(next) {
          if (Object.is(next, value)) return;
          value = next;
          for (const listener of Array.from(listeners)) {
            try { listener(); } catch (error) { console.error('[voice-enhance] store listener failed', error); }
          }
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
      };
    }

    function useStoreValue(subscribe, getSnapshot) {
      if (typeof React.useSyncExternalStore === 'function') {
        return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
      }
      // Defensive fallback for a React build without useSyncExternalStore.
      const [value, setValue] = useState(getSnapshot);
      useEffect(() => {
        setValue(getSnapshot());
        return subscribe(() => setValue(getSnapshot()));
      }, [subscribe]);
      return value;
    }

    // ---- Locale dictionaries -------------------------------------------------
    const STRINGS = {
      zh: {
        start: '开始语音输入',
        openSettings: '打开语音输入设置',
        stop: '停止并识别',
        recordingSend: '停止录音，识别并发送',
        cancel: '取消并丢弃音频',
        insert: '插入',
        retryTranscribe: '重试识别',
        rerecord: '重新录音',
        transcribing: '识别中…',
        retrying: '正在重试…',
        retryingAttempt: '正在重试（{attempt}/{max}）…',
        transcribingCloud: '云端识别中…',
        transcribingLocal: '本地识别中…',
        recording: '正在录音',
        requesting: '正在打开麦克风…',
        'failure.signInRequired': '需要登录或配置语音识别凭据，请打开语音输入设置。',
        'failure.apiKeyInvalid': '语音识别凭据无效，请打开语音输入设置。',
        'failure.rateLimited': '识别请求过于频繁，请稍后再试。',
        'failure.quotaExceeded': '语音识别额度不足，请检查语音输入设置。',
        'failure.serviceUnavailable': '语音服务暂时不可用，请检查网络或语音输入设置。',
        'failure.invalidAudio': '这段录音无法识别，请重新录音。',
        'failure.timeout': '识别超时，请重试。',
        'failure.serviceError': '语音服务出错，请重试。',
        'failure.generic': '识别失败，请重试。',
        empty: '未识别到语音，请重试或重新录音。',
        conflict: '草稿已被修改，未能插入。',
        expired: '录音已过期，请重新录音。',
        tooLarge: '这段录音过长或过大，无法识别，请重新录音。',
        micPermission: '无法访问麦克风，请检查浏览器权限。',
        micUnavailable: '当前环境无法使用麦克风。',
        micMissing: '未找到可用的麦克风。',
        micInterrupted: '录音被中断，请重试。',
        micEmpty: '没有录到声音，请重试。',
        settingsUnavailable: '语音识别尚未就绪，请到 插件 → 语音输入 完成设置。',
        'config.baseUrl': '服务地址',
        'config.model': '模型',
        'config.apiKeyEnv': 'API Key 环境变量',
        'config.clearKey': '清除直填 Key',
        'config.clearKeyDone': '已清除直填 API Key。',
        'config.defaultsHint': '灰色占位符为默认值；填写后使用填写值，清空后保存恢复默认。',
        'config.save': '保存重试设置',
        'config.saving': '保存中…',
        'config.saved': '重试设置已保存。',
        'config.saveFailed': '保存重试设置失败，请检查填写内容或稍后重试。',
        'config.saveError': '保存失败：{message}',
        'config.loading': '正在读取配置…',
        'config.readonly': '当前配置为只读。',
        'config.invalidUrl': '服务地址需为 http(s) URL，且不能包含账号、查询参数或片段。',
        'config.invalidEnv': '环境变量名只能包含字母、数字和下划线，且不能以数字开头。',
        'config.retryHeading': '自动重试',
        'config.retryIntro': '识别失败或结果为空时，用同一段录音自动重试，等待时间按指数递增。',
        'config.retryMax': '最多重试次数',
        'config.retryInitial': '初始延迟（ms）',
        'config.retryFactor': '退避倍率',
        'config.retryMaxDelay': '最大延迟（ms）',
        'config.retryJitter': '抖动比例',
        'config.retrySummary': '当前：最多重试 {max} 次；初始延迟 {initial} ms，倍率 ×{factor}，最大延迟 {maxDelay} ms，抖动 ±{jitterPct}%。',
        'config.retryInvalidMax': '重试次数需为 0–50 的整数。',
        'config.retryInvalidInitial': '初始延迟需为 0–60000 的整数。',
        'config.retryInvalidFactor': '退避倍率需为 1–10 的数字。',
        'config.retryInvalidMaxDelay': '最大延迟需为 0–300000 的整数。',
        'config.retryInvalidJitter': '抖动比例需为 0–1 的数字。',
        'providers.heading': '自定义识别提供商',
        'providers.intro': '按需新增识别服务。协议可选 OpenAI 兼容或 DashScope；API Key 可选环境变量或直接填写。',
        'providers.empty': '尚未添加自定义提供商。',
        'providers.add': '新增提供商',
        'providers.newHeading': '新增提供商',
        'providers.editHeading': '编辑提供商',
        'providers.name': '名称',
        'providers.namePlaceholder': '例如：OpenAI 语音识别',
        'providers.protocol': '协议',
        'providers.protocolOpenAI': 'OpenAI 兼容',
        'providers.protocolDashScope': 'DashScope',
        'providers.keyMode': 'API Key 模式',
        'providers.keyModeEnv': '从环境变量读取',
        'providers.keyModeValue': '直接填写值',
        'providers.keyEnvHint': '从服务端进程环境变量读取；未设置时请求不携带 Authorization 请求头。',
        'providers.keyValueHint': '直接填写的值会写入当前配置且在界面不回显；编辑时留空表示保持已保存的 Key。',
        'providers.apiKey': 'API Key',
        'providers.apiKeyPlaceholder': '输入 API Key（保存后不回显）',
        'providers.keyEnvSummary': 'API Key：环境变量 {name}',
        'providers.keyValueSummary': 'API Key：直接填写',
        'providers.edit': '编辑',
        'providers.delete': '删除',
        'providers.confirmDelete': '确认删除 {name}？',
        'providers.confirm': '确认删除',
        'providers.cancel': '取消',
        'providers.save': '保存',
        'providers.added': '提供商已添加。',
        'providers.updated': '提供商已保存。',
        'providers.deleted': '提供商已删除。',
        'providers.saveFailed': '保存提供商失败，请检查填写内容或稍后重试。',
        'providers.deleteFailed': '删除提供商失败，请稍后重试。',
        'providers.saveError': '保存失败：{message}',
        'providers.nameRequired': '请填写提供商名称。',
        'providers.nameDuplicate': '已存在同名提供商。',
        'providers.check': '检查连通性',
        'providers.checking': '检查中…',
        'providers.checkOk': '连通性正常',
        'providers.checkOkNoSpeech': '连通性正常（测试音频未识别到文字）',
        'providers.checkFail': '连通性失败：{reason}',
        'providers.checkReasonAuth': 'API Key 无效',
        'providers.checkReasonQuota': '额度不足',
        'providers.checkReasonRate': '请求过于频繁',
        'providers.checkReasonTimeout': '请求超时',
        'providers.checkReasonNetwork': '无法连接服务',
        'providers.checkReasonAudio': '服务可达，但测试音频被拒绝（请检查模型名）',
        'providers.checkReasonGeneric': '服务返回错误',
        'providers.checkHint': '检查会使用已保存的配置发送约 1 秒测试音频，可能产生少量费用。',
        'provider.heading': '识别服务',
        'provider.intro': '选择语音识别使用的识别器。自定义识别需先在下方配置，再在这里选择。',
        'provider.selectLabel': '识别器',
        'provider.auto': '自动（按语音输入设置）',
        'provider.current': '当前使用：{name}',
        'provider.autoCurrent': '当前使用：自动（{name}）',
        'provider.switching': '正在切换…',
        'provider.switchFailed': '切换失败：{message}',
        'provider.unavailable': '语音服务暂不可用。',
        'provider.loading': '正在读取识别器…',
        'provider.missing': '不可用的识别器（{id}）',
        'provider.openOfficial': '打开语音输入设置',
        'provider.customHint': '自定义识别不会加入自动顺序，需要在这里显式选择。',
        'provider.readinessFailed': '准备失败：{message}',
        'config.footer': '直填 API Key 仅保存在当前配置中，界面不回显；音频经语音服务交给所选识别器处理。',
      },
      en: {
        start: 'Start voice input',
        openSettings: 'Open voice input settings',
        stop: 'Stop and transcribe',
        recordingSend: 'Stop recording, transcribe, and send',
        cancel: 'Cancel and discard audio',
        insert: 'Insert',
        retryTranscribe: 'Retry recognition',
        rerecord: 'Record again',
        transcribing: 'Transcribing…',
        retrying: 'Retrying…',
        retryingAttempt: 'Retrying ({attempt}/{max})…',
        transcribingCloud: 'Transcribing in the cloud…',
        transcribingLocal: 'Transcribing locally…',
        recording: 'Recording',
        requesting: 'Opening microphone…',
        'failure.signInRequired': 'Sign in or configure a speech credential, then open voice input settings.',
        'failure.apiKeyInvalid': 'The speech credential was rejected. Open voice input settings.',
        'failure.rateLimited': 'The speech service is busy. Please try again shortly.',
        'failure.quotaExceeded': 'The speech quota is exhausted. Check voice input settings.',
        'failure.serviceUnavailable': 'The speech service is unavailable. Check the network or voice input settings.',
        'failure.invalidAudio': 'This recording cannot be recognized. Record again.',
        'failure.timeout': 'Recognition timed out. Please retry.',
        'failure.serviceError': 'The speech service failed. Please retry.',
        'failure.generic': 'Recognition failed. Please retry.',
        empty: 'No speech was recognized. Retry or record again.',
        conflict: 'The draft changed, so the transcript was not inserted.',
        expired: 'The recording expired. Record again.',
        tooLarge: 'The recording is too long or too large. Record again.',
        micPermission: 'Microphone access was denied. Check the browser permission.',
        micUnavailable: 'The microphone is unavailable in this environment.',
        micMissing: 'No usable microphone was found.',
        micInterrupted: 'Recording was interrupted. Please retry.',
        micEmpty: 'No audio was captured. Please retry.',
        settingsUnavailable: 'Voice recognition is not ready. Open Plugins → Voice input to finish setup.',
        'config.baseUrl': 'Service URL',
        'config.model': 'Model',
        'config.apiKeyEnv': 'API key environment variable',
        'config.clearKey': 'Clear direct key',
        'config.clearKeyDone': 'Direct API key cleared.',
        'config.defaultsHint': 'Gray placeholders are defaults. Typed values override them; clear and save to restore the default.',
        'config.save': 'Save retry settings',
        'config.saving': 'Saving…',
        'config.saved': 'Retry settings saved.',
        'config.saveFailed': 'Could not save retry settings. Check the fields and try again.',
        'config.saveError': 'Save failed: {message}',
        'config.loading': 'Loading configuration…',
        'config.readonly': 'This configuration is read-only.',
        'config.invalidUrl': 'Use an http(s) URL without credentials, a query, or a fragment.',
        'config.invalidEnv': 'The environment variable name may contain only letters, digits, and underscores, and cannot start with a digit.',
        'config.retryHeading': 'Automatic retry',
        'config.retryIntro': 'Retries a failed or empty recognition with the same recording, using exponential backoff.',
        'config.retryMax': 'Maximum retries',
        'config.retryInitial': 'Initial delay (ms)',
        'config.retryFactor': 'Backoff factor',
        'config.retryMaxDelay': 'Maximum delay (ms)',
        'config.retryJitter': 'Jitter ratio',
        'config.retrySummary': 'Current: up to {max} retries; initial delay {initial} ms, ×{factor} each time, maximum {maxDelay} ms, jitter ±{jitterPct}%.',
        'config.retryInvalidMax': 'Retries must be an integer from 0 to 50.',
        'config.retryInvalidInitial': 'Initial delay must be an integer from 0 to 60000.',
        'config.retryInvalidFactor': 'Backoff factor must be a number from 1 to 10.',
        'config.retryInvalidMaxDelay': 'Maximum delay must be an integer from 0 to 300000.',
        'config.retryInvalidJitter': 'Jitter ratio must be a number from 0 to 1.',
        'providers.heading': 'Custom recognition providers',
        'providers.intro': 'Add recognition services as needed. Choose OpenAI-compatible or DashScope as the protocol; API keys can come from an environment variable or a direct value.',
        'providers.empty': 'No custom provider yet.',
        'providers.add': 'Add provider',
        'providers.newHeading': 'Add provider',
        'providers.editHeading': 'Edit provider',
        'providers.name': 'Name',
        'providers.namePlaceholder': 'For example: OpenAI speech',
        'providers.protocol': 'Protocol',
        'providers.protocolOpenAI': 'OpenAI-compatible',
        'providers.protocolDashScope': 'DashScope',
        'providers.keyMode': 'API key mode',
        'providers.keyModeEnv': 'Read from environment variable',
        'providers.keyModeValue': 'Enter a direct value',
        'providers.keyEnvHint': 'Read from the server process environment; when unset, requests carry no Authorization header.',
        'providers.keyValueHint': 'The direct value is saved in the current configuration and is not echoed. When editing, leave it empty to keep the saved key.',
        'providers.apiKey': 'API key',
        'providers.apiKeyPlaceholder': 'Enter an API key; hidden after saving',
        'providers.keyEnvSummary': 'API key: environment variable {name}',
        'providers.keyValueSummary': 'API key: direct value',
        'providers.edit': 'Edit',
        'providers.delete': 'Delete',
        'providers.confirmDelete': 'Delete {name}?',
        'providers.confirm': 'Delete',
        'providers.cancel': 'Cancel',
        'providers.save': 'Save',
        'providers.added': 'Provider added.',
        'providers.updated': 'Provider saved.',
        'providers.deleted': 'Provider deleted.',
        'providers.saveFailed': 'Could not save the provider. Check the fields and try again.',
        'providers.deleteFailed': 'Could not delete the provider. Try again shortly.',
        'providers.saveError': 'Save failed: {message}',
        'providers.nameRequired': 'Enter a provider name.',
        'providers.nameDuplicate': 'A provider with this name already exists.',
        'providers.check': 'Check connectivity',
        'providers.checking': 'Checking…',
        'providers.checkOk': 'Connectivity OK',
        'providers.checkOkNoSpeech': 'Connectivity OK (the test audio produced no text)',
        'providers.checkFail': 'Connectivity check failed: {reason}',
        'providers.checkReasonAuth': 'invalid API key',
        'providers.checkReasonQuota': 'quota exhausted',
        'providers.checkReasonRate': 'rate limited',
        'providers.checkReasonTimeout': 'request timed out',
        'providers.checkReasonNetwork': 'service unreachable',
        'providers.checkReasonAudio': 'service reachable, but the test audio was rejected (check the model name)',
        'providers.checkReasonGeneric': 'the service returned an error',
        'providers.checkHint': 'The check sends about 1 second of test audio using the saved configuration and may incur a small charge.',
        'provider.heading': 'Recognition service',
        'provider.intro': 'Choose the recognizer used for speech. Configure a custom recognizer below before selecting it here.',
        'provider.selectLabel': 'Recognizer',
        'provider.auto': 'Automatic (follow voice input settings)',
        'provider.current': 'Using: {name}',
        'provider.autoCurrent': 'Using: Automatic ({name})',
        'provider.switching': 'Switching…',
        'provider.switchFailed': 'Switch failed: {message}',
        'provider.unavailable': 'Speech recognition is unavailable.',
        'provider.loading': 'Loading recognizers…',
        'provider.missing': 'Unavailable recognizer ({id})',
        'provider.openOfficial': 'Open voice input settings',
        'provider.customHint': 'A custom recognizer is never added to the automatic order; select it here.',
        'provider.readinessFailed': 'Setup failed: {message}',
        'config.footer': 'Direct API keys are stored only in the current configuration and are not echoed by the interface. Audio goes through the speech service to the selected recognizer.',
      },
    };

    function formatText(template, vars) {
      if (!vars) return template
      return String(template).replace(/\{(\w+)\}/g, (match, key) => (
        Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match
      ))
    }

    function makeTranslator(t) {
      return (key, vars) => {
        let value
        try { value = typeof t === 'function' ? t(key) : undefined } catch (_error) { value = undefined }
        let text
        if (typeof value === 'string' && value !== '' && value !== key) text = value
        else text = STRINGS.zh[key] || key
        return vars ? formatText(text, vars) : text
      }
    }

    // ---- Icons (original, self-drawn) ----------------------------------------
    function micIcon(size) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('rect', { x: 9, y: 3, width: 6, height: 11, rx: 3 }),
      h('path', { d: 'M5 11a7 7 0 0 0 14 0' }),
      h('line', { x1: 12, y1: 18, x2: 12, y2: 21 }))
    }

    function stopIcon(size) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'currentColor', 'aria-hidden': true,
      }, h('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2.5 }))
    }

    function retryIcon(size) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('path', { d: 'M13.25 8a5.25 5.25 0 1 1-1.54-3.71' }),
      h('path', { d: 'M13.25 2.75v3h-3' }))
    }

    // Official composer primary-button labels that mean "send" across the
    // shipped DSH locales, plus the send-arrow glyph as a structural fallback.
    const OFFICIAL_SEND_LABELS = new Set([
      '发送消息', '排队发送', '插话发送',
      'Send message', 'Queue message', 'Steer message',
      'メッセージを送信', 'メッセージをキューに追加', '実行中の指示にメッセージを追加',
      'Nachricht senden', 'Warteschlangennachricht', 'Mit Nachricht lenken',
      'Envoyer le message', 'Message de file d\'attente', 'Guider avec ce message',
      'Enviar mensaje', 'mensaje de cola', 'Redirigir mensaje',
      'Enviar mensagem', 'Mensagem de fila', 'Orientar com mensagem',
      'Отправить сообщение', 'Сообщение в очереди', 'Направить сообщение',
    ])
    const OFFICIAL_STOP_LABELS = new Set([
      '停止生成', '停止回答', '停止',
      'Stop generating', 'Stop generation', 'Stop',
      '生成を停止', '生成停止',
      'Detener generación',
      'Arrêter la génération',
      'Generierung stoppen',
      'Остановить генерацию',
      'Parar geração',
    ])
    const OFFICIAL_SEND_ARROW_PATH = 'M8.3125 0.980183C8.66767 1.0531 8.97902 1.20418 9.2627 1.43233C9.48724 1.61297 9.73029 1.85793 9.97949 2.10714L14.707 6.83468L13.293 8.24874L9 3.95577V15.0417H7V3.95577L2.70703 8.24874L1.29297 6.83468L6.02051 2.10714C6.26971 1.85793 6.51277 1.61297 6.7373 1.43233C6.97662 1.23986 7.28445 1.04402 7.6875 0.980183C7.8973 0.947006 8.1031 0.95516 8.3125 0.980183Z'

    function findOfficialSendButton(card) {
      if (!card || typeof card.querySelectorAll !== 'function') return null
      const buttons = Array.from(card.querySelectorAll('button'))
      for (let index = buttons.length - 1; index >= 0; index -= 1) {
        const button = buttons[index]
        if (button.closest && button.closest('[data-voice-enhance]')) continue
        const rect = button.getBoundingClientRect ? button.getBoundingClientRect() : null
        if (!rect || rect.width <= 0 || rect.height <= 0) continue
        const label = (button.getAttribute('aria-label') || '').trim()
        const arrow = button.querySelector ? button.querySelector('svg path[d^="M8.3125"]') : null
        if (OFFICIAL_SEND_LABELS.has(label) || arrow) return button
      }
      return null
    }

    // While a turn is running with an empty draft (or blocked input), the
    // official composer has no send button; its primary seat is the
    // stop-generation button. During recording we treat that seat as the
    // voice-send button so the user can still click it to stop the recording,
    // transcribe, and submit the transcript (queue/steer as usual).
    function findOfficialStopButton(card) {
      if (!card || typeof card.querySelectorAll !== 'function') return null
      const buttons = Array.from(card.querySelectorAll('button'))
      for (let index = buttons.length - 1; index >= 0; index -= 1) {
        const button = buttons[index]
        if (button.closest && button.closest('[data-voice-enhance]')) continue
        const rect = button.getBoundingClientRect ? button.getBoundingClientRect() : null
        if (!rect || rect.width <= 0 || rect.height <= 0) continue
        const label = (button.getAttribute('aria-label') || '').trim()
        const stopGlyph = button.querySelector
          ? button.querySelector('svg rect[x="3"][y="3"][width="10"][height="10"]')
          : null
        if (OFFICIAL_STOP_LABELS.has(label) || stopGlyph) return button
      }
      return null
    }

    function findOfficialRecordingSendTarget(card) {
      const send = findOfficialSendButton(card)
      if (send) return { button: send, kind: 'send' }
      const stop = findOfficialStopButton(card)
      if (stop) return { button: stop, kind: 'stop' }
      return null
    }

    function expectedDraftAfterInsert(startDraft, span, text) {
      if (typeof startDraft !== 'string' || typeof text !== 'string' || !span) return null
      const start = span.start
      const end = span.end
      if (!Number.isInteger(start) || !Number.isInteger(end)) return null
      if (start < 0 || end < start || end > startDraft.length) return null
      return startDraft.slice(0, start) + text + startDraft.slice(end)
    }

    function configUserObject(state) {
      const user = state && state.user
      return user && typeof user === 'object' && !Array.isArray(user) ? user : {}
    }

    function protocolDefaults(protocol) {
      return PROVIDER_DEFAULTS[protocol === 'dashscope' ? 'dashscope' : 'openai']
    }

    function protocolLabelKey(protocol) {
      return protocol === 'dashscope' ? 'providers.protocolDashScope' : 'providers.protocolOpenAI'
    }

    function isValidHttpUrl(value) {
      try {
        const parsed = new URL(value)
        return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
          && parsed.username === '' && parsed.password === ''
          && parsed.search === '' && parsed.hash === ''
      } catch (_error) {
        return false
      }
    }

    function isValidEnvName(value) {
      return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)
    }

    function rawProviderList(state) {
      const user = configUserObject(state)
      return Array.isArray(user.customProviders) ? user.customProviders : []
    }

    function effectiveProviderList(state) {
      const value = state && state.value && typeof state.value === 'object' ? state.value.customProviders : undefined
      return Array.isArray(value) ? value.filter((entry) => entry && typeof entry.id === 'string') : []
    }

    function effectiveProvider(entry) {
      const protocol = entry.protocol === 'dashscope' ? 'dashscope' : 'openai'
      const defaults = protocolDefaults(protocol)
      return {
        ...entry,
        protocol,
        baseUrl: typeof entry.baseUrl === 'string' && entry.baseUrl.trim() !== '' ? entry.baseUrl.trim() : defaults.baseUrl,
        model: typeof entry.model === 'string' && entry.model.trim() !== '' ? entry.model.trim() : defaults.model,
        apiKeyMode: entry.apiKeyMode === 'value' ? 'value' : 'env',
        apiKeyEnv: typeof entry.apiKeyEnv === 'string' && entry.apiKeyEnv.trim() !== '' ? entry.apiKeyEnv.trim() : defaults.apiKeyEnv,
      }
    }

    function newProviderId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
          return 've-' + crypto.randomUUID()
        }
      } catch (_error) { /* use the fallback below */ }
      return 've-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
    }

    function makeNewProviderDraft() {
      return {
        id: newProviderId(),
        name: '',
        protocol: 'openai',
        baseUrl: '',
        model: '',
        apiKeyMode: 'env',
        apiKeyEnv: '',
        apiKey: '',
      }
    }

    function makeProviderEditDraft(state, index) {
      const effective = effectiveProviderList(state)[index]
      if (!effective) return null
      const rawList = rawProviderList(state)
      const own = rawList[index] && rawList[index].id === effective.id ? rawList[index] : effective
      const protocol = own.protocol === 'dashscope' ? 'dashscope'
        : own.protocol === 'openai' ? 'openai' : effective.protocol
      return {
        id: effective.id,
        name: typeof own.name === 'string' ? own.name : effective.name,
        protocol,
        baseUrl: typeof own.baseUrl === 'string' ? own.baseUrl : '',
        model: typeof own.model === 'string' ? own.model : '',
        apiKeyMode: own.apiKeyMode === 'value' ? 'value' : 'env',
        apiKeyEnv: typeof own.apiKeyEnv === 'string' ? own.apiKeyEnv : '',
        apiKey: '',
      }
    }

    function validateProviderDraft(draft, providers, editingIndex) {
      const name = String(draft.name || '').trim()
      if (name === '') return 'providers.nameRequired'
      const lowerName = name.toLowerCase()
      if (providers.some((entry, index) => index !== editingIndex
        && typeof entry.name === 'string' && entry.name.trim().toLowerCase() === lowerName)) {
        return 'providers.nameDuplicate'
      }
      const baseUrl = String(draft.baseUrl || '').trim()
      if (baseUrl !== '' && !isValidHttpUrl(baseUrl)) return 'config.invalidUrl'
      if (draft.apiKeyMode !== 'value') {
        const envName = String(draft.apiKeyEnv || '').trim()
        if (envName !== '' && !isValidEnvName(envName)) return 'config.invalidEnv'
      }
      return ''
    }

    function buildNewProviderEntry(draft) {
      const protocol = draft.protocol === 'dashscope' ? 'dashscope' : 'openai'
      const apiKeyMode = draft.apiKeyMode === 'value' ? 'value' : 'env'
      const entry = {
        id: draft.id || newProviderId(),
        name: String(draft.name || '').trim(),
        protocol,
        apiKeyMode,
      }
      const baseUrl = String(draft.baseUrl || '').trim()
      const model = String(draft.model || '').trim()
      if (baseUrl !== '') entry.baseUrl = baseUrl
      if (model !== '') entry.model = model
      if (apiKeyMode === 'env') {
        const envName = String(draft.apiKeyEnv || '').trim()
        if (envName !== '') entry.apiKeyEnv = envName
      } else {
        const apiKey = String(draft.apiKey || '').trim()
        if (apiKey !== '') entry.apiKey = apiKey
      }
      return entry
    }

    function buildProviderUpdateOps(draft, state, index) {
      const effective = effectiveProviderList(state)[index]
      if (!effective) return []
      const rawList = rawProviderList(state)
      const own = rawList[index] && rawList[index].id === effective.id ? rawList[index] : null
      const path = (field) => ['customProviders', String(index), field]
      const ops = []

      const beforeName = own && typeof own.name === 'string' ? own.name.trim() : effective.name
      const nextName = String(draft.name || '').trim()
      if (nextName !== beforeName) ops.push({ op: 'set', path: path('name'), value: nextName })

      const beforeProtocol = own && (own.protocol === 'openai' || own.protocol === 'dashscope')
        ? own.protocol
        : effective.protocol
      if (draft.protocol !== beforeProtocol) {
        ops.push({ op: 'set', path: path('protocol'), value: draft.protocol })
      }

      const beforeMode = own && (own.apiKeyMode === 'env' || own.apiKeyMode === 'value')
        ? own.apiKeyMode
        : effective.apiKeyMode
      if (draft.apiKeyMode !== beforeMode) {
        ops.push({ op: 'set', path: path('apiKeyMode'), value: draft.apiKeyMode })
      }

      for (const field of ['baseUrl', 'model', 'apiKeyEnv']) {
        const before = own && typeof own[field] === 'string' ? own[field].trim() : ''
        const next = String(draft[field] || '').trim()
        if (next === before) continue
        ops.push(next === ''
          ? { op: 'unset', path: path(field) }
          : { op: 'set', path: path(field), value: next })
      }

      if (draft.apiKeyMode === 'value') {
        const apiKey = String(draft.apiKey || '').trim()
        if (apiKey !== '') ops.push({ op: 'set', path: path('apiKey'), value: apiKey })
      }
      return ops
    }

    function buildRetryOps(draft, initial) {
      const ops = []
      for (const field of RETRY_FIELDS) {
        const next = String(draft[field.key] || '').trim()
        const before = String(initial[field.key] || '').trim()
        if (next === before) continue
        ops.push(next === ''
          ? { op: 'unset', path: [field.key] }
          : { op: 'set', path: [field.key], value: Number(next) })
      }
      return ops
    }

    function makeConfigDraft(state) {
      const user = configUserObject(state)
      const draft = {}
      for (const field of RETRY_FIELDS) {
        const value = user[field.key]
        draft[field.key] = Object.prototype.hasOwnProperty.call(user, field.key) && value != null
          ? String(value)
          : ''
      }
      return draft
    }

    function validateConfigDraft(draft) {
      for (const field of RETRY_FIELDS) {
        const text = String(draft[field.key] || '').trim()
        if (text === '') continue
        const number = Number(text)
        if (!Number.isFinite(number) || (field.integer && !Number.isInteger(number))
          || number < field.min || number > field.max) return field.errorKey
      }
      return ''
    }

    function retryPreview(draft, state) {
      const resolved = state && state.value && typeof state.value === 'object' ? state.value : {}
      const input = {}
      for (const field of RETRY_FIELDS) {
        const text = String(draft[field.key] || '').trim()
        input[field.key] = text === '' ? resolved[field.key] : text
      }
      return core.normalizeRetrySettings(input)
    }

    function retrySettingsFromState(state) {
      return core.normalizeRetrySettings(state && state.value)
    }

    let cachedProbeAudioBase64 = ''

    function probeAudioBase64() {
      if (cachedProbeAudioBase64 === '') {
        cachedProbeAudioBase64 = core.encodeBase64(core.buildProbeWave(1))
      }
      return cachedProbeAudioBase64
    }

    // A detached transcription finishes after its composer is gone. Its
    // transcript waits here until a composer for that Session is mounted again;
    // the mounted composer performs the insertion so the normal draft store
    // binding persists it exactly like a foreground transcription.
    const pendingBackgroundText = new Map()
    const backgroundDeliverers = new Map()

    function flushBackgroundText(sessionId) {
      const queue = pendingBackgroundText.get(sessionId)
      const deliverers = backgroundDeliverers.get(sessionId)
      if (!queue || queue.length === 0 || !deliverers || deliverers.size === 0) return
      const deliver = deliverers.values().next().value
      while (queue.length > 0) {
        let inserted = false
        try { inserted = deliver(queue[0]) === true } catch (error) {
          console.warn('[voice-enhance] background delivery failed', error)
        }
        if (!inserted) break
        queue.shift()
      }
      if (queue.length === 0) pendingBackgroundText.delete(sessionId)
    }

    function queueBackgroundText(sessionId, text) {
      if (!sessionId || typeof text !== 'string') return
      let queue = pendingBackgroundText.get(sessionId)
      if (!queue) {
        queue = []
        pendingBackgroundText.set(sessionId, queue)
      }
      queue.push(text)
      flushBackgroundText(sessionId)
    }

    function registerBackgroundDeliverer(sessionId, deliver) {
      if (!sessionId) return () => {}
      let deliverers = backgroundDeliverers.get(sessionId)
      if (!deliverers) {
        deliverers = new Set()
        backgroundDeliverers.set(sessionId, deliverers)
      }
      deliverers.add(deliver)
      flushBackgroundText(sessionId)
      return () => {
        deliverers.delete(deliver)
        if (deliverers.size === 0) backgroundDeliverers.delete(sessionId)
      }
    }

    function closeIcon(size) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': true,
      }, h('path', { d: 'M6 6l12 12M18 6L6 18' }))
    }

    function spinner() {
      return h('span', { className: 'dsh-ve-spinner', 'aria-hidden': true })
    }

    // ---- Original CSS (theme tokens only; no official stylesheet) ------------
    const CSS_TEXT = `
.dsh-ve-anchor { display: inline-flex; flex: none; }
.dsh-ve-trigger { width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; flex: none; background: transparent; color: var(--dsw-alias-label-primary, #1f2329); cursor: pointer; }
.dsh-ve-trigger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-solid, rgba(0, 0, 0, 0.06)); }
.dsh-ve-trigger:disabled { opacity: 0.45; cursor: default; }
.dsh-ve-trigger:focus-visible, .dsh-ve-round:focus-visible, .dsh-ve-action:focus-visible, .dsh-ve-send-overlay:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #4d6bfe); outline-offset: 2px; }
.dsh-ve-row { display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; min-height: 34px; color: var(--dsw-alias-label-primary, #1f2329); }
.dsh-ve-round { width: 32px; height: 32px; padding: 0; border: 0; border-radius: 50%; flex: none; display: inline-flex; align-items: center; justify-content: center; background: var(--dsw-specific-selector, rgba(0, 0, 0, 0.05)); color: inherit; cursor: pointer; }
.dsh-ve-round:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-solid, rgba(0, 0, 0, 0.09)); }
.dsh-ve-round:disabled { opacity: 0.45; cursor: default; }
.dsh-ve-wave { display: inline-flex; flex: none; align-items: center; gap: 3px; height: 22px; }
.dsh-ve-wave > i { display: block; width: 3px; height: 12px; border-radius: 2px; background: var(--dsw-alias-label-secondary, #8a8f99); transform-origin: center; animation: dsh-ve-pulse 900ms ease-in-out infinite; }
.dsh-ve-wave > i:nth-child(1) { animation-delay: -0.6s; height: 8px; }
.dsh-ve-wave > i:nth-child(2) { animation-delay: -0.3s; height: 15px; }
.dsh-ve-wave > i:nth-child(3) { animation-delay: -0.1s; height: 20px; }
.dsh-ve-wave > i:nth-child(4) { animation-delay: -0.45s; height: 13px; }
.dsh-ve-wave > i:nth-child(5) { animation-delay: -0.75s; height: 9px; }
@keyframes dsh-ve-pulse { 0%, 100% { transform: scaleY(0.45); opacity: 0.6; } 50% { transform: scaleY(1); opacity: 1; } }
.dsh-ve-msg { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dsh-ve-msg-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.dsh-ve-msg-text { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dsh-ve-msg-detail { display: block; min-width: 0; max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 11px; line-height: 1.35; color: var(--dsw-alias-state-error-primary, #d93025); }
.dsh-ve-action { flex: 0 1 auto; min-width: 0; display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 28px; padding: 0 10px; border: 0; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--dsw-alias-label-primary, #1f2329); font: inherit; font-size: 12px; line-height: 18px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1); }
.dsh-ve-action:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06)); }
.dsh-ve-action:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, rgba(0, 0, 0, 0.09)); }
.dsh-ve-action:disabled { opacity: 0.4; cursor: not-allowed; }
.dsh-ve-action--outline { box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsh-button-outline-color, var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.18))); }
.dsh-ve-action-icon { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 14px; height: 14px; }
.dsh-ve-action-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.dsh-ve-config { display: flex; flex-direction: column; overflow: hidden; border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.12)); border-radius: 12px; background: var(--dsw-alias-bg-layer-1, transparent); color: var(--dsw-alias-label-primary, #1f2329); font-size: 13px; line-height: 1.5; }
.dsh-ve-config-section { display: grid; grid-template-columns: minmax(150px, 190px) minmax(0, 1fr); gap: 28px; padding: 20px 22px; border-top: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.1)); }
.dsh-ve-config-section:first-child { border-top: 0; }
.dsh-ve-config-head { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding-top: 1px; }
.dsh-ve-config-title { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.35; letter-spacing: -0.01em; color: var(--dsw-alias-label-primary, #1f2329); }
.dsh-ve-config-desc { margin: 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-ve-config-body { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.dsh-ve-config-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; }
.dsh-ve-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-ve-field > span { font-weight: 500; }
.dsh-ve-input, .dsh-ve-select { width: 100%; height: 34px; box-sizing: border-box; padding: 0 10px; border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.18)); border-radius: 8px; background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1f2329); font: inherit; font-size: 13px; transition: border-color 140ms ease, background-color 140ms ease; }
.dsh-ve-select { padding-right: 28px; cursor: pointer; }
.dsh-ve-input::placeholder { color: var(--dsw-alias-label-caption, #9aa0a6); opacity: 1; }
.dsh-ve-input:hover:not(:disabled), .dsh-ve-select:hover:not(:disabled) { border-color: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.28)); }
.dsh-ve-input:disabled, .dsh-ve-select:disabled { opacity: 0.5; cursor: default; }
.dsh-ve-input:focus-visible, .dsh-ve-select:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #4d6bfe); outline-offset: 1px; }
.dsh-ve-provider-row { display: flex; flex-direction: column; gap: 6px; min-width: 0; font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-ve-config-hint { margin: 0; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-secondary, #6b7280); overflow-wrap: anywhere; }
.dsh-ve-config-error { margin: 0; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-state-error-primary, #d93025); overflow-wrap: anywhere; }
.dsh-ve-config-notice { margin: 0; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsh-ve-config-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.dsh-ve-config-footer { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 16px 22px 20px; border-top: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.1)); }
.dsh-ve-btn { display: inline-flex; align-items: center; justify-content: center; height: 32px; padding: 0 14px; border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.18)); border-radius: 8px; background: transparent; color: var(--dsw-alias-label-primary, #1f2329); font: inherit; font-size: 13px; font-weight: 500; white-space: nowrap; cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease; }
.dsh-ve-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.05)); }
.dsh-ve-btn--primary { border-color: transparent; background: var(--dsw-alias-button-info-fill, #3b6ef5); color: var(--dsw-alias-label-on-color, #fff); }
.dsh-ve-btn--primary:hover:not(:disabled) { background: var(--dsw-alias-button-info-hover, #335fd8); }
.dsh-ve-btn:disabled { opacity: 0.45; cursor: default; }
.dsh-ve-btn:focus-visible, .dsh-ve-link:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #4d6bfe); outline-offset: 2px; }
.dsh-ve-link { padding: 0; border: 0; background: transparent; color: var(--dsw-alias-brand-primary, var(--dsw-alias-link, #3b6ef5)); font: inherit; font-size: 12px; line-height: 1.5; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.dsh-ve-link:disabled { opacity: 0.45; cursor: default; }
.dsh-ve-provider-list { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.dsh-ve-provider-card { display: flex; flex-direction: column; gap: 5px; min-width: 0; padding: 12px 14px; border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.12)); border-radius: 10px; background: var(--dsw-alias-bg-base, transparent); }
.dsh-ve-provider-card-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 6px 12px; }
.dsh-ve-provider-card-title { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; padding-top: 2px; }
.dsh-ve-provider-name { font-size: 13px; font-weight: 600; line-height: 1.45; color: var(--dsw-alias-label-primary, #1f2329); overflow-wrap: anywhere; }
.dsh-ve-badge { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 999px; background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06)); color: var(--dsw-alias-label-secondary, #6b7280); font-size: 11px; line-height: 1; white-space: nowrap; }
.dsh-ve-provider-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex: none; }
.dsh-ve-btn--small { height: 28px; padding: 0 10px; font-size: 12px; }
.dsh-ve-btn--danger { color: var(--dsw-alias-state-error-primary, #d93025); }
.dsh-ve-btn--danger:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d93025) 8%, transparent); }
.dsh-ve-provider-form { display: flex; flex-direction: column; gap: 12px; min-width: 0; padding: 14px; border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.18)); border-radius: 10px; background: var(--dsw-alias-bg-base, transparent); }
.dsh-ve-provider-form-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.dsh-ve-provider-form-title { margin: 0; font-size: 13px; font-weight: 600; line-height: 1.4; color: var(--dsw-alias-label-primary, #1f2329); }
.dsh-ve-provider-form-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
button[data-voice-enhance-send-lit="true"]:disabled { opacity: 1 !important; cursor: pointer; }
button[data-voice-enhance-send-lit="true"][data-voice-enhance-send-hover="true"] { background: var(--dsw-alias-button-info-hover, var(--dsw-alias-button-info-fill, #4d6bfe)) !important; }
button[data-voice-enhance-send-lit="true"][data-voice-enhance-send-kind="stop"] > svg { visibility: hidden; }
.dsh-ve-send-overlay { position: fixed; z-index: 1000; display: flex; align-items: center; justify-content: center; margin: 0; padding: 0; border: 0; border-radius: 999px; background: transparent; color: var(--dsw-alias-label-on-color, #fff); cursor: pointer; -webkit-tap-highlight-color: transparent; }
.dsh-ve-send-overlay svg { display: block; pointer-events: none; }
.dsh-ve-spinner { width: 12px; height: 12px; flex: none; border: 2px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.15)); border-top-color: var(--dsw-alias-label-secondary, #6b7280); border-radius: 50%; display: inline-block; animation: dsh-ve-spin 0.8s linear infinite; }
@keyframes dsh-ve-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .dsh-ve-wave > i, .dsh-ve-spinner { animation: none; }
  .dsh-ve-input, .dsh-ve-select, .dsh-ve-btn { transition: none; }
}
@media (max-width: 760px) {
  .dsh-ve-config-section { grid-template-columns: 1fr; gap: 12px; padding: 18px 16px; }
  .dsh-ve-config-footer { padding: 16px; }
  .dsh-ve-config-grid { grid-template-columns: 1fr; }
}
`

    function injectStyles() {
      if (typeof document === 'undefined' || !document.head) return () => {}
      try {
        const previous = document.getElementById(STYLE_ID)
        if (previous) previous.remove()
      } catch (_error) { /* ignore */ }
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS_TEXT
      document.head.appendChild(style)
      return () => { try { style.remove() } catch (_error) { /* ignore */ } }
    }

    // ---- Readiness (official SpeechCatalog via speech Remote) -----------------
    function createReadiness(remote) {
      const state = makeStore({ catalog: null, connected: false, error: null })
      let disposed = false
      let stream = null
      let task = Promise.resolve()

      const fail = (error) => {
        if (disposed) return
        const message = error && error.message ? error.message : String(error)
        state.set({ catalog: state.get().catalog, connected: false, error: message })
      }

      if (typeof remote.$stream === 'function') {
        stream = remote.$stream({
          name: 'Voice enhance readiness',
          open: (signal) => remote.speech.follow(signal),
          ended: () => Object.assign(new Error('Voice enhance readiness stream ended'), { code: 'gateway/carrier-lost' }),
          carrierFailed: fail,
        })
        task = (async () => {
          try {
            for await (const item of stream) {
              if (disposed) break
              state.set({ catalog: item.value, connected: true, error: null })
              try { item.accept() } catch (_error) { /* item already handled */ }
            }
          } catch (error) {
            if (!disposed) fail(error)
          }
        })()
      } else {
        // Defensive fallback: a single catalog snapshot.
        task = (async () => {
          try {
            const result = await remote.speech.catalog()
            if (disposed) return
            if (result && result.ok) state.set({ catalog: result.value, connected: true, error: null })
            else fail(result && result.error)
          } catch (error) { if (!disposed) fail(error) }
        })()
      }

      return {
        state,
        async dispose() {
          disposed = true
          try { if (stream && typeof stream.dispose === 'function') await stream.dispose() } catch (_error) { /* ignore */ }
          try { await task } catch (_error) { /* ignore */ }
        },
      }
    }

    // ---- Recording + WAV encoding (original implementation) -------------------
    class RecorderError extends Error {
      constructor(code) { super(code); this.name = 'RecorderError'; this.code = code }
    }

    function encodeWave(samples) {
      const bytes = new Uint8Array(44 + samples.length * 2)
      const view = new DataView(bytes.buffer)
      const writeAscii = (offset, value) => { for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i) }
      writeAscii(0, 'RIFF')
      view.setUint32(4, bytes.length - 8, true)
      writeAscii(8, 'WAVE')
      writeAscii(12, 'fmt ')
      view.setUint32(16, 16, true)
      view.setUint16(20, 1, true)
      view.setUint16(22, 1, true)
      view.setUint32(24, 16000, true)
      view.setUint32(28, 32000, true)
      view.setUint16(32, 2, true)
      view.setUint16(34, 16, true)
      writeAscii(36, 'data')
      view.setUint32(40, samples.length * 2, true)
      for (let i = 0; i < samples.length; i++) {
        const clamped = Math.max(-1, Math.min(1, samples[i]))
        view.setInt16(44 + i * 2, Math.round(clamped * (clamped < 0 ? 32768 : 32767)), true)
      }
      return bytes
    }

    function bytesToBase64(bytes) {
      let binary = ''
      const chunk = 0x8000
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunk, bytes.length)))
      }
      return btoa(binary)
    }

    class Recording {
      constructor() {
        this.stream = null
        this.recorder = null
        this.chunks = []
        this.disposed = false
        this.ending = false
        this.onError = null
        this.stopResolve = null
        this.stopReject = null
      }

      stopTracks(stream) {
        if (!stream) return
        try {
          for (const track of stream.getTracks()) {
            try { track.stop() } catch (_error) { /* ignore */ }
          }
        } catch (_error) { /* ignore */ }
      }

      async start(onError) {
        if (this.disposed) throw new RecorderError('cancelled')
        const devices = typeof navigator !== 'undefined' && navigator.mediaDevices
        if (!devices || typeof devices.getUserMedia !== 'function' || typeof MediaRecorder === 'undefined') {
          throw new RecorderError('unavailable')
        }
        let stream
        try {
          stream = await devices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true },
            video: false,
          })
        } catch (error) {
          if (this.disposed) throw new RecorderError('cancelled')
          const name = error && error.name
          if (name === 'NotAllowedError' || name === 'SecurityError') throw new RecorderError('permission')
          if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new RecorderError('deviceMissing')
          throw new RecorderError('unavailable')
        }
        if (this.disposed) {
          this.stopTracks(stream)
          throw new RecorderError('cancelled')
        }
        this.stream = stream
        this.onError = typeof onError === 'function' ? onError : null
        for (const track of stream.getTracks()) {
          track.addEventListener('ended', () => { this.interrupted() })
        }
        try {
          this.recorder = new MediaRecorder(stream)
        } catch (_error) {
          this.dispose()
          throw new RecorderError('unavailable')
        }
        this.recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) this.chunks.push(event.data)
        }
        this.recorder.onerror = () => { this.interrupted() }
        try {
          this.recorder.start(250)
        } catch (_error) {
          this.dispose()
          throw new RecorderError('unavailable')
        }
      }

      interrupted() {
        if (this.disposed || this.ending) return
        const callback = this.onError
        this.onError = null
        this.dispose()
        try { if (typeof callback === 'function') callback(new RecorderError('interrupted')) } catch (_error) { /* ignore */ }
      }

      async stop(maxDurationSeconds) {
        const recorder = this.recorder
        if (!recorder || this.disposed || recorder.state === 'inactive') {
          this.dispose()
          throw new RecorderError('empty')
        }
        try {
          await new Promise((resolve, reject) => {
            let settled = false
            this.stopResolve = () => { if (settled) return; settled = true; resolve() }
            this.stopReject = () => { if (settled) return; settled = true; reject(new RecorderError('empty')) }
            recorder.onstop = () => { if (this.stopResolve) this.stopResolve() }
            recorder.onerror = () => { if (this.stopReject) this.stopReject() }
            try { recorder.stop() } catch (_error) { if (this.stopReject) this.stopReject() }
          })
        } catch (error) {
          this.dispose()
          throw error instanceof RecorderError ? error : new RecorderError('empty')
        }
        this.stopResolve = null
        this.stopReject = null
        this.ending = true
        this.stopTracks(this.stream)
        let blob
        try {
          const type = recorder.mimeType || (this.chunks[0] && this.chunks[0].type) || 'audio/webm'
          blob = new Blob(this.chunks, { type })
        } catch (_error) {
          blob = null
        }
        if (!blob || blob.size === 0) {
          this.dispose()
          throw new RecorderError('empty')
        }
        const Ctx = typeof AudioContext !== 'undefined' ? AudioContext : (typeof webkitAudioContext !== 'undefined' ? webkitAudioContext : null)
        if (!Ctx || typeof OfflineAudioContext === 'undefined') {
          this.dispose()
          throw new RecorderError('unavailable')
        }
        let decoded
        let decodeContext
        try {
          decodeContext = new Ctx()
          decoded = await decodeContext.decodeAudioData(await blob.arrayBuffer())
        } catch (_error) {
          if (decodeContext) { try { await decodeContext.close() } catch (_closeError) { /* ignore */ } }
          this.dispose()
          throw new RecorderError('empty')
        }
        try {
          const seconds = Math.min(decoded.duration, maxDurationSeconds)
          const frames = Math.max(1, Math.floor(seconds * 16000))
          const offline = new OfflineAudioContext(1, frames, 16000)
          const source = offline.createBufferSource()
          source.buffer = decoded
          source.connect(offline.destination)
          source.start()
          const rendered = await offline.startRendering()
          return encodeWave(rendered.getChannelData(0))
        } finally {
          if (decodeContext) { try { await decodeContext.close() } catch (_error) { /* ignore */ } }
          this.dispose()
        }
      }

      dispose() {
        if (this.disposed) return
        this.disposed = true
        this.ending = true
        this.onError = null
        const recorder = this.recorder
        this.recorder = null
        const resolve = this.stopResolve
        this.stopResolve = null
        this.stopReject = null
        if (recorder) {
          try {
            recorder.ondataavailable = null
            recorder.onerror = null
            recorder.onstop = null
            if (recorder.state !== 'inactive') recorder.stop()
          } catch (_error) { /* ignore */ }
        }
        this.stopTracks(this.stream)
        this.stream = null
        this.chunks = []
        if (resolve) { try { resolve() } catch (_error) { /* ignore */ } }
      }
    }

    // ---- Probe plumbing (only installed by the test build) --------------------
    let activeProbe = null

    

    function getTtlMs() {
      
      return RETAIN_TTL_MS
    }

    // ---- Components -----------------------------------------------------------
    function createComponents(runtime) {
      const { readiness, navAvailable } = runtime

      // Composer activity row: mic, recording feedback, retry, and insert.
      function VoiceEnhanceInput(props) {
        const tr = makeTranslator(props.t)
        const { sessionId, locked, onActiveChange } = props
        const inputActions = props.inputActions
        const useInput = typeof props.useInput === 'function'
          ? props.useInput
          : (selector) => selector({ draft: '', attachmentIds: [], occurrences: [], phase: 'plain', draftRev: 0 })
        const input = useInput((state) => state)
        const snap = useStoreValue(readiness.state.subscribe, readiness.state.get)

        const [phase, setPhase] = useState('idle')
        const [message, setMessage] = useState('')
        const [feedbackKind, setFeedbackKind] = useState('')
        const [pendingText, setPendingText] = useState('')
        const [retryInfo, setRetryInfo] = useState(null)
        const [errorDetail, setErrorDetail] = useState('')

        const currentRef = useRef(null)
        const rootRef = useRef(null)
        const tokenRef = useRef(0)
        const phaseRef = useRef('idle')
        const mountedRef = useRef(false)
        const lockedRef = useRef(locked === true)
        const sessionIdRef = useRef(sessionId)
        const inputActionsRef = useRef(inputActions)
        const inputRef = useRef(input)
        const ownerRef = useRef({})

        phaseRef.current = phase
        lockedRef.current = locked === true
        sessionIdRef.current = sessionId
        inputActionsRef.current = inputActions
        inputRef.current = input

        function isLiveRecord(rec) {
          return !!rec && (rec.detached === true || currentRef.current === rec)
        }

        function releaseRetain(rec) {
          if (!rec) return
          const reference = rec.retainRef
          rec.retainRef = null
          if (reference && typeof reference.release === 'function') {
            try { reference.release() } catch (error) { console.warn('[voice-enhance] release session failed', error) }
          }
        }

        function ensureRetain(rec) {
          if (!rec || rec.retainRef || !rec.sessionId) return
          const reference = runtime.retainSession(rec.sessionId)
          if (reference) rec.retainRef = reference
        }

        function setRecPhase(rec, next) {
          rec.phase = next
          phaseRef.current = next
          setPhase(next)
        }

        function clearTtl(rec) {
          if (rec && rec.ttlTimer) { clearTimeout(rec.ttlTimer); rec.ttlTimer = null }
        }

        function clearRecordingTimer(rec) {
          if (rec && rec.timer) { clearTimeout(rec.timer); rec.timer = null }
        }

        function clearAutoRetryTimer(rec) {
          if (rec && rec.autoRetryTimer) { clearTimeout(rec.autoRetryTimer); rec.autoRetryTimer = null }
        }

        function clearAudio(rec) {
          if (!rec) return
          rec.audio = null
          rec.audioBase64 = null
          rec.retainedAt = null
          clearTtl(rec)
        }

        function cleanupActive(detach) {
          const rec = currentRef.current
          currentRef.current = null
          tokenRef.current += 1
          if (!rec) return
          const action = core.backgroundActionFor(rec.phase, detach)
          if (action === 'keep-transcribing') {
            // The recognition/delivery job keeps running in the background and
            // releases the retained session once it completes.
            ensureRetain(rec)
            rec.detached = true
            clearRecordingTimer(rec)
            return
          }
          if (action === 'finish-recording') {
            // Leaving during recording stops capture instead of discarding it;
            // the recording is transcribed and delivered in the background.
            rec.detached = true
            clearRecordingTimer(rec)
            void finishRecording(rec)
            return
          }
          clearRecordingTimer(rec)
          clearTtl(rec)
          clearAutoRetryTimer(rec)
          if (rec.abort) { try { rec.abort.abort() } catch (_error) { /* ignore */ } }
          if (rec.recorder) { try { rec.recorder.dispose() } catch (_error) { /* ignore */ } }
          rec.audio = null
          rec.audioBase64 = null
          rec.attempting = false
          releaseRetain(rec)
        }

        function readProbe() {
          const rec = currentRef.current
          return {
            phase: phaseRef.current,
            hasAudio: !!(rec && rec.audio),
            audioBytes: rec && rec.audio ? rec.audio.byteLength : 0,
            attempt: rec && typeof rec.attempt === 'number' ? rec.attempt : 0,
            retainedForMs: rec && rec.audio && rec.retainedAt
              ? Math.max(0, Math.round(now() - rec.retainedAt))
              : 0,
          }
        }

        function resetToIdle() {
          if (!mountedRef.current) return
          setPendingText('')
          setMessage('')
          setFeedbackKind('')
          setRetryInfo(null)
          setErrorDetail('')
          phaseRef.current = 'idle'
          setPhase('idle')
        }

        function cancelCurrent() {
          cleanupActive()
          resetToIdle()
        }

        function openSettingsOrHint() {
          if (navAvailable.get()) {
            runtime.openSettings()
            return
          }
          cleanupActive()
          if (!mountedRef.current) return
          setPendingText('')
          setFeedbackKind('info')
          setMessage(tr('settingsUnavailable'))
          setRetryInfo(null)
          setErrorDetail('')
          phaseRef.current = 'feedback'
          setPhase('feedback')
        }

        function armTtl(rec) {
          clearTtl(rec)
          if (!rec || !rec.audio) { if (rec) rec.retainedAt = null; return }
          rec.retainedAt = now()
          rec.ttlTimer = setTimeout(() => { expireIfNeeded(rec) }, getTtlMs())
        }

        function expireIfNeeded(rec) {
          if (!rec || currentRef.current !== rec || !rec.audio || rec.phase !== 'feedback') return
          if (rec.retainedAt !== null && now() - rec.retainedAt < getTtlMs()) return
          clearAudio(rec)
          rec.phase = 'feedback'
          phaseRef.current = 'feedback'
          setPhase('feedback')
          setFeedbackKind('expired')
          setMessage(tr('expired'))
          setRetryInfo(null)
          setErrorDetail('')
        }

        function recorderErrorText(error) {
          const code = error && error.code
          if (code === 'permission') return tr('micPermission')
          if (code === 'deviceMissing') return tr('micMissing')
          if (code === 'interrupted') return tr('micInterrupted')
          if (code === 'empty') return tr('micEmpty')
          return tr('micUnavailable')
        }

        function failWithoutAudio(rec, text) {
          if (!isLiveRecord(rec)) return
          releaseRetain(rec)
          if (rec.detached) {
            if (typeof runtime.notifySession === 'function') runtime.notifySession(rec.sessionId, 'error', text)
            return
          }
          rec.attempting = false
          rec.phase = 'feedback'
          phaseRef.current = 'feedback'
          setPhase('feedback')
          setFeedbackKind('failure')
          setMessage(text)
          setRetryInfo(null)
          setErrorDetail('')
        }

        function startRecorder(rec) {
          rec.recorder.start((error) => {
            if (currentRef.current !== rec) return
            if (rec.phase !== 'requesting' && rec.phase !== 'recording') return
            clearRecordingTimer(rec)
            releaseRetain(rec)
            rec.phase = 'feedback'
            phaseRef.current = 'feedback'
            setPhase('feedback')
            setFeedbackKind('failure')
            setMessage(recorderErrorText(error))
          }).then(() => {
            if (currentRef.current !== rec || rec.phase !== 'requesting') return
            setRecPhase(rec, 'recording')
            rec.timer = setTimeout(() => { finishRecording(rec) }, rec.maxDurationSeconds * 1000)
          }, (error) => {
            if (currentRef.current !== rec) return
            releaseRetain(rec)
            rec.phase = 'feedback'
            phaseRef.current = 'feedback'
            setPhase('feedback')
            setFeedbackKind('failure')
            setMessage(recorderErrorText(error))
          })
        }

        function beginRecording() {
          if (lockedRef.current) return
          const current = readiness.state.get()
          if (!core.canUseCatalog(current.catalog, current.connected)) {
            openSettingsOrHint()
            return
          }
          cleanupActive()
          const catalog = current.catalog
          const provider = core.findSelectedProvider(catalog)
          const action = inputActionsRef.current
          const startInput = inputRef.current
          const rec = {
            token: ++tokenRef.current,
            sessionId: sessionIdRef.current,
            span: action.captureInsertion(),
            startDraft: startInput && typeof startInput.draft === 'string' ? startInput.draft : '',
            inputActions: action,
            providerId: catalog.selection.providerId,
            language: catalog.selection.language,
            cloud: !!(provider && provider.location === 'cloud'),
            customProvider: typeof catalog.selection.providerId === 'string'
              && catalog.selection.providerId.startsWith('ve-'),
            maxDurationSeconds: catalog.maxDurationSeconds,
            maxAudioBytes: catalog.maxAudioBytes,
            recorder: new Recording(),
            audio: null,
            audioBase64: null,
            abort: null,
            attempting: false,
            attempt: 0,
            attemptSeq: 0,
            phase: 'requesting',
            timer: null,
            ttlTimer: null,
            retainedAt: null,
            autoSendAfter: false,
            autoRetryCount: 0,
            autoRetryTimer: null,
            detached: false,
            retainRef: null,
          }
          currentRef.current = rec
          // Keep the Session and its composer facade alive from the first
          // recording moment, so a page/session switch can finalize the audio
          // and still insert the transcript into this Session later.
          ensureRetain(rec)
          phaseRef.current = 'requesting'
          setPendingText('')
          setMessage('')
          setFeedbackKind('')
          setRetryInfo(null)
          setErrorDetail('')
          setPhase('requesting')
          startRecorder(rec)
        }

        function scheduleAutoRetry(rec, failure) {
          if (!isLiveRecord(rec)) return false
          const settings = runtime.retrySettings()
          if (rec.autoRetryCount >= settings.maxRetries) return false
          clearAutoRetryTimer(rec)
          rec.autoRetryCount += 1
          const delay = core.retryDelayMs(settings, rec.autoRetryCount)
          rec.attempting = false
          rec.phase = 'transcribing'
          if (!rec.detached) {
            phaseRef.current = 'transcribing'
            setPhase('transcribing')
            setFeedbackKind('')
            setMessage(failure && typeof failure.message === 'string' ? failure.message : '')
            setErrorDetail(failure && typeof failure.detail === 'string' ? failure.detail : '')
            setRetryInfo({ auto: true, attempt: rec.autoRetryCount, max: settings.maxRetries })
          }
          rec.autoRetryTimer = setTimeout(() => {
            rec.autoRetryTimer = null
            if (!isLiveRecord(rec)) return
            void runAttempt(rec)
          }, delay)
          return true
        }

        function handleFailure(rec, code, detail) {
          if (!isLiveRecord(rec)) return
          const message = tr(core.failureMessageKey(code))
          const failureDetail = core.normalizeFailureDetail(detail)
          if (scheduleAutoRetry(rec, { message, detail: failureDetail })) return
          if (rec.detached) {
            releaseRetain(rec)
            if (typeof runtime.notifySession === 'function') {
              runtime.notifySession(rec.sessionId, 'error',
                failureDetail ? `${message} (${failureDetail})` : message)
            }
            return
          }
          rec.attempting = false
          rec.phase = 'feedback'
          phaseRef.current = 'feedback'
          setPhase('feedback')
          setFeedbackKind('failure')
          setMessage(message)
          setRetryInfo(null)
          setErrorDetail(failureDetail)
          releaseRetain(rec)
          armTtl(rec)
        }

        function handleInsert(rec, text) {
          if (!isLiveRecord(rec)) return
          clearAudio(rec)
          rec.attempting = false
          rec.phase = 'feedback'
          if (rec.detached && !rec.autoSendAfter) {
            queueBackgroundText(rec.sessionId, text)
            releaseRetain(rec)
            return
          }
          let inserted = false
          try {
            inserted = rec.inputActions.insertText(text, rec.span) === true
          } catch (error) {
            console.error('[voice-enhance] insertText failed', error)
            inserted = false
          }
          const expectedDraft = expectedDraftAfterInsert(rec.startDraft, rec.span, text)
          if (!inserted) {
            if (rec.detached) {
              releaseRetain(rec)
              if (typeof runtime.notifySession === 'function') runtime.notifySession(rec.sessionId, 'error', tr('conflict'))
              return
            }
            phaseRef.current = 'feedback'
            setPhase('feedback')
            setPendingText(text)
            setFeedbackKind('conflict')
            setMessage(tr('conflict'))
            setRetryInfo(null)
            setErrorDetail('')
            releaseRetain(rec)
            return
          }
          const autoSendDraft = rec.autoSendAfter ? expectedDraft : null
          if (!rec.detached) {
            if (currentRef.current === rec) currentRef.current = null
            resetToIdle()
          }
          // The transcript now lives in the composer draft. Only the explicit
          // send-while-recording intent auto-submits; stop-and-recognize leaves
          // the text for the user to send. Delivery uses the retained session's
          // own input facade so it survives switching pages or sessions.
          if (rec.autoSendAfter) {
            if (typeof autoSendDraft === 'string') {
              const result = runtime.submitSessionMessage(rec.sessionId, autoSendDraft, () => { releaseRetain(rec) })
              if (!result || result.ok !== true) releaseRetain(rec)
            } else {
              releaseRetain(rec)
            }
          } else {
            releaseRetain(rec)
          }
        }

        async function runAttempt(rec) {
          if (!rec || !isLiveRecord(rec) || !rec.audioBase64) return
          ensureRetain(rec)
          clearTtl(rec)
          rec.retainedAt = null
          rec.attempting = true
          rec.attempt += 1
          rec.attemptSeq += 1
          const seq = rec.attemptSeq
          const controller = new AbortController()
          rec.abort = controller
          rec.phase = 'transcribing'
          if (!rec.detached) {
            phaseRef.current = 'transcribing'
            setPhase('transcribing')
          }
          let result
          try {
            result = await runtime.transcribe({
              audioBase64: rec.audioBase64,
              providerId: rec.providerId,
              language: rec.language,
            }, controller.signal)
          } catch (error) {
            if (!isLiveRecord(rec) || rec.attemptSeq !== seq || controller.signal.aborted) return
            rec.abort = null
            handleFailure(rec, null,
              core.normalizeFailureDetail(error instanceof Error ? error.message : String(error)))
            return
          }
          if (!isLiveRecord(rec) || rec.attemptSeq !== seq || controller.signal.aborted) return
          rec.abort = null
          if (!result || !result.ok) {
            handleFailure(rec, core.extractFailureCode(result), core.extractFailureDetail(result))
            return
          }
          const text = result.value && typeof result.value.text === 'string' ? result.value.text : ''
          if (core.isBlankText(text)) {
            if (scheduleAutoRetry(rec, { message: tr('empty'), detail: '' })) return
            if (rec.detached) {
              releaseRetain(rec)
              if (typeof runtime.notifySession === 'function') runtime.notifySession(rec.sessionId, 'error', tr('empty'))
              return
            }
            rec.attempting = false
            rec.phase = 'feedback'
            phaseRef.current = 'feedback'
            setPhase('feedback')
            setFeedbackKind('empty')
            setMessage(tr('empty'))
            setRetryInfo(null)
            setErrorDetail('')
            releaseRetain(rec)
            armTtl(rec)
            return
          }
          handleInsert(rec, text)
        }

        async function finishRecording(rec) {
          if (!rec || !isLiveRecord(rec) || rec.phase !== 'recording') return
          clearRecordingTimer(rec)
          ensureRetain(rec)
          rec.phase = 'transcribing'
          if (!rec.detached) {
            phaseRef.current = 'transcribing'
            setPhase('transcribing')
          }
          let audio
          try {
            audio = await rec.recorder.stop(rec.maxDurationSeconds)
          } catch (error) {
            if (!isLiveRecord(rec)) return
            failWithoutAudio(rec, recorderErrorText(error))
            return
          }
          if (!isLiveRecord(rec)) return
          if (!audio || audio.byteLength > rec.maxAudioBytes) {
            failWithoutAudio(rec, tr('tooLarge'))
            return
          }
          rec.audio = audio
          try {
            rec.audioBase64 = bytesToBase64(audio)
          } catch (_error) {
            rec.audio = null
            failWithoutAudio(rec, tr('failure.generic'))
            return
          }
          await runAttempt(rec)
        }

        function recordingSendClick() {
          const rec = currentRef.current
          if (!rec || rec.phase !== 'recording' || lockedRef.current) return
          rec.autoSendAfter = true
          void finishRecording(rec)
        }

        function retryTranscribe() {
          const rec = currentRef.current
          if (!rec || !rec.audio || !rec.audioBase64 || rec.attempting || !isLiveRecord(rec)) return
          phaseRef.current = 'transcribing'
          setPhase('transcribing')
          setFeedbackKind('')
          setPendingText('')
          setRetryInfo({ auto: false })
          void runAttempt(rec)
        }

        function rerecord() {
          beginRecording()
        }

        function insertPending() {
          const text = pendingText
          if (!text) return
          const action = inputActionsRef.current
          const inserted = action.insertText(text, action.captureInsertion())
          if (!inserted) return
          const rec = currentRef.current
          if (rec) currentRef.current = null
          resetToIdle()
        }

        // Mount lifetime: probes and cleanup.
        useEffect(() => {
          mountedRef.current = true
          const owner = ownerRef.current
          activeProbe = { owner, read: readProbe }
          return () => {
            mountedRef.current = false
            if (activeProbe && activeProbe.owner === owner) activeProbe = null
            cleanupActive(true)
          }
        }, [])

        // Deliver transcriptions that finished while this Session had no
        // composer. The mounted composer performs the insert so its draft
        // persistence binding stores the text.
        useEffect(() => {
          return registerBackgroundDeliverer(sessionId, (text) => {
            const action = inputActionsRef.current
            if (!action || typeof action.insertText !== 'function') return false
            try {
              if (action.insertText(text, action.captureInsertion()) !== true) return false
              if (typeof action.persistDraft === 'function') action.persistDraft()
              return true
            } catch (error) {
              console.error('[voice-enhance] pending transcript insert failed', error)
              return false
            }
          })
        }, [sessionId, locked])

        // Session switch: a late result must never touch the next session.
        useEffect(() => {
          return () => {
            cleanupActive(true)
            if (mountedRef.current) resetToIdle()
          }
        }, [sessionId])

        // Blur, hidden page, and Escape match the described lifecycle.
        useEffect(() => {
          const onBlur = () => {
            const rec = currentRef.current
            if (rec && rec.phase === 'recording') void finishRecording(rec)
          }
          const onVisibility = () => {
            const rec = currentRef.current
            if (typeof document !== 'undefined' && document.hidden) {
              if (rec && rec.phase === 'requesting') cancelCurrent()
              else if (rec && rec.phase === 'recording') void finishRecording(rec)
            } else if (rec && rec.phase === 'feedback') {
              expireIfNeeded(rec)
            }
          }
          const onKeyDown = (event) => {
            if (event.key !== 'Escape') return
            if (currentRef.current || phaseRef.current !== 'idle') {
              event.preventDefault()
              cancelCurrent()
            }
          }
          if (typeof window !== 'undefined') window.addEventListener('blur', onBlur)
          if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
          if (typeof document !== 'undefined') document.addEventListener('keydown', onKeyDown)
          return () => {
            if (typeof window !== 'undefined') window.removeEventListener('blur', onBlur)
            if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
            if (typeof document !== 'undefined') document.removeEventListener('keydown', onKeyDown)
          }
        }, [])

        const expanded = phase !== 'idle'

        useLayoutEffect(() => {
          onActiveChange(expanded)
          return () => { onActiveChange(false) }
        }, [expanded, onActiveChange])

        // While recording, light the official composer send button and cover
        // it with our own hit target. Clicking it stops the recording,
        // transcribes, and sends once the transcript has been inserted.
        useLayoutEffect(() => {
          if (phase !== 'recording' || typeof document === 'undefined') return undefined
          const root = rootRef.current
          const card = root && typeof root.closest === 'function' ? root.closest('[data-composer-card]') : null
          if (!card) return undefined
          const label = tr('recordingSend')
          let overlay = null
          let target = null
          let targetKind = 'send'
          let frame = 0
          let disposed = false

          function setHover(on) {
            if (!target) return
            if (on) target.setAttribute('data-voice-enhance-send-hover', 'true')
            else target.removeAttribute('data-voice-enhance-send-hover')
          }

          function onOverlayClick(event) {
            event.preventDefault()
            event.stopPropagation()
            recordingSendClick()
          }

          function onOverlayMouseDown(event) {
            event.preventDefault()
          }

          function onOverlayEnter() {
            setHover(true)
          }

          function onOverlayLeave() {
            setHover(false)
          }

          function onKeyDown(event) {
            if (!target || disposed) return
            if (event.key !== 'Enter' && event.key !== ' ') return
            if (document.activeElement !== target) return
            event.preventDefault()
            event.stopPropagation()
            recordingSendClick()
          }

          function detach() {
            if (typeof document !== 'undefined') document.removeEventListener('keydown', onKeyDown, true)
            if (overlay) {
              overlay.removeEventListener('click', onOverlayClick)
              overlay.removeEventListener('mousedown', onOverlayMouseDown)
              overlay.removeEventListener('mouseenter', onOverlayEnter)
              overlay.removeEventListener('mouseleave', onOverlayLeave)
              overlay.remove()
              overlay = null
            }
            if (target) {
              target.removeAttribute('data-voice-enhance-send-lit')
              target.removeAttribute('data-voice-enhance-send-hover')
              target.removeAttribute('data-voice-enhance-send-kind')
              target = null
            }
            targetKind = 'send'
          }

          function attach(button, kind) {
            target = button
            targetKind = kind
            target.setAttribute('data-voice-enhance-send-lit', 'true')
            target.setAttribute('data-voice-enhance-send-kind', kind)
            document.addEventListener('keydown', onKeyDown, true)
            overlay = document.createElement('button')
            overlay.type = 'button'
            overlay.className = 'dsh-ve-send-overlay'
            overlay.setAttribute('data-voice-enhance-send-overlay', 'true')
            overlay.setAttribute('data-voice-enhance-recording-send', 'true')
            overlay.setAttribute('data-voice-enhance-send-kind', kind)
            overlay.setAttribute('aria-label', label)
            overlay.title = label
            if (kind === 'stop') {
              // The official seat is showing the stop-generation square while
              // the Agent runs. During recording we replace that glyph with
              // the lit send arrow, so clicking it means "stop recording and
              // send", not "stop the Agent".
              const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
              svg.setAttribute('viewBox', '0 0 16 16')
              svg.setAttribute('width', '16')
              svg.setAttribute('height', '16')
              svg.setAttribute('aria-hidden', 'true')
              svg.setAttribute('focusable', 'false')
              const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
              path.setAttribute('d', OFFICIAL_SEND_ARROW_PATH)
              path.setAttribute('fill', 'currentColor')
              svg.appendChild(path)
              overlay.appendChild(svg)
            }
            overlay.addEventListener('click', onOverlayClick)
            overlay.addEventListener('mousedown', onOverlayMouseDown)
            overlay.addEventListener('mouseenter', onOverlayEnter)
            overlay.addEventListener('mouseleave', onOverlayLeave)
            document.body.appendChild(overlay)
          }

          function tick() {
            if (disposed) return
            const found = findOfficialRecordingSendTarget(card)
            const button = found ? found.button : null
            const kind = found ? found.kind : 'send'
            if (button !== target || (button && kind !== targetKind)) {
              detach()
              if (button) attach(button, kind)
            }
            if (target && overlay) {
              const rect = target.getBoundingClientRect()
              if (rect.width <= 0 || rect.height <= 0) {
                overlay.style.display = 'none'
              } else {
                overlay.style.display = 'flex'
                overlay.style.left = rect.left + 'px'
                overlay.style.top = rect.top + 'px'
                overlay.style.width = rect.width + 'px'
                overlay.style.height = rect.height + 'px'
              }
            }
            frame = requestAnimationFrame(tick)
          }

          frame = requestAnimationFrame(tick)
          return () => {
            disposed = true
            cancelAnimationFrame(frame)
            detach()
          }
        }, [phase])

        const selected = core.findSelectedProvider(snap.catalog)
        const usable = core.canUseCatalog(snap.catalog, snap.connected)
        const rec = currentRef.current

        if (!expanded) {
          const label = tr(usable ? 'start' : 'openSettings')
          return h('span', { className: 'dsh-ve-anchor', ref: rootRef },
            h('button', {
              type: 'button',
              className: 'dsh-ve-trigger',
              'data-voice-enhance': 'true',
              'data-voice-enhance-phase': 'idle',
              'data-voice-enhance-action': usable ? 'start' : 'open-settings',
              'aria-label': label,
              title: label,
              disabled: locked === true,
              onMouseDown: (event) => { event.preventDefault() },
              onClick: () => {
                if (lockedRef.current) return
                if (usable) beginRecording()
                else openSettingsOrHint()
              },
            }, micIcon(18)))
        }

        const children = []
        children.push(h('button', {
          type: 'button',
          className: 'dsh-ve-round',
          'data-voice-enhance-action': 'discard',
          'aria-label': tr('cancel'),
          title: tr('cancel'),
          onClick: cancelCurrent,
        }, closeIcon(14)))

        let statusText = message
        let detailText = ''
        let showSpinner = false
        if (phase === 'requesting' || phase === 'recording') {
          children.push(h('span', { className: 'dsh-ve-wave', 'aria-hidden': true },
            [0, 1, 2, 3, 4].map((index) => h('i', { key: index }))))
          statusText = tr(phase === 'requesting' ? 'requesting' : 'recording')
        } else if (phase === 'transcribing') {
          showSpinner = true
          if (retryInfo) {
            statusText = retryInfo.auto
              ? tr('retryingAttempt', { attempt: retryInfo.attempt, max: retryInfo.max })
              : tr('retrying')
            detailText = message
              ? (errorDetail ? `${message} — ${errorDetail}` : message)
              : errorDetail
          } else {
            statusText = tr(rec && rec.customProvider
              ? 'transcribing'
              : rec && rec.cloud ? 'transcribingCloud' : 'transcribingLocal')
          }
        } else if (phase === 'feedback') {
          detailText = errorDetail
        }

        children.push(h('span', {
          className: 'dsh-ve-msg',
          role: 'status',
          title: detailText ? `${statusText} — ${detailText}` : statusText,
        },
          showSpinner ? spinner() : null,
          h('span', { className: 'dsh-ve-msg-body' },
            h('span', { className: 'dsh-ve-msg-text' }, statusText),
            detailText
              ? h('span', {
                  className: 'dsh-ve-msg-detail',
                  'data-testid': 'voice-error-detail',
                  title: detailText,
                }, detailText)
              : null)))

        if (phase === 'recording') {
          children.push(h('button', {
            type: 'button',
            className: 'dsh-ve-round',
            'data-voice-enhance-action': 'stop',
            'aria-label': tr('stop'),
            title: tr('stop'),
            onClick: () => { if (currentRef.current) finishRecording(currentRef.current) },
          }, stopIcon(14)))
        }

        if (phase === 'feedback') {
          if (feedbackKind === 'conflict') {
            children.push(h('button', {
              type: 'button',
              className: 'dsh-ve-action dsh-ve-action--outline',
              'data-voice-enhance-action': 'insert',
              onClick: insertPending,
            }, h('span', { className: 'dsh-ve-action-label' }, tr('insert'))))
          } else if (feedbackKind !== 'info') {
            if (rec && rec.audio && rec.audioBase64) {
              children.push(h('button', {
                type: 'button',
                className: 'dsh-ve-action dsh-ve-action--outline',
                'data-voice-enhance-action': 'retry',
                onClick: retryTranscribe,
              },
              h('span', { className: 'dsh-ve-action-icon' }, retryIcon(14)),
              h('span', { className: 'dsh-ve-action-label' }, tr('retryTranscribe'))))
            }
            children.push(h('button', {
              type: 'button',
              className: 'dsh-ve-round',
              'data-voice-enhance-action': 'rerecord',
              'aria-label': tr('rerecord'),
              title: tr('rerecord'),
              onClick: rerecord,
            }, micIcon(16)))
          }
        }

        return h('div', {
          className: 'dsh-ve-row',
          ref: rootRef,
          'data-voice-enhance': 'true',
          'data-voice-enhance-phase': phase,
          'data-voice-enhance-feedback': feedbackKind,
          'data-voice-enhance-retrying': retryInfo ? 'true' : undefined,
        }, children)
      }

      function ProviderSelector(props) {
        const tr = props.tr
        const snap = useStoreValue(readiness.state.subscribe, readiness.state.get)
        const navAvailableValue = useStoreValue(runtime.navAvailable.subscribe, runtime.navAvailable.get)
        const [busy, setBusy] = useState(false)
        const [pending, setPending] = useState(null)
        const [error, setError] = useState('')
        const catalog = snap && snap.catalog ? snap.catalog : null
        const connected = !!(snap && snap.connected)
        const providers = catalog && Array.isArray(catalog.providers) ? catalog.providers : []
        const selection = catalog && catalog.selection ? catalog.selection : null
        const currentValue = selection ? (selection.mode === 'auto' ? 'auto' : selection.providerId) : 'auto'
        const selected = selection ? providers.find((provider) => provider && provider.id === selection.providerId) : null
        const shownValue = pending || currentValue
        const shownListed = shownValue === 'auto'
          || providers.some((provider) => provider && provider.id === shownValue)

        useEffect(() => {
          if (pending !== null && currentValue === pending) setPending(null)
        }, [pending, currentValue])

        async function onChange(event) {
          const value = event.target.value
          if (busy || value === currentValue || !connected) return
          setBusy(true)
          setPending(value)
          setError('')
          try {
            await runtime.configureProvider(value)
          } catch (failure) {
            setPending(null)
            setError(tr('provider.switchFailed', {
              message: failure && failure.message ? failure.message : String(failure),
            }))
          } finally {
            setBusy(false)
          }
        }

        let statusText = ''
        if (catalog && selection) {
          const name = selected ? selected.name : selection.providerId
          statusText = selection.mode === 'auto'
            ? tr('provider.autoCurrent', { name })
            : tr('provider.current', { name })
        }
        const preparation = selected && selected.preparation ? selected.preparation : null
        const failed = preparation && preparation.phase === 'failed' && typeof preparation.message === 'string'
          ? tr('provider.readinessFailed', { message: preparation.message })
          : ''
        const unavailable = !catalog
          ? (snap && snap.error ? tr('provider.unavailable') : tr('provider.loading'))
          : ''

        return h('section', {
          className: 'dsh-ve-config-section',
          'data-voice-enhance-section': 'provider',
        },
        h('div', { className: 'dsh-ve-config-head' },
          h('h3', { className: 'dsh-ve-config-title' }, tr('provider.heading')),
          h('p', { className: 'dsh-ve-config-desc' }, tr('provider.intro'))),
        h('div', { className: 'dsh-ve-config-body' },
          h('label', {
            className: 'dsh-ve-provider-row',
            htmlFor: 'dsh-ve-provider-select',
          },
          h('span', null, tr('provider.selectLabel')),
          h('select', {
            id: 'dsh-ve-provider-select',
            className: 'dsh-ve-select',
            'data-testid': 'provider-select',
            value: shownValue,
            disabled: !connected || !catalog || !selection || busy,
            onChange: (event) => { void onChange(event) },
          }, [
            h('option', { key: 'auto', value: 'auto' }, tr('provider.auto')),
            ...providers.map((provider) => h('option', {
              key: provider.id,
              value: provider.id,
            }, provider.name)),
            shownListed
              ? null
              : h('option', { key: 'missing', value: shownValue, disabled: true },
                  tr('provider.missing', { id: shownValue })),
          ])),
          busy ? h('p', { className: 'dsh-ve-config-hint', role: 'status' }, tr('provider.switching')) : null,
          statusText ? h('p', { className: 'dsh-ve-config-hint', 'data-testid': 'provider-current' }, statusText) : null,
          unavailable ? h('p', { className: 'dsh-ve-config-hint', role: 'status' }, unavailable) : null,
          failed ? h('p', { className: 'dsh-ve-config-error', role: 'status' }, failed) : null,
          error ? h('p', { className: 'dsh-ve-config-error', role: 'alert' }, error) : null,
          h('p', { className: 'dsh-ve-config-hint' }, tr('provider.customHint')),
          navAvailableValue === true
            ? h('button', {
                type: 'button',
                className: 'dsh-ve-link',
                'data-testid': 'open-voice-settings',
                onClick: () => runtime.openSettings(),
              }, tr('provider.openOfficial'))
            : null))
      }

      function ProviderManager(props) {
        const tr = props.tr
        const state = useStoreValue(runtime.subscribeConfig, runtime.getConfig) || {}
        const ready = state.status === 'ready'
        const writable = state.writable === true
        const disabled = !ready || !writable
        const providers = effectiveProviderList(state)
        const [editing, setEditing] = useState(null)
        const [busy, setBusy] = useState(false)
        const [error, setError] = useState('')
        const [notice, setNotice] = useState('')
        const [confirmIndex, setConfirmIndex] = useState(null)
        const [checkingId, setCheckingId] = useState(null)
        const [checkResults, setCheckResults] = useState({})

        useEffect(() => {
          setCheckResults({})
        }, [state.revision])

        const draft = editing ? editing.draft : null
        const isNew = editing !== null && editing.index === null
        const validationKey = draft ? validateProviderDraft(draft, providers, editing.index) : ''
        const formDisabled = disabled || busy
        const ops = draft && validationKey === ''
          ? (isNew
            ? [{ op: 'set', path: ['customProviders', String(providers.length)], value: buildNewProviderEntry(draft) }]
            : buildProviderUpdateOps(draft, state, editing.index))
          : []
        const saveDisabled = formDisabled || validationKey !== '' || ops.length === 0
        const defaults = protocolDefaults(draft ? draft.protocol : 'openai')

        function messageOf(failure) {
          return failure && failure.message ? failure.message : String(failure)
        }

        function startNew() {
          if (formDisabled) return
          setError('')
          setNotice('')
          setConfirmIndex(null)
          setEditing({ index: null, draft: makeNewProviderDraft(), touched: false })
        }

        function startEdit(index) {
          if (formDisabled) return
          const next = makeProviderEditDraft(state, index)
          if (!next) return
          setError('')
          setNotice('')
          setConfirmIndex(null)
          setEditing({ index, draft: next, touched: false })
        }

        function cancelEdit() {
          setEditing(null)
          setError('')
          setNotice('')
        }

        function update(field, value) {
          setEditing((previous) => {
            if (!previous) return previous
            return { ...previous, draft: { ...previous.draft, [field]: value }, touched: true }
          })
          setError('')
          setNotice('')
        }

        async function save() {
          if (saveDisabled) return
          setBusy(true)
          setError('')
          setNotice('')
          try {
            const saved = await runtime.mutateConfig(ops, state.revision)
            if (!saved) {
              setError(tr('providers.saveFailed'))
              return
            }
            setNotice(tr(isNew ? 'providers.added' : 'providers.updated'))
            setEditing(null)
          } catch (failure) {
            setError(tr('providers.saveError', { message: messageOf(failure) }))
          } finally {
            setBusy(false)
          }
        }

        async function clearKey() {
          if (!editing || editing.index === null || formDisabled) return
          setBusy(true)
          setError('')
          setNotice('')
          try {
            const cleared = await runtime.mutateConfig(
              [{ op: 'unset', path: ['customProviders', String(editing.index), 'apiKey'] }],
              state.revision,
            )
            if (!cleared) {
              setError(tr('providers.saveFailed'))
              return
            }
            setEditing((previous) => previous
              ? { ...previous, draft: { ...previous.draft, apiKey: '' } }
              : previous)
            setNotice(tr('config.clearKeyDone'))
          } catch (failure) {
            setError(tr('providers.saveError', { message: messageOf(failure) }))
          } finally {
            setBusy(false)
          }
        }

        async function remove(index) {
          if (disabled || busy) return
          const removed = providers[index]
          setBusy(true)
          setError('')
          setNotice('')
          try {
            const deleted = await runtime.mutateConfig(
              [{ op: 'unset', path: ['customProviders', String(index)] }],
              state.revision,
            )
            if (!deleted) {
              setError(tr('providers.deleteFailed'))
              return
            }
            setConfirmIndex(null)
            setEditing((previous) => {
              if (!previous || previous.index === null) return previous
              if (previous.index === index) return null
              if (previous.index > index) return { ...previous, index: previous.index - 1 }
              return previous
            })
            if (removed && typeof runtime.selectedProviderId === 'function'
              && runtime.selectedProviderId() === removed.id) {
              try {
                await runtime.configureProvider('auto')
              } catch (failure) {
                console.warn('[voice-enhance] could not reset removed provider selection', failure)
              }
            }
            setNotice(tr('providers.deleted'))
          } catch (failure) {
            setError(tr('providers.saveError', { message: messageOf(failure) }))
          } finally {
            setBusy(false)
          }
        }

        async function checkProvider(provider) {
          if (!ready || busy || checkingId !== null || !provider) return
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(new Error('connectivity check timed out')), 65_000)
          setCheckingId(provider.id)
          setCheckResults((previous) => {
            if (!Object.prototype.hasOwnProperty.call(previous, provider.id)) return previous
            const next = { ...previous }
            delete next[provider.id]
            return next
          })
          setError('')
          setNotice('')
          try {
            const result = await runtime.transcribe({
              audioBase64: probeAudioBase64(),
              providerId: provider.id,
              language: 'auto',
            }, controller.signal)
            if (result && result.ok === true) {
              setCheckResults((previous) => ({ ...previous, [provider.id]: { ok: true } }))
              return
            }
            if (core.isNoSpeechProbeFailure(result)) {
              setCheckResults((previous) => ({
                ...previous,
                [provider.id]: { ok: true, noSpeech: true },
              }))
              return
            }
            const code = core.extractFailureCode(result)
            const reasonKey = code === 'api-key-invalid' ? 'providers.checkReasonAuth'
              : code === 'quota-exceeded' ? 'providers.checkReasonQuota'
                : code === 'rate-limited' ? 'providers.checkReasonRate'
                  : code === 'timeout' ? 'providers.checkReasonTimeout'
                    : code === 'service-unavailable' ? 'providers.checkReasonNetwork'
                      : code === 'invalid-audio' ? 'providers.checkReasonAudio'
                        : 'providers.checkReasonGeneric'
            setCheckResults((previous) => ({
              ...previous,
              [provider.id]: { ok: false, reasonKey, detail: core.extractFailureDetail(result) },
            }))
          } catch (failure) {
            const timedOut = !!failure && (failure.name === 'AbortError'
              || failure.code === 'timeout' || failure.code === 'ETIMEDOUT')
            const detail = core.normalizeFailureDetail(
              failure && typeof failure.message === 'string' ? failure.message : '')
            setCheckResults((previous) => ({
              ...previous,
              [provider.id]: {
                ok: false,
                reasonKey: timedOut ? 'providers.checkReasonTimeout' : 'providers.checkReasonGeneric',
                detail,
              },
            }))
          } finally {
            clearTimeout(timer)
            setCheckingId(null)
          }
        }

        function inputField(key, labelKey, placeholder, extra) {
          const options = extra || {}
          const id = 'dsh-ve-provider-' + key
          return h('label', { className: 'dsh-ve-field', htmlFor: id },
            h('span', null, tr(labelKey)),
            h('input', {
              id,
              type: options.type || 'text',
              className: 'dsh-ve-input',
              'data-testid': 'provider-form-' + key,
              value: draft && draft[key] != null ? draft[key] : '',
              placeholder,
              disabled: formDisabled,
              spellCheck: false,
              autoComplete: options.autoComplete || 'off',
              inputMode: options.inputMode,
              onChange: (event) => update(key, event.target.value),
            }))
        }

        const protocolSelect = h('label', { className: 'dsh-ve-field', htmlFor: 'dsh-ve-provider-protocol' },
          h('span', null, tr('providers.protocol')),
          h('select', {
            id: 'dsh-ve-provider-protocol',
            className: 'dsh-ve-select',
            'data-testid': 'provider-form-protocol',
            value: draft ? draft.protocol : 'openai',
            disabled: formDisabled,
            onChange: (event) => update('protocol', event.target.value === 'dashscope' ? 'dashscope' : 'openai'),
          }, PROVIDER_PROTOCOLS.map((protocol) => h('option', { key: protocol, value: protocol },
            tr(protocolLabelKey(protocol))))))

        const keyModeSelect = h('label', { className: 'dsh-ve-field', htmlFor: 'dsh-ve-provider-apiKeyMode' },
          h('span', null, tr('providers.keyMode')),
          h('select', {
            id: 'dsh-ve-provider-apiKeyMode',
            className: 'dsh-ve-select',
            'data-testid': 'provider-form-apiKeyMode',
            value: draft ? draft.apiKeyMode : 'env',
            disabled: formDisabled,
            onChange: (event) => update('apiKeyMode', event.target.value === 'value' ? 'value' : 'env'),
          },
          h('option', { value: 'env' }, tr('providers.keyModeEnv')),
          h('option', { value: 'value' }, tr('providers.keyModeValue'))))

        const formNode = draft
          ? h('div', { className: 'dsh-ve-provider-form', 'data-testid': 'provider-form' },
              h('div', { className: 'dsh-ve-provider-form-head' },
                h('h4', { className: 'dsh-ve-provider-form-title' },
                  tr(isNew ? 'providers.newHeading' : 'providers.editHeading'))),
              h('div', { className: 'dsh-ve-config-grid' },
                inputField('name', 'providers.name', tr('providers.namePlaceholder')),
                protocolSelect,
                inputField('baseUrl', 'config.baseUrl', defaults.baseUrl, { inputMode: 'url' }),
                inputField('model', 'config.model', defaults.model),
                keyModeSelect,
                draft.apiKeyMode === 'value'
                  ? inputField('apiKey', 'providers.apiKey', tr('providers.apiKeyPlaceholder'), {
                      type: 'password',
                      autoComplete: 'new-password',
                    })
                  : inputField('apiKeyEnv', 'config.apiKeyEnv', defaults.apiKeyEnv)),
              h('p', { className: 'dsh-ve-config-hint' }, tr('config.defaultsHint')),
              h('p', { className: 'dsh-ve-config-hint' },
                tr(draft.apiKeyMode === 'value' ? 'providers.keyValueHint' : 'providers.keyEnvHint')),
              !isNew && draft.apiKeyMode === 'value'
                ? h('div', { className: 'dsh-ve-config-actions' },
                    h('button', {
                      type: 'button',
                      className: 'dsh-ve-link',
                      'data-testid': 'provider-form-clear-key',
                      disabled: formDisabled,
                      onClick: () => { void clearKey() },
                    }, tr('config.clearKey')))
                : null,
              editing && editing.touched && validationKey
                ? h('p', { className: 'dsh-ve-config-error', role: 'alert' }, tr(validationKey))
                : null,
              h('div', { className: 'dsh-ve-provider-form-actions' },
                h('button', {
                  type: 'button',
                  className: 'dsh-ve-btn dsh-ve-btn--primary dsh-ve-btn--small',
                  'data-testid': 'provider-form-save',
                  disabled: saveDisabled,
                  'aria-busy': busy ? 'true' : undefined,
                  onClick: () => { void save() },
                }, busy ? tr('config.saving') : tr('providers.save')),
                h('button', {
                  type: 'button',
                  className: 'dsh-ve-btn dsh-ve-btn--small',
                  'data-testid': 'provider-form-cancel',
                  disabled: busy,
                  onClick: cancelEdit,
                }, tr('providers.cancel'))))
          : null

        const listNode = !ready
          ? null
          : providers.length === 0
            ? h('p', { className: 'dsh-ve-config-hint' }, tr('providers.empty'))
            : h('div', { className: 'dsh-ve-provider-list' },
                providers.map((entry, index) => {
                  const view = effectiveProvider(entry)
                  const confirming = confirmIndex === index
                  const actionDisabled = disabled || busy
                  const checkingThis = checkingId === view.id
                  const check = checkResults[view.id]
                  return h('div', {
                    key: view.id,
                    className: 'dsh-ve-provider-card',
                    'data-voice-enhance-provider': view.id,
                  },
                  h('div', { className: 'dsh-ve-provider-card-head' },
                    h('div', { className: 'dsh-ve-provider-card-title' },
                      h('span', { className: 'dsh-ve-provider-name' }, view.name),
                      h('span', { className: 'dsh-ve-badge' }, tr(protocolLabelKey(view.protocol)))),
                    h('div', { className: 'dsh-ve-provider-actions' },
                      confirming
                        ? [
                            h('button', {
                              key: 'confirm',
                              type: 'button',
                              className: 'dsh-ve-btn dsh-ve-btn--small dsh-ve-btn--danger',
                              'data-testid': 'provider-confirm-delete',
                              disabled: actionDisabled,
                              onClick: () => { void remove(index) },
                            }, tr('providers.confirm')),
                            h('button', {
                              key: 'cancel',
                              type: 'button',
                              className: 'dsh-ve-btn dsh-ve-btn--small',
                              'data-testid': 'provider-cancel-delete',
                              disabled: busy,
                              onClick: () => setConfirmIndex(null),
                            }, tr('providers.cancel')),
                          ]
                        : [
                            h('button', {
                              key: 'check',
                              type: 'button',
                              className: 'dsh-ve-btn dsh-ve-btn--small',
                              'data-testid': 'provider-check',
                              disabled: !ready || busy || checkingId !== null,
                              'aria-busy': checkingThis ? 'true' : undefined,
                              onClick: () => { void checkProvider(view) },
                            }, checkingThis ? tr('providers.checking') : tr('providers.check')),
                            h('button', {
                              key: 'edit',
                              type: 'button',
                              className: 'dsh-ve-btn dsh-ve-btn--small',
                              'data-testid': 'provider-edit',
                              disabled: actionDisabled,
                              onClick: () => startEdit(index),
                            }, tr('providers.edit')),
                            h('button', {
                              key: 'delete',
                              type: 'button',
                              className: 'dsh-ve-btn dsh-ve-btn--small dsh-ve-btn--danger',
                              'data-testid': 'provider-delete',
                              disabled: actionDisabled,
                              onClick: () => {
                                setConfirmIndex(index)
                                setError('')
                                setNotice('')
                                setEditing((previous) => (
                                  previous && previous.index === index ? null : previous
                                ))
                              },
                            }, tr('providers.delete')),
                          ])),
                  confirming
                    ? h('p', { className: 'dsh-ve-config-hint' },
                        tr('providers.confirmDelete', { name: view.name }))
                    : null,
                  h('p', { className: 'dsh-ve-config-hint' }, `${view.baseUrl} · ${view.model}`),
                  h('p', { className: 'dsh-ve-config-hint' },
                    tr(view.apiKeyMode === 'value' ? 'providers.keyValueSummary' : 'providers.keyEnvSummary',
                      { name: view.apiKeyEnv })),
                  check
                    ? h('p', {
                        className: check.ok ? 'dsh-ve-config-notice' : 'dsh-ve-config-error',
                        role: 'status',
                        'data-testid': 'provider-check-result',
                      }, check.ok
                        ? tr(check.noSpeech ? 'providers.checkOkNoSpeech' : 'providers.checkOk')
                        : tr('providers.checkFail', {
                            reason: check.detail
                              ? `${tr(check.reasonKey)} — ${check.detail}`
                              : tr(check.reasonKey),
                          }))
                    : null)
                }))

        return h('section', {
          className: 'dsh-ve-config-section',
          'data-voice-enhance-section': 'providers',
        },
        h('div', { className: 'dsh-ve-config-head' },
          h('h3', { className: 'dsh-ve-config-title' }, tr('providers.heading')),
          h('p', { className: 'dsh-ve-config-desc' }, tr('providers.intro'))),
        h('div', { className: 'dsh-ve-config-body' },
          !ready ? h('p', { className: 'dsh-ve-config-hint', role: 'status' }, tr('config.loading')) : null,
          ready && !writable
            ? h('p', { className: 'dsh-ve-config-hint', role: 'status' }, tr('config.readonly'))
            : null,
          error ? h('p', { className: 'dsh-ve-config-error', role: 'alert' }, error) : null,
          notice ? h('p', { className: 'dsh-ve-config-notice', role: 'status' }, notice) : null,
          formNode,
          listNode,
          providers.length > 0
            ? h('p', { className: 'dsh-ve-config-hint' }, tr('providers.checkHint'))
            : null,
          !editing
            ? h('div', { className: 'dsh-ve-config-actions' },
                h('button', {
                  type: 'button',
                  className: 'dsh-ve-btn dsh-ve-btn--small',
                  'data-testid': 'provider-add',
                  disabled: formDisabled,
                  onClick: startNew,
                }, tr('providers.add')))
            : null))
      }

      function VoiceEnhanceSettings(props) {
        const tr = makeTranslator(props.t)
        const state = useStoreValue(runtime.subscribeConfig, runtime.getConfig) || {}
        const ready = state.status === 'ready'
        const writable = state.writable === true
        const initial = makeConfigDraft(state)
        const initialKey = JSON.stringify(initial)
        const [draft, setDraft] = useState(() => initial)
        const [dirty, setDirty] = useState(false)
        const [busy, setBusy] = useState(false)
        const [error, setError] = useState('')
        const [notice, setNotice] = useState('')
        const dirtyRef = useRef(false)
        dirtyRef.current = dirty

        useEffect(() => {
          if (!dirtyRef.current) setDraft(makeConfigDraft(state))
        }, [state.revision, initialKey])

        const validationErrorKey = validateConfigDraft(draft)
        const ops = validationErrorKey ? [] : buildRetryOps(draft, initial)
        const disabled = !ready || !writable || busy
        const saveDisabled = disabled || validationErrorKey !== '' || ops.length === 0
        const preview = retryPreview(draft, state)

        function update(field, value) {
          setDraft((previous) => ({ ...previous, [field]: value }))
          setDirty(true)
          setError('')
          setNotice('')
        }

        async function onSave() {
          if (saveDisabled) return
          setBusy(true)
          setError('')
          setNotice('')
          try {
            const saved = await runtime.mutateConfig(ops, state.revision)
            if (!saved) {
              setError(tr('config.saveFailed'))
              return
            }
            setDraft(makeConfigDraft(runtime.getConfig()))
            setDirty(false)
            setNotice(tr('config.saved'))
          } catch (failure) {
            setError(tr('config.saveError', {
              message: failure && failure.message ? failure.message : String(failure),
            }))
          } finally {
            setBusy(false)
          }
        }

        function textInput(field, options) {
          const id = 'dsh-ve-config-' + field.key
          const extra = options || {}
          return h('label', {
            key: field.key,
            className: 'dsh-ve-field',
            htmlFor: id,
          },
          h('span', null, tr(field.label)),
          h('input', {
            id,
            type: extra.type || 'text',
            className: 'dsh-ve-input',
            'data-testid': 'config-' + field.key,
            value: draft[field.key] == null ? '' : draft[field.key],
            placeholder: field.placeholder,
            disabled,
            spellCheck: false,
            autoComplete: extra.autoComplete || 'off',
            inputMode: extra.inputMode,
            onChange: (event) => update(field.key, event.target.value),
          }))
        }

        return h('div', {
          className: 'dsh-ve-config',
          'data-voice-enhance-config': 'true',
        },
        h(ProviderSelector, { tr }),
        h(ProviderManager, { tr }),
        h('section', {
          className: 'dsh-ve-config-section',
          'data-voice-enhance-section': 'retry',
        },
        h('div', { className: 'dsh-ve-config-head' },
          h('h3', { className: 'dsh-ve-config-title' }, tr('config.retryHeading')),
          h('p', { className: 'dsh-ve-config-desc' }, tr('config.retryIntro'))),
        h('div', { className: 'dsh-ve-config-body' },
          h('div', { className: 'dsh-ve-config-grid' },
            RETRY_FIELDS.map((field) => textInput(field, {
              inputMode: field.integer ? 'numeric' : 'decimal',
            }))),
          h('p', { className: 'dsh-ve-config-hint', 'data-testid': 'retry-summary' },
            tr('config.retrySummary', {
              max: preview.maxRetries,
              initial: preview.initialDelayMs,
              factor: preview.backoffFactor,
              maxDelay: preview.maxDelayMs,
              jitterPct: Math.round(preview.jitterRatio * 100),
            })),
          h('p', { className: 'dsh-ve-config-hint' }, tr('config.defaultsHint')),
          )),
        h('div', { className: 'dsh-ve-config-footer' },
          h('div', { className: 'dsh-ve-config-actions' },
            h('button', {
              type: 'button',
              className: 'dsh-ve-btn dsh-ve-btn--primary',
              'data-testid': 'config-save',
              disabled: saveDisabled,
              'aria-busy': busy ? 'true' : undefined,
              onClick: () => { void onSave() },
            }, busy ? tr('config.saving') : tr('config.save'))),
          notice ? h('p', { className: 'dsh-ve-config-notice', role: 'status' }, notice) : null,
          error ? h('p', { className: 'dsh-ve-config-error', role: 'alert' }, error) : null,
          validationErrorKey
            ? h('p', { className: 'dsh-ve-config-error', role: 'alert' }, tr(validationErrorKey))
            : null,
          h('p', { className: 'dsh-ve-config-hint' }, tr('config.footer'))))
      }

      return { VoiceEnhanceInput, VoiceEnhanceSettings }
    }

    // ---- Client plugin --------------------------------------------------------
    const inject = ['remote', 'slots', 'locale', 'sessions', 'configForms']

    async function apply(ctx) {
      const disposeStyle = injectStyles()
      ctx.effect(() => disposeStyle)

      ctx.effect(() => {
        const disposeZh = ctx.locale.register(NS, 'zh', STRINGS.zh)
        const disposeEn = ctx.locale.register(NS, 'en', STRINGS.en)
        return () => {
          try { disposeZh() } catch (_error) { /* ignore */ }
          try { disposeEn() } catch (_error) { /* ignore */ }
        }
      })

      const navAvailable = makeStore(false)
      // Optional service: presence only controls whether the settings link is shown.
      ctx.inject(['pluginNavigation'], (scope) => {
        navAvailable.set(true)
        scope.effect(() => () => { navAvailable.set(false) })
      })

      let configForm
      try {
        configForm = ctx.configForms && typeof ctx.configForms.get === 'function'
          ? ctx.configForms.get(CONFIG_NAMESPACE)
          : undefined
      } catch (error) {
        console.error('[voice-enhance] could not open the plugin config form', error)
      }
      const unavailableConfig = Object.freeze({
        status: 'unavailable',
        value: undefined,
        base: undefined,
        user: undefined,
        revision: undefined,
        writable: false,
      })
      const subscribeConfig = configForm && typeof configForm.subscribe === 'function'
        ? (listener) => configForm.subscribe(listener)
        : () => () => {}
      const getConfig = configForm && typeof configForm.getSnapshot === 'function'
        ? () => configForm.getSnapshot()
        : () => unavailableConfig
      const mutateConfig = (ops, revision) => (
        configForm && typeof configForm.mutate === 'function'
          ? configForm.mutate(ops, revision)
          : Promise.resolve(false)
      )

      await ctx.inject(['remote.speech', 'slots', 'locale'], (scope) => {
        const readiness = createReadiness(scope.remote)
        scope.effect(() => () => { void readiness.dispose() })

        const runtime = {
          readiness,
          navAvailable,
          subscribeConfig,
          getConfig,
          mutateConfig,
          retrySettings() {
            try {
              return retrySettingsFromState(getConfig())
            } catch (error) {
              console.warn('[voice-enhance] could not read retry settings', error)
              return core.normalizeRetrySettings(null)
            }
          },
          selectedProviderId() {
            const current = readiness.state.get()
            const selection = current && current.catalog && current.catalog.selection
            return selection && selection.mode === 'explicit' ? selection.providerId : null
          },
          async configureProvider(providerId) {
            const result = await scope.remote.speech.configure({ providerId })
            if (!result || result.ok !== true) {
              const detail = result && result.error && typeof result.error.message === 'string'
                ? result.error.message
                : 'speech configure failed'
              throw new Error(detail)
            }
            return true
          },
          transcribe: (request, signal) => scope.remote.speech.transcribe(request, signal),
          retainSession(sessionId) {
            try {
              const sessions = ctx.sessions
              if (!sessions || typeof sessions.retain !== 'function' || !sessionId) return null
              return sessions.retain(sessionId, { source: 'voiceEnhance', facets: { conversation: true } })
            } catch (error) {
              console.warn('[voice-enhance] retain session failed', error)
              return null
            }
          },
          notifySession(sessionId, level, text) {
            try {
              const sessions = ctx.sessions
              const actx = sessions && typeof sessions.scope === 'function' ? sessions.scope(sessionId) : undefined
              const conversation = actx && typeof actx.get === 'function' ? actx.get('conversation') : undefined
              const input = conversation && conversation.input && typeof conversation.input.for === 'function'
                ? conversation.input.for(actx)
                : undefined
              if (input && typeof input.notify === 'function') input.notify(level, text)
            } catch (error) {
              console.warn('[voice-enhance] notify session failed', error)
            }
          },
          /**
           * Deliver an auto-send for a recording started with the lit send
           * button. The transcript has already been inserted into the draft by
           * the shell owner. Resolve the retained session's own input facade so
           * the submission survives the conversation view unmounting or the
           * user switching pages; keep the session retained until the
           * submission settles.
           */
          submitSessionMessage(sessionId, expectedDraft, onSettled) {
            const settled = typeof onSettled === 'function' ? onSettled : () => {}
            let done = false
            const finish = () => {
              if (done) return
              done = true
              try { if (unsubscribe) unsubscribe() } catch (_error) { /* ignore */ }
              if (settleTimer) clearTimeout(settleTimer)
              if (startTimer) clearTimeout(startTimer)
              try { settled() } catch (error) { console.warn('[voice-enhance] submit settle callback failed', error) }
            }
            let unsubscribe = null
            let settleTimer = null
            let startTimer = null
            try {
              const sessions = ctx.sessions
              if (!sessions || typeof sessions.scope !== 'function') {
                finish()
                return { ok: false, reason: 'sessions-unavailable' }
              }
              const actx = sessions.scope(sessionId)
              if (!actx) {
                finish()
                return { ok: false, reason: 'session-scope-unavailable' }
              }
              const conversation = actx.get('conversation')
              if (!conversation || !conversation.input || typeof conversation.input.for !== 'function') {
                finish()
                return { ok: false, reason: 'conversation-unavailable' }
              }
              const input = conversation.input.for(actx)
              const state = input.state
              const snapshot = state && typeof state.getSnapshot === 'function' ? state.getSnapshot() : null
              if (!snapshot || snapshot.draft !== expectedDraft) {
                finish()
                return { ok: false, reason: 'draft-mismatch' }
              }
              if (snapshot.phase !== 'plain' && snapshot.phase !== 'claimed') {
                finish()
                return { ok: false, reason: 'input-not-ready' }
              }
              const session = typeof sessions.sessionOf === 'function' ? sessions.sessionOf(actx) : undefined
              const sessionSnapshot = session && typeof session.getSnapshot === 'function' ? session.getSnapshot() : undefined
              const running = sessionSnapshot ? sessionSnapshot.running === true : false
              const subagent = sessionSnapshot ? sessionSnapshot.subagent : null
              const steeringAvailable = subagent === null
                || !!(subagent && subagent.address && subagent.address.mode === 'continuable')
              let mode = 'queue'
              if (running && steeringAvailable) {
                const forms = ctx.configForms
                const form = forms && typeof forms.get === 'function' ? forms.get('ui-conversation') : undefined
                const value = form && typeof form.getSnapshot === 'function' ? form.getSnapshot().value : undefined
                const preferred = value && value.busyEnter
                if (preferred !== 'queue' && preferred !== 'steer') {
                  finish()
                  return { ok: false, reason: 'busy-enter-preference-unavailable' }
                }
                mode = preferred
              }
              const busy = (phase) => phase === 'adjudicating' || phase === 'submitting' || phase === 'sending'
              let sawBusy = false
              const check = () => {
                const next = state.getSnapshot()
                if (busy(next.phase)) {
                  sawBusy = true
                  return
                }
                if (sawBusy || next.draft !== expectedDraft) finish()
              }
              if (state && typeof state.subscribe === 'function') {
                unsubscribe = state.subscribe(check)
                input.submit(mode, 'click')
                check()
                startTimer = setTimeout(() => {
                  const next = state.getSnapshot()
                  if (!sawBusy && next.draft === expectedDraft) finish()
                }, 2000)
                settleTimer = setTimeout(finish, 30000)
              } else {
                input.submit(mode, 'click')
                settleTimer = setTimeout(finish, 5000)
              }
              return { ok: true, mode }
            } catch (error) {
              console.error('[voice-enhance] background submit failed', error)
              finish()
              return { ok: false, reason: 'submit-failed' }
            }
          },
          openSettings() {
            try {
              const nav = ctx.get('pluginNavigation')
              if (nav && typeof nav.openBundle === 'function') nav.openBundle(OFFICIAL_BUNDLE_ID)
            } catch (error) {
              console.error('[voice-enhance] open voice settings failed', error)
            }
          },
        }
        const { VoiceEnhanceInput, VoiceEnhanceSettings } = createComponents(runtime)

        scope.slots.inject('conversation.input.activity', () => {
          try {
            return scope.slots.register({
              name: 'conversation.input.activity',
              priority: -1,
              locale: NS,
            }, VoiceEnhanceInput)
          } catch (error) {
            console.error('[voice-enhance] could not shadow the activity slot', error)
            return () => {}
          }
        })

        scope.slots.inject('plugins.bundle.config', () => {
          try {
            return scope.slots.register({
              name: 'plugins.bundle.config',
              key: BUNDLE_ID,
              locale: NS,
            }, VoiceEnhanceSettings)
          } catch (error) {
            console.error('[voice-enhance] could not register the plugin config card', error)
            return () => {}
          }
        })

      })
    }

    return { inject, apply }
  },
});

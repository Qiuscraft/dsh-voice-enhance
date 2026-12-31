/**
 * Host entry for the `voice-enhance` bundle.
 *
 * Registers one speech provider per user-created custom provider. Each entry
 * selects either the DashScope protocol or the OpenAI-compatible Audio
 * Transcriptions protocol. The provider list is volatile: adding, editing, or
 * removing an entry updates registrations without remounting this plugin.
 */
import z from '@deepseek-ai/schemastery'
import { SpeechTranscriptionError } from '@deepseek-ai/dsh-experimental-speech-to-text'
import { transcribeProvider } from './provider.js'

export const name = 'voice-enhance'
export const inject = ['speechToText']

const DEFAULTS = Object.freeze({
  retryMax: 5,
  retryInitialDelayMs: 500,
  retryBackoffFactor: 2,
  retryMaxDelayMs: 10000,
  retryJitterRatio: 0.1,
})

const ProviderConfig = z.object({
  id: z.string().min(1).required(),
  name: z.string().min(1).required(),
  protocol: z.union(['openai', 'dashscope']).default('openai'),
  baseUrl: z.string().default(''),
  model: z.string().default(''),
  apiKeyMode: z.union(['env', 'value']).default('env'),
  apiKeyEnv: z.string().default(''),
  apiKey: z.string().role('secret'),
})

/**
 * All fields are volatile so the plugin page can save them without a Host
 * restart. Retry fields are read by the browser bundle; customProviders drives
 * the dynamic speech-provider registrations.
 */
export const Config = z.object({
  customProviders: z.array(ProviderConfig).default([]).volatile(),
  retryMax: z.natural().max(50).default(DEFAULTS.retryMax).volatile(),
  retryInitialDelayMs: z.natural().max(60000).default(DEFAULTS.retryInitialDelayMs).volatile(),
  retryBackoffFactor: z.number().min(1).max(10).default(DEFAULTS.retryBackoffFactor).volatile(),
  retryMaxDelayMs: z.natural().max(300000).default(DEFAULTS.retryMaxDelayMs).volatile(),
  retryJitterRatio: z.number().min(0).max(1).default(DEFAULTS.retryJitterRatio).volatile(),
})

function currentProviders(config) {
  const source = config ? config.customProviders : undefined
  const raw = source && typeof source.get === 'function' ? source.get() : source
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const providers = []
  for (const candidate of raw) {
    if (!candidate || typeof candidate !== 'object') continue
    const id = typeof candidate.id === 'string' ? candidate.id.trim() : ''
    if (id === '' || id === 'auto' || seen.has(id)) continue
    seen.add(id)
    providers.push({
      id,
      name: typeof candidate.name === 'string' && candidate.name.trim() !== '' ? candidate.name.trim() : id,
      protocol: candidate.protocol,
      baseUrl: candidate.baseUrl,
      model: candidate.model,
      apiKeyMode: candidate.apiKeyMode,
      apiKeyEnv: candidate.apiKeyEnv,
      apiKey: candidate.apiKey,
    })
  }
  return providers
}

export function apply(ctx, config) {
  /** @type {Map<string, {name: string, dispose: () => Promise<void> | void}>} */
  const registrations = new Map()
  let disposed = false
  let chain = Promise.resolve()

  const providerById = (id) => currentProviders(config).find((provider) => provider.id === id)

  const registerOne = (entry) => {
    if (disposed) return null
    try {
      const dispose = ctx.speechToText.register({
        info: {
          id: entry.id,
          name: entry.name,
          location: 'cloud',
          languages: ['auto'],
        },
        transcribe: (input, signal) => {
          const current = providerById(entry.id)
          if (!current) {
            return Promise.reject(new SpeechTranscriptionError(
              'service-unavailable',
              `Speech provider "${entry.id}" is no longer configured`,
            ))
          }
          return transcribeProvider(current, input, signal, { env: process.env })
        },
      })
      return { name: entry.name, dispose }
    } catch (error) {
      console.error(`[voice-enhance] could not register speech provider "${entry.id}"`, error)
      return null
    }
  }

  const reconcile = async () => {
    if (disposed) return
    const desired = currentProviders(config)
    const desiredById = new Map(desired.map((provider) => [provider.id, provider]))
    const removals = []
    for (const [id, registration] of Array.from(registrations)) {
      const next = desiredById.get(id)
      if (next && next.name === registration.name) continue
      registrations.delete(id)
      removals.push(Promise.resolve()
        .then(() => registration.dispose())
        .catch((error) => console.error(`[voice-enhance] could not unregister speech provider "${id}"`, error)))
    }
    if (removals.length > 0) await Promise.allSettled(removals)
    if (disposed) return
    for (const entry of desired) {
      if (registrations.has(entry.id)) continue
      const registration = registerOne(entry)
      if (registration) registrations.set(entry.id, registration)
    }
  }

  const schedule = () => {
    chain = chain
      .then(reconcile)
      .catch((error) => { console.error('[voice-enhance] provider reconciliation failed', error) })
  }

  ctx.effect(() => {
    const off = ctx.on('loader/volatile-update', schedule)
    schedule()
    return async () => {
      disposed = true
      try { off() } catch (_error) { /* already detached */ }
      await chain.catch(() => {})
      const pending = Array.from(registrations.values())
      registrations.clear()
      await Promise.allSettled(pending.map((registration) => Promise.resolve()
        .then(() => registration.dispose())
        .catch((error) => console.error('[voice-enhance] provider cleanup failed', error))))
    }
  }, 'voice-enhance: custom providers')
}

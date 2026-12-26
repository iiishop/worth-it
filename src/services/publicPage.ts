import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { publicUrl } from './shareText'

export const timeoutMs = 8000
const maxBytes = 2 * 1024 * 1024

function isChallenge(url: URL) {
  return /(?:^|[./_-])(?:login|signin|passport|captcha|verify|challenge|punish|auth)(?:[./_-]|$)/i
    .test(url.hostname + url.pathname)
}

type Page = { html: string; url: string } | 'blocked' | 'network' | 'no_metadata'

async function androidPage(url: URL, signal: AbortSignal, hops = 0): Promise<Page> {
  const response = await CapacitorHttp.get({
    url: url.href, responseType: 'text', disableRedirects: true,
    connectTimeout: timeoutMs, readTimeout: timeoutMs,
  })
  // The native bridge cannot cancel an in-flight GET. Never act on a late reply.
  if (signal.aborted) return 'network'
  if (response.url !== url.href) return 'blocked'
  const { status, data, headers } = response
  if (status >= 300 && status < 400) {
    const location = Object.entries(headers).find(([key]) => key.toLowerCase() === 'location')?.[1]
    const next = location && publicUrl(location, url.href)
    if (!next || hops >= 3 || isChallenge(next) ||
        (url.protocol === 'https:' && next.protocol !== 'https:')) return 'blocked'
    return androidPage(next, signal, hops + 1)
  }
  if (status === 401 || status === 403 || status === 429) return 'blocked'
  if (status < 200 || status >= 300) return 'network'
  if (typeof data !== 'string' || data.length > maxBytes) return 'no_metadata'
  return { html: data, url: url.href }
}

async function webPage(url: URL, signal: AbortSignal): Promise<Page> {
  const response = await fetch(url.href, {
    credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'manual', signal,
  })
  // Browsers hide Location on manual cross-origin redirects. Do not retry blindly.
  if (response.redirected || response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400) ||
      [401, 403, 429].includes(response.status)) return 'blocked'
  if (!response.ok) return 'network'
  const reader = response.body?.getReader()
  if (!reader) return 'no_metadata'
  let bytes = 0
  let html = ''
  const decoder = new TextDecoder()
  while (!signal.aborted) {
    const { done, value } = await reader.read()
    if (done) return { html: html + decoder.decode(), url: url.href }
    bytes += value.byteLength
    if (bytes > maxBytes) {
      void reader.cancel().catch(() => {})
      return 'no_metadata'
    }
    html += decoder.decode(value, { stream: true })
  }
  return 'network'
}

export function fetchPage(sourceUrl: string, signal: AbortSignal): Promise<Page> {
  const url = publicUrl(sourceUrl)
  if (!url || isChallenge(url)) return Promise.resolve('blocked')
  url.hash = ''
  return Capacitor.getPlatform() === 'android' ? androidPage(url, signal) : webPage(url, signal)
}

import type { Currency } from '../domain/currency'
import { requiresLogin } from './accessNotice'
import { publicUrl, parseAmount } from './shareText'

export interface PageMetadata {
  title?: string
  imageUrl?: string
  /** Public Product offer in target minor units. This is independent of the share's priceHint. */
  currentPrice?: number
  priceCurrency?: Currency
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value]
}

function firstProduct(root: DocumentFragment): Record<string, unknown> {
  for (const script of root.querySelectorAll('script[type="application/ld+json" i]')) {
    let data: unknown
    try {
      data = JSON.parse(script.textContent ?? '')
    } catch {
      continue // A malformed snippet must not mask later snippets or OG tags.
    }
    for (const node of list(data)) {
      for (const item of [node, ...list(fields(node)['@graph'])]) {
        const types = list(fields(item)['@type'])
        if (types.some(t => t === 'Product' || t === 'https://schema.org/Product')) return fields(item)
      }
    }
  }
  return {}
}

function clean(value: unknown) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, 256) : ''
}

const challengeRedirect = /\blocation\s*(?:(?:\.\s*href\s*)?=|\.\s*(?:replace|assign)\s*\()\s*["'][^"']*(?:passport|login|signin|captcha|verify|challenge)/i

function hasAccessNotice(root: DocumentFragment) {
  // Keep inline fragments together, but don't let an adjacent button supply
  // the object of an unrelated prompt. The template is detached and inert.
  for (const node of root.querySelectorAll('script,style,title')) node.remove()
  const text = root.textContent ?? ''
  if (/验证码|安全验证|人机验证|拖动滑块|滑动验证|完成验证|verify you are human/i.test(text)) return true
  if (!/登|sign\s*in|log\s*in/i.test(text)) return false
  for (const block of root.querySelectorAll('main,section,div,p,button,[role="button"],br')) {
    block.before('。')
    block.after('。')
  }
  return requiresLogin(root.textContent ?? '')
}

export function readMetadata(html: string, base: string, target?: Currency): PageMetadata | 'blocked' {
  // Parse in inert template content. Never attach remote nodes to the live document.
  const template = document.implementation.createHTMLDocument().createElement('template')
  template.innerHTML = html
  const root = template.content
  const title = clean(root.querySelector('title')?.textContent)
  const meta = (key: string) =>
    root.querySelector('meta[property="' + key + '" i],meta[name="' + key + '" i]')?.getAttribute('content')?.trim()
  const ogTitle = clean(meta('og:title'))
  if (root.querySelector('input[type="password" i],meta[http-equiv="refresh" i],#captcha,.g-recaptcha') ||
      /验证|访问受限|访问拒绝|captcha|access denied|just a moment/i.test(title + ' ' + ogTitle) ||
      requiresLogin(title, true) || requiresLogin(ogTitle, true)) {
    return 'blocked'
  }

  // Inspect literal redirect targets without running scripts or following the URL.
  for (const script of root.querySelectorAll('script:not([type="application/ld+json" i])')) {
    if (challengeRedirect.test(script.textContent ?? '')) return 'blocked'
  }

  const product = firstProduct(root)
  if (hasAccessNotice(root)) return 'blocked'

  const result: PageMetadata = {}
  const name = clean(product['name']) || ogTitle || title
  if (name) result.title = name

  for (const entry of [...list(product['image']), meta('og:image'), meta('twitter:image')]) {
    const src = typeof entry === 'string' ? entry : fields(entry)['url'] ?? fields(entry)['contentUrl']
    const image = typeof src === 'string' && publicUrl(src.trim(), base)
    if (image) {
      result.imageUrl = image.href
      break
    }
  }
  for (const entry of list(product['offers'])) {
    const offer = fields(entry)
    // Only read-only legacy callers may show a currency-less clue.
    if ((target || offer['priceCurrency'] != null) && offer['priceCurrency'] !== (target ?? 'CNY')) continue
    const minor = parseAmount(offer['price'], target ?? 'CNY')
    if (minor !== undefined) {
      result.currentPrice = minor
      if (target) result.priceCurrency = target
      break
    }
  }
  return result
}

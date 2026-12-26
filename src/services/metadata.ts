import { publicUrl, toFen } from './shareText'

export interface PageMetadata {
  title?: string
  imageUrl?: string
  /** Public Product offer in fen. This is independent of the share's priceHint. */
  currentPrice?: number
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

export function readMetadata(html: string, base: string): PageMetadata | 'blocked' {
  // Parse in inert template content. Never attach remote nodes to the live document.
  const template = document.implementation.createHTMLDocument().createElement('template')
  template.innerHTML = html
  const root = template.content
  const title = clean(root.querySelector('title')?.textContent)
  const meta = (key: string) =>
    root.querySelector('meta[property="' + key + '" i],meta[name="' + key + '" i]')?.getAttribute('content')?.trim()
  const ogTitle = clean(meta('og:title'))
  // Ignore login strings in bundled scripts, but stop at explicit challenge redirects.
  for (const node of root.querySelectorAll('style,script:not([type="application/ld+json" i])')) {
    if (/location(?:\.href)?\s*=\s*["'][^"']*(?:passport|login|captcha|verify)/i.test(node.textContent ?? '')) {
      return 'blocked'
    }
    node.remove()
  }
  if (root.querySelector('input[type="password" i],meta[http-equiv="refresh" i],#captcha,.g-recaptcha') ||
      /登录|登陆|验证|访问受限|访问拒绝|sign in|log ?in|captcha|access denied|just a moment/i.test(title + ' ' + ogTitle) ||
      /请先登录|请登录后|验证码|安全验证|人机验证|拖动滑块|滑动验证|完成验证|verify you are human/i.test(root.textContent ?? '')) {
    return 'blocked'
  }

  const product = firstProduct(root)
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
    if (offer['priceCurrency'] != null && offer['priceCurrency'] !== 'CNY') continue
    const fen = toFen(offer['price'])
    if (fen !== undefined) {
      result.currentPrice = fen
      break
    }
  }
  return result
}

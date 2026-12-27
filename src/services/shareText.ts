import type { Currency } from '../domain/currency'

const domains = {
  淘宝: ['taobao.com', 'tb.cn', 'tb.com'],
  天猫: ['tmall.com', 'tmall.hk'],
  京东: ['jd.com', 'jd.cn', '3.cn', 'jingdong.com'],
  拼多多: ['pinduoduo.com', 'yangkeduo.com', 'pdd.cn', 'pdd.com'],
  闲鱼: ['goofish.com', 'xianyu.com', '2.taobao.com'],
  亚马逊: ['amazon.com', 'amazon.cn', 'amazon.co.jp', 'amazon.co.uk', 'amazon.de',
    'amazon.fr', 'amazon.ca', 'amazon.in', 'amazon.com.au', 'amzn.to', 'a.co'],
}

type Platform = keyof typeof domains
const platforms = Object.keys(domains) as Platform[]

export interface ShareHints {
  channel: Platform | '其他'
  sourceUrl?: string
  title?: string
  /** A CNY amount in fen from the pasted text, never the user's purchase price. */
  priceHint?: number
}

// Apply the same URL policy to share links, redirect targets and image candidates.
// Only normal DNS names on standard ports. URL canonicalizes numeric IP spellings.
export function publicUrl(value: string, base?: string): URL | undefined {
  if (!value.trim() || value.length > 8192 || /[\s\\]/.test(value)) return
  try {
    const url = new URL(value, base)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return
    const host = url.hostname
    if (!host.includes('.') || !/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(host)) return
    if (/(?:^|\.)(?:localhost|local|internal|lan|home|arpa|onion)$/.test(host)) return
    if (host.split('.').some(label => !label || label.length > 63 || /^-|-$/.test(label))) return
    return url
  } catch {
    return
  }
}

function channelFor(text: string, url?: URL): ShareHints['channel'] {
  const label = platforms.find(name => text.includes(name))
  const host = url?.hostname
  if (!host || host === 'm.tb.cn' || host === 'e.tb.cn') return label ?? (host ? '淘宝' : '其他')
  if (host === '2.taobao.com') return '闲鱼'
  return platforms.find(name => domains[name].some(d => host === d || host.endsWith('.' + d))) ?? '其他'
}

export function toFen(value: unknown): number | undefined {
  return parseAmount(value, 'CNY')
}

export function parseAmount(value: unknown, currency: Currency): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return
  const decimal = String(value).trim()
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(decimal)) return
  const [yuan, fraction = ''] = decimal.replaceAll(',', '').split('.')
  if (currency === 'JPY' && /[1-9]/.test(fraction)) return
  const result = Number(currency === 'JPY' ? yuan : yuan + fraction.padEnd(2, '0'))
  return Number.isSafeInteger(result) ? result : undefined
}

const link = /https?:\/\/[^\s<>"'「」【】（）《》，。！？、；：]+/gi
const price = /[¥￥]\s*(\d+(?:,\d{3})*(?:\.\d+)?)(?!\w|[.,]\d|[¥￥])(?:\s*元)?|(?<![\d.,])(\d[\d,.]*)\s*元/
const platformLabel = /^(?:【(?:淘宝|天猫|京东|闲鱼|拼多多|亚马逊)】|淘宝|天猫|京东|闲鱼|拼多多|亚马逊)[：:\s]*/

export function extractShare(input: string): ShareHints {
  const text = input.trim().slice(0, 32768)
  if (/^[a-z][\w+.-]*:(?!\/\/)/i.test(text) || /^(?!https?:)[a-z][\w+.-]*:\/\//i.test(text)) {
    return { channel: '其他' }
  }
  const candidate = text.match(link)?.[0]?.replace(/[),.;!]+$/, '')
  const url = candidate ? publicUrl(candidate) : undefined
  const copy = text.replace(link, ' ').trim()
  const hints: ShareHints = { channel: channelFor(copy, url) }
  if (url) hints.sourceUrl = url.href
  const amount = copy.match(price)
  const fen = toFen(amount?.[1] ?? amount?.[2])
  if (fen !== undefined) hints.priceHint = fen

  const body = copy.replace(platformLabel, '').replace(/(?:^\d{1,4})?[¥￥$][\w-]+[¥￥$]/g, '')
    .replace(price, '').trim()
  const quoted = body.match(/[「“《]([^」”》\n]+)[」”》]/)?.[1] ?? body.match(/【([^】\n]+)】/)?.[1]
  const plain = body.split(/\n|复制|点击链接|打开(?:淘宝|京东|拼多多)/)[0]
    ?.replace(/包邮$/, '').trimEnd().replace(/[,，。！]+$/, '').trimEnd()
    .replace(/(?:到手价|券后价|价格|售价)[：:]?$/, '')
  const title = (quoted ?? plain)?.trim()
  if (title) hints.title = title.slice(0, 256)
  return hints
}

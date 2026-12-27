import type { Currency } from '../domain/currency'
import { readMetadata, type PageMetadata } from './metadata'
import { fetchPage, timeoutMs } from './publicPage'
import { extractShare, type ShareHints } from './shareText'

export { extractShare, type ShareHints }

const messages = {
  no_url: '没有可读取的公开链接，可根据分享内容手动补充。',
  no_metadata: '未找到公开商品信息，可手动补图和参考价。',
  network: '暂时无法读取页面，已保留分享内容。',
  blocked: '该平台需要登录或触发校验，已保留分享内容，可手动补图和参考价。',
  timeout: '读取页面超时，已保留分享内容，可稍后重试。',
  cancelled: '已取消读取，保留分享内容。',
}

export type LinkResult = ShareHints & PageMetadata & (
  | { status: 'success' }
  | { status: 'partial'; reason: 'no_url' | 'no_metadata' | 'network' | 'cancelled'; message: string }
  | { status: 'partial_blocked'; reason: 'blocked' | 'timeout'; message: string }
)

function partial(hints: ShareHints, reason: keyof typeof messages): LinkResult {
  const message = messages[reason]
  if (reason === 'blocked' || reason === 'timeout') {
    return { ...hints, status: 'partial_blocked', reason, message }
  }
  return { ...hints, status: 'partial', reason, message }
}

/** Pass the original paste again. Only the validated URL leaves the device. */
export async function parseLink(input: string, signal?: AbortSignal, target?: Currency): Promise<LinkResult> {
  const hints = extractShare(input)
  if (signal?.aborted) return partial(hints, 'cancelled')
  if (!hints.sourceUrl) return partial(hints, 'no_url')

  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timeout = setTimeout(cancel, timeoutMs)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const aborted = new Promise<undefined>(resolve => {
      controller.signal.addEventListener('abort', () => resolve(undefined), { once: true })
    })
    const page = await Promise.race([fetchPage(hints.sourceUrl, controller.signal), aborted])
    if (!page || controller.signal.aborted) return partial(hints, signal?.aborted ? 'cancelled' : 'timeout')
    if (typeof page === 'string') return partial(hints, page)
    const metadata = readMetadata(page.html, page.url, target)
    if (metadata === 'blocked') return partial(hints, 'blocked')
    if (!Object.keys(metadata).length) return partial(hints, 'no_metadata')
    return { ...hints, ...metadata, status: 'success' }
  } catch (error) {
    if (signal?.aborted) return partial(hints, 'cancelled')
    if (controller.signal.aborted || (error instanceof Error && /timeout|timed out/i.test(error.name + error.message))) {
      return partial(hints, 'timeout')
    }
    return partial(hints, 'network')
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
  }
}

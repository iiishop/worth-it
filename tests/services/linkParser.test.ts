// @vitest-environment jsdom
import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractShare, parseLink } from '../../src/services/linkParser'

vi.mock(import('@capacitor/core'), async importOriginal => {
  const core = await importOriginal()
  return { ...core, CapacitorHttp: { ...core.CapacitorHttp, get: vi.fn() } }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('offline share hints', () => {
  it.each([
    ['【淘宝】https://e.tb.cn/h.Abc?x=1 「轻巧水杯」 ¥29.90 复制打开淘宝', '淘宝', '轻巧水杯', 2990, 'https://e.tb.cn/h.Abc?x=1'],
    ['【京东】无线耳机 299元\nHTTPS://ITEM.JD.COM/123.html。', '京东', '无线耳机', 29900, 'https://item.jd.com/123.html'],
    ['拼多多【折叠灯】到手价￥0.29 https://mobile.yangkeduo.com/goods.html?goods_id=999', '拼多多', '折叠灯', 29, 'https://mobile.yangkeduo.com/goods.html?goods_id=999'],
    ['【天猫】「白瓷杯」 ￥aBcdE1234￥ 39.5元', '天猫', '白瓷杯', 3950, undefined],
    ['【闲鱼】旧相机 ¥1,299.00 https://m.tb.cn/h.AbC', '闲鱼', '旧相机', 129900, 'https://m.tb.cn/h.AbC'],
  ])('reads %s', (text, channel, title, priceHint, sourceUrl) => {
    const hints = extractShare(text)
    expect(hints).toMatchObject({ channel, title, priceHint })
    expect(hints.sourceUrl).toBe(sourceUrl)
    expect(hints).not.toHaveProperty('purchasePrice')
    expect(hints).not.toHaveProperty('currentPrice')
  })

  it.each([
    ['https://detail.tmall.com/item.htm?id=4', '天猫'],
    ['https://u.jd.com/xyz', '京东'],
    ['https://p.pinduoduo.com/xyz', '拼多多'],
    ['https://www.goofish.com/item?id=9', '闲鱼'],
    ['https://www.amazon.co.jp/dp/abc', '亚马逊'],
    ['https://jd.com.example.org/item?title=299元', '其他'],
  ])('reads the hostname only for %s', (sourceUrl, channel) => {
    expect(extractShare(sourceUrl)).toEqual({ channel, sourceUrl: new URL(sourceUrl).href })
  })

  it.each(['¥123abcd¥', '￥123456￥', '¥2.345', '¥9007199254740992', '1.234元'])(
    'does not turn %s into a price', text => expect(extractShare(text).priceHint).toBeUndefined(),
  )
})

const url = 'https://shop.example.org/item/1'
const share = '【便携音箱】 ¥299 ' + url

function webPage(body: string, status = 200) {
  const request = vi.fn(async () => new Response(body, { status, headers: { 'Content-Type': 'text/html' } }))
  vi.stubGlobal('fetch', request)
  return request
}

describe('public metadata', () => {
  it('uses Product fields and keeps the price hint separate from the current price', async () => {
    const request = webPage(`
      <title>首页</title><meta property="og:title" content="店名">
      <meta property="og:image" content="/thumb.jpg">
      <script type="application/ld+json">{bad}</script>
      <script type="application/ld+json">{"@graph":[
        {"@type":"Organization","name":"忽略"},
        {"@type":["Thing","Product"],"name":"无线音箱","image":[{"url":"//cdn.example.org/full.jpg"}],
         "offers":[{"priceCurrency":"CNY","price":"219.90"}]}
      ]}</script>`)
    const result = await parseLink(share)
    expect(result).toMatchObject({
      status: 'success', sourceUrl: url, title: '无线音箱', priceHint: 29900,
      imageUrl: 'https://cdn.example.org/full.jpg', currentPrice: 21990,
    })
    expect(result).not.toHaveProperty('purchasePrice')
    expect(request).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({
      credentials: 'omit', redirect: 'manual', referrerPolicy: 'no-referrer', signal: expect.anything(),
    }))
  })

  it('reads OG regardless of attribute order and decodes entities without loading the page', async () => {
    webPage(`<meta content="旅行 &amp; 生活" property="og:title">
      <meta property="og:image" content="../photo.png"><img src="/ignored.png">
      <script>throw Error('must not execute')</script>`)
    expect(await parseLink(url)).toMatchObject({
      status: 'success', title: '旅行 & 生活', imageUrl: 'https://shop.example.org/photo.png',
    })
  })

  it('falls back to title and twitter:image and rejects non-CNY prices and unsafe images', async () => {
    webPage(`<title>商品页</title><meta property="og:image" content="javascript:bad">
      <meta name="twitter:image" content="/pic">
      <script type="application/ld+json">[{"@type":"Product","image":"http://127.0.0.1/",
        "offers":{"priceCurrency":"USD","price":3}}]</script>`)
    const result = await parseLink(url)
    expect(result).toMatchObject({ title: '商品页', imageUrl: 'https://shop.example.org/pic' })
    expect(result.currentPrice).toBeUndefined()
  })

  it('uses native HTTP on Android and checks redirects before following', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android')
    const get = vi.mocked(CapacitorHttp.get)
      .mockResolvedValueOnce({ status: 302, url, headers: { Location: '/public' }, data: '' })
      .mockResolvedValueOnce({ status: 200, url: 'https://shop.example.org/public', headers: {},
        data: '<script type="application/ld+json">{"@type":"Product","offers":{"price":0.29}}</script>' })
    expect(await parseLink(share)).toMatchObject({ status: 'success', currentPrice: 29, sourceUrl: url })
    expect(get).toHaveBeenCalledTimes(2)
    expect(get).toHaveBeenLastCalledWith(expect.objectContaining({
      url: 'https://shop.example.org/public', responseType: 'text', disableRedirects: true,
      connectTimeout: expect.any(Number), readTimeout: expect.any(Number),
    }))
  })
})

describe('partial receipts', () => {
  it.each([
    'javascript:alert(1)', 'file:///sdcard/abc', 'data:text/html,https://shop.example.org',
    'https://user:pass@example.org/', 'http://localhost/', 'http://127.1/', 'http://[::1]/',
    'https://192.168.0.1/', 'http://printer.local/', 'https://example.org:8080/',
  ])('never requests or returns unsafe URL %s', async input => {
    const request = webPage('')
    const result = await parseLink(input)
    expect(result.sourceUrl).toBeUndefined()
    expect(result.status).toBe('partial')
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    [403, 'forbidden'], [429, 'slow down'], [200, '<title>安全验证</title>'],
    [200, '<title>淘宝网 - 登录</title>'], [200, '<div>请拖动滑块完成验证</div>'],
    [200, '<form><input type="password"></form>'],
  ])('keeps offline hints on %s %s', async (status, body) => {
    webPage(body + '<meta property="og:title" content="替换"><meta property="og:image" content="/bad">', status)
    const result = await parseLink(share)
    expect(result).toMatchObject({
      ...extractShare(share), status: 'partial_blocked', message: expect.stringContaining('登录或触发校验'),
    })
    expect(result.imageUrl).toBeUndefined()
  })

  it.each(['https://passport.jd.com/login', 'http://10.1.1.1/', 'javascript:bad'])(
    'does not follow a native redirect to %s', async location => {
      vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android')
      const get = vi.mocked(CapacitorHttp.get).mockResolvedValue({
        url, headers: { location }, status: 302, data: '',
      })
      expect(await parseLink(share)).toMatchObject({ ...extractShare(share), status: 'partial_blocked' })
      expect(get).toHaveBeenCalledTimes(1)
    },
  )

  it('bounds a stalled request even when the transport ignores abort', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    const pending = parseLink(share)
    await vi.advanceTimersByTimeAsync(10000)
    expect(await pending).toMatchObject({ ...extractShare(share), status: 'partial_blocked', reason: 'timeout' })
  })

  it('handles offline, empty pages and text-only input without losing local fields', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('offline') })
    expect(await parseLink(share)).toMatchObject({ ...extractShare(share), status: 'partial', reason: 'network' })
    webPage('<p>empty</p>')
    expect(await parseLink(share)).toMatchObject({ ...extractShare(share), status: 'partial', reason: 'no_metadata' })
    expect(await parseLink('【淘宝】「背包」 89元')).toMatchObject({
      status: 'partial', title: '背包', channel: '淘宝', priceHint: 8900,
    })
  })
})

describe('boundary cases', () => {
  it('preserves copy after a leading URL and accepts punctuation after a price', () => {
    expect(extractShare(url + ' 旅行杯 ¥19.80, 包邮')).toMatchObject({
      sourceUrl: url, title: '旅行杯', priceHint: 1980,
    })
  })

  it('removes a copy prompt and a share token before a plain product name', () => {
    expect(extractShare('【淘宝】￥abc123￥ 轻便雨伞 39元，复制打开淘宝 ' + 'https://m.tb.cn/h.xx'))
      .toMatchObject({ title: '轻便雨伞', channel: '淘宝', priceHint: 3900 })
  })

  it('keeps public metadata when an unused script contains login copy', async () => {
    webPage('<title>茶具</title><script>const message = "请登录后查看订单"</script>')
    expect(await parseLink(share)).toMatchObject({ status: 'success', title: '茶具' })
  })

  it.each([
    '<script>window.location.href="https://passport.example.org/login"</script>',
    '<p>请输入验证码后继续访问</p>',
    '<meta http-equiv="refresh" content="0;url=/login">',
  ])('rejects an interstitial without executing %s', async html => {
    webPage(html + '<title>请稍候</title>')
    expect(await parseLink(share)).toMatchObject({ ...extractShare(share), status: 'partial_blocked' })
  })

  it('returns a blocked receipt for an opaque browser redirect', async () => {
    vi.stubGlobal('fetch', async () => ({ type: 'opaqueredirect', status: 0 }))
    expect(await parseLink(share)).toMatchObject({ ...extractShare(share), status: 'partial_blocked' })
  })

  it('rejects unexpected final login URLs even on a 200 native reply', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android')
    vi.mocked(CapacitorHttp.get).mockResolvedValue({
      status: 200, url: 'https://passport.example.org/', headers: {}, data: '<title>继续</title>',
    })
    expect(await parseLink(share)).toMatchObject({ ...extractShare(share), status: 'partial_blocked' })
  })

  it('reports a transport timeout before the total deadline', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android')
    vi.mocked(CapacitorHttp.get).mockRejectedValue(new Error('java.net.SocketTimeoutException: timeout'))
    expect(await parseLink(share)).toMatchObject({ ...extractShare(share), status: 'partial_blocked', reason: 'timeout' })
  })

  it('does not follow a late short-link response after cancellation', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android')
    const controller = new AbortController()
    const get = vi.mocked(CapacitorHttp.get).mockImplementationOnce(async () => {
      controller.abort()
      return { status: 302, url, headers: { location: '/late' }, data: '' }
    })
    expect(await parseLink(share, controller.signal)).toMatchObject({
      ...extractShare(share), status: 'partial', reason: 'cancelled',
    })
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('does not request an already cancelled paste', async () => {
    const controller = new AbortController()
    controller.abort()
    const request = webPage('')
    expect((await parseLink(share, controller.signal)).status).toBe('partial')
    expect(request).not.toHaveBeenCalled()
  })

  it('discards oversized HTML rather than accepting a partial title', async () => {
    webPage('<title>替换</title>' + 'x'.repeat(2 * 1024 * 1024))
    expect(await parseLink(share)).toMatchObject({ ...extractShare(share), status: 'partial' })
  })
})

describe('share cleanup', () => {
  it('consumes both currency markers when present', () => {
    expect(extractShare('【京东】蓝牙耳机 ¥299元 https://item.jd.com/123'))
      .toMatchObject({ title: '蓝牙耳机', priceHint: 29900 })
  })

  it('does not suggest a token prefix as an item name', () => {
    expect(extractShare('【淘宝】88￥r2N7xx￥ https://m.tb.cn/abc 复制打开淘宝'))
      .toEqual({ sourceUrl: 'https://m.tb.cn/abc', channel: '淘宝' })
  })

  it('ignores leading delimiters but preserves product numbers', () => {
    expect(extractShare('【拼多多】 128GB 存储卡 78元 https://p.pinduoduo.com/abc'))
      .toMatchObject({ title: '128GB 存储卡', priceHint: 7800 })
  })

  it('reads an unambiguous embedded price before removing the surrounding quotes', () => {
    expect(extractShare('【淘宝】「马克杯 ¥30」 https://m.tb.cn/xyz'))
      .toMatchObject({ title: '马克杯', priceHint: 3000 })
  })
})

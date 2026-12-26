// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { parseLink } from '../../src/services/linkParser'

const url = 'https://shop.example.org/1'
const share = '杯子 ¥29 ' + url
afterEach(() => vi.unstubAllGlobals())

it.each([
  'window.location.replace("/login")',
  "location.assign ( 'https://passport.example.org/signin' )",
  'window.location.href = "/captcha"',
])('keeps paste on a login redirect: %s', async script => {
  vi.stubGlobal('fetch', async () => new Response(`<title>请稍候</title><script>${script}</script>`))
  expect(await parseLink(share)).toMatchObject({
    sourceUrl: url, status: 'partial_blocked', reason: 'blocked', title: '杯子', priceHint: 2900,
  })
})

it.each([
  '<button>请登录后收藏</button>',
  '<a href="/login"><span>请先登录</span>再收藏</a>',
  '<script type="application/ld+json">{"description":"请登录后收藏"}</script>',
])('reads a public product despite optional login copy: %s', async extra => {
  vi.stubGlobal('fetch', async () => new Response(`<title>轻便杯</title>${extra}<meta property="og:image" content="/cup.png">`))
  expect(await parseLink(share)).toMatchObject({
    status: 'success', title: '轻便杯', imageUrl: 'https://shop.example.org/cup.png', priceHint: 2900,
  })
})

it.each(['<main>请登录后查看商品</main>', '<button>请登录后查看商品详情</button>', '<div>请完成验证</div>'])(
  'does not let public preview tags override a page gate: %s', async gate => {
    vi.stubGlobal('fetch', async () => new Response(`<title>轻便杯</title><meta property="og:image" content="/cup.png">${gate}`))
    expect(await parseLink(share)).toMatchObject({status:'partial_blocked', reason:'blocked', title:'杯子', priceHint:2900})
  },
)

it.each([
  '<title>商品详情</title><main>请登录才能查看商品详情</main>',
  '<title>轻便杯</title><button>登录后可查看完整详情</button>',
  '<title>轻便杯</title><main>请 <a href="/login">登录</a> 后继续浏览</main>',
  '<title>轻便杯</title><p>查看商品详情需要登录</p>',
  '<title>轻便杯</title><p>登录后才可以查看商品</p>',
  '<title>轻便杯</title><main>请登录</main><button>收藏</button>',
  '<title>轻便杯</title><button>请登录后收藏商品</button><main>请先登录</main>',
  '<title>轻便杯</title><button>请登录后收藏商品，登录后查看详情</button>',
  '<title>轻便杯</title><button>请登录后收藏商品</button><div>请完成验证</div>',
])('keeps only local hints when access to the product is gated: %s', async html => {
  vi.stubGlobal('fetch', async () => new Response(html + '<meta property="og:image" content="/cup.png">'))
  const result = await parseLink(share)
  expect(result).toMatchObject({
    status: 'partial_blocked', reason: 'blocked', sourceUrl: url, title: '杯子', priceHint: 2900,
  })
  expect(result.imageUrl).toBeUndefined()
})

it.each([
  '<button>请登录后收藏商品</button>',
  '<a href="/login">请先登录，再关注这家店铺</a>',
  '<span role="button">请登录后<span>加入购物车</span>（2 件）</span>',
  '<button>请登录才能收藏这款杯子</button>',
  '<p>请登录后领取优惠券</p>',
  '<button>请登录后查看订单</button>',
  '<button>收藏商品需要登录</button>',
])('keeps public metadata when only an account action requires login: %s', async action => {
  vi.stubGlobal('fetch', async () => new Response(`<title>轻便杯</title>${action}<meta property="og:image" content="/cup.png">`))
  expect(await parseLink(share)).toMatchObject({
    status: 'success', title: '轻便杯', imageUrl: 'https://shop.example.org/cup.png', priceHint: 2900,
  })
})

// Swap the order and polarity of conditions without changing the product.
// A single explicit viewing restriction must win over all public previews.
const actions = [
  ['收藏商品并查看完整商品详情', true],
  ['查看商品详情、收藏商品', true],
  ['关注店铺和查看订单', false],
  ['收藏商品并加入购物车', false],
  ['查看商品详情', true],
] as const

it.each([
  ...actions.flatMap(([action, viewing]) => [
    [`请登录后${action}`, viewing],
    [`${action}需要登录`, viewing],
    [`无需登录即可${action}`, false],
    [`${action}不需要登录`, false],
  ] as const),
  ['无需登录即可收藏，但查看商品详情需要登录', true],
  ['请登录后收藏，查看商品详情无需登录', false],
  ['查看商品详情无需登录，收藏商品需要登录', false],
  ['请登录后收藏，登录后才能查看商品详情', true],
  ['请登录后收藏并<span>查看</span>商品详情', true],
  ['请登录后收藏商品，并查看完整商品详情', true],
  ['查看商品详情必须登录，同时收藏商品需要登录', true],
  ['无需登录即可查看商品详情，并且收藏商品需要登录', false],
  ['请登录后收藏商品并查看订单', false],
  ['请登录后收藏商品，查看详情不必登录', false],
  ['查看完整商品详情必须登录，但查看简介无需登录', true],
  ['免登录也能浏览商品，登录后可收藏', false],
  ['不登录也能查看商品详情', false],
  ['不登录无法查看商品详情', true],
  ['无需登录即可查看商品详情。请完成安全验证', true],
  ['No need to sign in to view the product', false],
  ['Please sign in to view the product', true],
] as const)('applies each login condition to its own actions: %s', async (notice, blocked) => {
  const html = `<title>轻便杯</title><meta property="og:image" content="/cup.png"><main>${notice}</main>`
  vi.stubGlobal('fetch', async () => new Response(html))
  const result = await parseLink(share)
  expect(result).toMatchObject({ sourceUrl: url, priceHint: 2900 })
  if (blocked) {
    expect(result).toMatchObject({ status: 'partial_blocked', reason: 'blocked', title: '杯子' })
    expect(result.imageUrl).toBeUndefined()
  } else {
    expect(result).toMatchObject({ status: 'success', title: '轻便杯', imageUrl: 'https://shop.example.org/cup.png' })
  }
})

it.each([
  ['无需登录即可查看商品详情', '<main>请登录后收藏</main>', 'success'],
  ['轻便杯', '<meta property="og:title" content="无需登录即可查看商品详情">', 'success'],
  ['无需登录即可查看商品详情', '<main>必须登录才能查看完整详情</main>', 'partial_blocked'],
  ['无需登录即可查看商品详情', '<input type="password">', 'partial_blocked'],
  ['登录', '<main>无需登录即可查看商品详情</main>', 'partial_blocked'],
] as const)('checks headings and body independently: %s %s', async (heading, body, status) => {
  vi.stubGlobal('fetch', async () => new Response(`<title>${heading}</title>${body}<meta property="og:image" content="/cup.png">`))
  const result = await parseLink(share)
  expect(result.status).toBe(status)
  expect(result.imageUrl).toBe(status === 'success' ? 'https://shop.example.org/cup.png' : undefined)
})

it('keeps two paste results separate after cancellation', async () => {
  let finish!: (value: Response) => void
  const first = new Promise<Response>(resolve => { finish = resolve })
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce(new Response('<title>新商品</title>')))
  const c = new AbortController()
  const old = parseLink(share, c.signal)
  c.abort()
  const fresh = await parseLink(url + '2')
  finish(new Response('<title>旧商品</title>'))
  expect(await old).toMatchObject({ status: 'partial', reason: 'cancelled', title: '杯子' })
  expect(fresh).toMatchObject({ status: 'success', title: '新商品' })
})

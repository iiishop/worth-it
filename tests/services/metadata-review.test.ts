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

// Static notices only. A page may contain several independent login
// conditions, and each condition may govern several actions in either order.
const login = /(?:(?<free>无需|无须|不需要?|不必|不用|免于?|不要求|不强制)|(?<absent>未|不)|(?<request>请|需要?|须|必须|要求))?先?登[录陆]/g
const accountAction = /收藏|加入购物车|加购|点赞|关注|领券|领取|评论|分享|购买|下单|查看(?:我的|订单|购物车|优惠券|会员价)/g
const pageAction = /查看|浏览|访问|阅读|显示|解锁|进入|可见|看到|继续$/

function gatedClause(clause: string, heading: boolean) {
  // Look ahead one condition, keeping each action list local to its prompt.
  const conditions = clause.matchAll(login)
  let next = conditions.next()
  let start = 0
  while (!next.done) {
    const condition = next.value
    next = conditions.next()
    const before = clause.slice(start, condition.index)
    start = condition.index + condition[0].length
    const after = clause.slice(start, next.value?.index)
    const { free, absent, request } = condition.groups!
    if (free) continue

    // A trailing requirement governs the preceding list ("查看详情和收藏都需要登录").
    const actions = after || before
    if (absent && !/无法|不能|不可|不允许|禁止/.test(actions)) continue
    const remaining = actions.replace(accountAction, '')
    if (pageAction.test(remaining)) return true
    if (remaining === actions && (heading || request)) return true
  }
  return false
}

export function requiresLogin(text: string, heading = false) {
  const english = text.replace(/\b(?:no need to|(?:do not|don't) (?:need|have) to)\s+(?:sign|log)\s*in\b/gi, '')
  if (/\b(?:sign|log)\s*in\s+to\s+(?:view|continue|access)\b/i.test(english) ||
      (heading && /\b(?:sign|log)\s*in\b/i.test(english))) return true
  if (!text.includes('登')) return false

  // A list can continue across a comma, unless the next part has its own
  // condition. Keep the two prompts independent even when joined by “并且”.
  const compact = text.replace(/\s+/g, '')
    .replace(/(登[录陆](?:后)?)[，,](?=再|才|方|即|可)/g, '$1')
    .replace(/[，,]((?:并|且|以及|同时)[^，,。！；？;!?]*)/g, (match, part: string) =>
      /登[录陆]/.test(part) ? match : part)
  return compact.split(/[。！？；;!?，,]+|但是?|不过|然而/).some(clause => gatedClause(clause, heading))
}

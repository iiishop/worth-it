<div align="center">

# 记物 · WorthIt

**把每一笔消费变成看得见的陪伴价值**<br>
每一触，都有弹簧与马达的回响。

[![CI](https://github.com/iiishop/worth-it/actions/workflows/ci.yml/badge.svg)](https://github.com/iiishop/worth-it/actions/workflows/ci.yml)
![Android 7+](https://img.shields.io/badge/Android-7%2B-3055D6?logo=android&logoColor=white)
![React](https://img.shields.io/badge/React-19-6441C5?logo=react&logoColor=white)
![Local first](https://img.shields.io/badge/Local--first-IndexedDB-005977)

[下载 Android 版](https://github.com/iiishop/worth-it/releases) · [快速上手](#三步看懂一件物品) · [本地构建](#本地构建) · [English](#worthit-in-english)

</div>

> 一副 ¥320 的耳机，陪你走过 400 天，最后卖了 ¥120。<br>
> **这 400 天的音乐，每天花了 ¥0.50。**

## v1.9.0 · 记一笔，再找到它

- **记午餐、买耳机或交房租**　好物、账本和财务页短按＋，选快记、带图记好物或房租。消耗页短按＋直达储值，四个页面长按＋都能快记。记账前可换付款钱包或选「只记账」。
- **先看日均，再保存**　新增好物时，填名称和实付就能记，也可选照片作大封面。改金额或购买日期，预计日均随之更新。保存后，封面、名称和金额落到新卡片上。
- **回到原处**　从空库记第一件好物，或搜索已有物品。点卡片原位展开详情，改完价格回到筛选列表。消耗页可直接记日用品，用完后改价复购，从旧批次找到新批次。
- **查清钱花在哪**　总账分开展示每日估算与今天的实际支出，两边都能追到原单。财务页集中管理卡包、周期账单和工资，能查看跳过一期后的扣费日、对照两道回本目标。储值空池可删除，有记录时可单独撤销充值或盘点。

## v1.8.0 · 每天的开销变在哪？

打开总账，点开机成本下方的 30 天变化，查看哪些记录推高或拉低了日均，再点进原单。购买退款到账后，在原单记录金额，填错可以撤销。日均估算不会新增支出。

工资时钟并排显示本人今天的回本目标和分摊休息日后的工作日目标。储值卡还算不出日均时，仍能看到其他可算的部分和缺项提示。

## v1.7.1 · 自选视觉服务

已移除本地 OCR。在「设置 → 视觉服务」填写服务地址、模型和 API 密钥。点「发送并识别」后，整张图片会压缩并发送到所选服务，可能产生费用。请先遮挡敏感信息，保存前核对金额、日期和商品图。

手动记账和换卡面仍可离线使用。卡面在本机裁切保存，无需 API，也不再自动检查敏感文字。

## v1.7.0 · 闲置的日子怎么算？

在好物详情点「转不常用」，或选起始日、补录过去的时段。双曲对数让每天计入的时间逐渐减少，快速指数衰减更快，完全暂停则不计入。保存前可以比较有效天数、日均和目标，保存后可撤销。恢复常用当天就计满一天。

例如，1 月 1 日花 ¥290 买入的耳机，到 30 日仍按 29 天算，每天 ¥10。如果整月选了对数衰减，再把 10–12 日改为暂停，13 日会接着原来的进度算。有效天数为零时显示「待计算」。调整使用时段不会改写账本流水。

## v1.6.0 · 这次充值能用多久？

在「物品 → 消耗」点「＋」建一个储值额度池。期初余额只记起点。之后每次充值可关联同币种账户和口袋，外币按本笔汇率锁定。点时间轴上的记录可以改期、改金额或撤销，关联的扣款一起调整。所有扣款只更新本地账本。

例如地铁卡 12 月 2 日和 22 日各充 ¥100，前一笔平均每天花 ¥5，到 27 日预计剩 ¥75，还能用 15 天。如果查到实际余额为 ¥50，点「校准当前余额」，累计消耗变为 ¥150，日均 ¥6，预计 1 月 4 日见底。多次盘点后，剩余天数优先按近期速度估计。每日开机成本只计总体日均，好物日均不变。

## v1.5.0 · 从一张卡看到每个口袋

点底栏「＋」添加账户、房租、会员或持仓，长按仍可极速记账。把一张卡分成旅行、日常等口袋，分别记录不同币种的余额和年化利率。记账时选支付账户，互转时填实际转出与到账金额，手续费单列。对账有差额时可校准余额。

抽出银行卡或打开带封面的好物，点「卡面工艺」切换五套预设，微调光泽、幻彩、浮雕与箔纹角度。图片在本机分析，识别人像后关闭浮雕。减弱动效或设备不支持 WebGL2 时显示静态效果，也可在设置里关闭工艺。

## v1.4.0 · 今天几点能赚回一天的开销？

在「物品 → 账本」设置工资，再点「今日回本」。填税后到手，或按税前工资、五险一金与累计预扣试算，查看全年实发曲线。按上海日期与排班估算已赚金额，休息时停表。回到前台按当前时间更新。试算结果仅供参考。

「物品 → 财务 → 周期账单」可单独记房租、会员。比如月租 ¥3,000，自己承担一半，覆盖 30 天，每天计入 ¥50。外币按当期汇率折算，缺价先核对。自动记账默认关闭，开启后在打开应用、回前台或跨日时检查到期计划。跳过一期会同时跳过记账与分摊，撤销已记流水只冲正现金，已付服务仍计入日摊。应用不会向商家扣款或取消续费。

## 今天的净资产是怎么算的？

在「统计 → 净资产」查看全部记录。累计现金结余加上在役好物参考现价和持仓收盘市值，得到当日估算。缺价或缺汇率时会标明未计入项，缺成本时不推算盈亏。持仓不会自动扣减现金，也不会补入未记录的余额和负债。

- **持仓**　手动填代码和份额，或使用视觉服务识别持仓截图，勾选核对后保存。开启时按交易日向腾讯或东方财富查询公开收盘价或基金净值，发送市场和代码，不发送成本、份额或截图。同日替换手改价要先确认。可在设置中关闭，保留本机数据。
- **多币种**　买入和闲置回血可使用不同币种，汇率来自 Frankfurter / ECB，支持手动核对。已记流水保留原币和锁定汇率。
- **双向现金流**　入账和非消费出账影响结余，单独列示，不混入生活开支。

## 从一副耳机到每天三餐

**长按 ＋，三秒记一笔。** 点「午餐」，输入 `18 + 5`，按「记一笔」。账本增加 ¥23，耳机仍留在好物展柜。记错了就点浮岛里的「撤销」。点按 ＋ 可以补日期、归属和标签，也能用视觉服务识别付款或外卖截图，核对后再保存。

- **好物**　今日只累计仍在服役的日均。收到的礼物自付为零，可另填参考现价。点进详情看价格走势和下一个日均里程碑。
- **消耗**　洗手液从开用到用完按首尾日计算。点「已用完」定格日均，「再来一单」只新增本地记录。
- **总账**　每日开机成本合并耐用品、消耗品（含储值）、固定支出和即时消费的日均成本。点分段核对来源，点日柱或月柱看实际支出。两种口径分开显示。

## 从一张图开始

在「设置 → 视觉服务」填写兼容 OpenAI 的服务地址（含版本路径，例如 `https://example.com/v1`）、视觉模型名和 API 密钥。配置仅存于本机，密钥未加密，不随备份导出，可随时清除。公网和局域网建议使用 HTTPS。Android 明文 HTTP 仅开放本机回环和模拟器宿主地址 `10.0.2.2`。网页版还需服务允许跨域访问。

从相册分享订单给记物，或在「记好物 → 导入链接或图片」选图或拍照。付款、外卖、持仓和详情现价使用同一服务。**点「发送并识别」才会把整张图片压缩后发给提示中的服务**，可能产生费用，请先遮挡隐私。核对实付、日期、名称与封面，按需手改或手裁。未配置或断网时可手填。普通选封面、换卡面和恢复备份不调用视觉服务，卡面不再自动检查敏感文字。

- **一件礼物值多少？** 切换归属、按标签查找，或在详情更新现价。估算市值只计算已填现价的在役物品，未填价不会算作亏损。
- **从暗夜钛金到冷调瓷白**　切换外观或跟随系统。滚轮金额、原位展开和图表动效支持减弱动态效果。
- **升级**　Android 启动后按 12 小时间隔检查 GitHub 正式版。下载前由你确认，默认最多 16 路，校验 SHA-256 后交给系统安装器。网页预览支持手填与选封面。

## 三步看懂一件物品

1. **记下来**　粘贴分享文案，核对名称与链接，填入实付金额和购买日期。也可以完全离线，从相册挑一张照片。
2. **看变化**　在物品库按日均排序，点照片看陪伴天数。卖掉时填入回血价，日均按结算日冻结。
3. **找答案**　统计里点分类、月份或排行，直接打开那件物品。试试从「在役物品」切到「全部含已出退役」，看看哪类投入变化最大。

| 日常记录 | 看懂投入 | 留在自己手里 |
| --- | --- | --- |
| **贴链接** · 从淘宝、京东、拼多多等分享文案取线索，公开页面可用时补充标题、封面和参考价。遇到登录或验证即停，实付由你确认。 | **日均成本** · 按本地日历计天，最少一天。未来购买暂不计入。全库日均先按精确分数相加，再统一四舍五入到分。单品正日均不足一分显示「&lt; ¥0.01」。 | **离线物品库** · 无需账号。可自定义分类与配色，删除分类时物品迁往「其他」。 |
| **KitesMotion + Haptics** · 卡片原位展开、滚轮数字、弹簧分段和可关闭的 Android 触觉反馈，支持减弱动效。 | **回血与趋势** · 购入减回血得到净成本。环图和趋势按购入额统计，按年、月追溯，比较最值与最贵 Top 5。 | **本地备份** · 导出 v9 JSON，兼读 v1–v8。替换前核对日期、数量和偏好。货币符号只改变显示。 |

### 安装与备份

在 [GitHub Releases](https://github.com/iiishop/worth-it/releases) 选择已发布版本，下载 APK 和同版 `SHA256SUMS`。核对 SHA-256 后在 Android 打开 APK，按系统提示安装。建议使用更新的 Android System WebView。换设备、卸载或更换签名证书前，先在「设置 → 本地备份」导出并妥善保存。

- 本机数据库包含记录与本地照片。解析或刷新链接时会请求公开页面，显示网络封面时会联系图片来源。离线时外链可能不可用。
- 普通导出不含卡面图片。有薪资记录时，脱敏导出还会省略账户及关联信息。迁移卡包和卡面请确认导出完整备份。
- 备份为**明文**，含持仓、快照、现金流、备注、封面、归属、标签、本机推荐历史与设置，外链只保存地址。确认恢复会替换整个本机库，无法撤销。草稿与撤销仅当前会话有效。

## 本地构建

```mermaid
flowchart LR
  UI[React + Motion] --> Cost[按分计算日均与占比]
  UI <--> DB[Dexie / IndexedDB]
  UI --> Cap[Capacitor Android]
  Cap --> Device[触觉与系统文件选择器]
  Cap --> HTTP[公开商品元信息]
```

准备 Node.js 24 LTS、JDK 21、Android SDK 36、Build Tools 35.0.0 和 36.0.0，设置 `JAVA_HOME` 和 `ANDROID_HOME`。

```sh
npm ci
npm run dev
```

在仓库根目录另开终端进行验证和打包。

```sh
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:mobile
npx cap sync android
cd android
./gradlew assembleDebug assembleRelease
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs app/build/outputs/apk/release/app-release.apk
```

未配置 `android/key.properties` 时，Release 退回本机调试签名，仅供测试。正式构建请用自己的签名配置指定 `storeFile`（绝对路径或相对 android/）、`storePassword`、`keyAlias` 和 `keyPassword`。私钥放在仓库外，不提交密钥、配置、APK 或个人数据。

## WorthIt in English

**What did a year of daily use really cost?** WorthIt is a local-first Android inventory built with React, TypeScript, Motion and Capacitor. Track purchases, subtract resale proceeds, and compare daily costs. The library total sums exact daily fractions before rounding once. Tap a spending category or a month to see the actual items behind it.

### New in v1.9.0

- **Log lunch, headphones or rent.** Tap + in Goods, Ledger or Finance to pick quick entry, an item with a photo or rent. In Consumables, + opens prepaid balances. Hold + in any of the four tabs for quick entry. Switch wallets or record without charging one.
- **Preview daily cost.** Enter a name and price, with an optional large cover photo. Change the price or purchase date to update the estimate. Save to see the cover, name and amount move into the new card.
- **Pick up where you left off.** Add your first item or search your collection. Expand a card in place, edit the price and return to the filtered list. Log supplies in Consumables, restock at a new price and follow the previous batch to the next.
- **Trace your spending.** Follow daily estimates and today’s actual expenses back to their sources separately. In Finance, manage wallets, check the next payment after skipping a bill and compare both salary targets. Delete an empty prepaid pool or undo a single top-up or balance check.

### New in v1.8.0

In the ledger, tap the 30-day change under daily cost to see which records raised or lowered it. Open a purchase to record a refund once it arrives, or undo an incorrect entry. Daily estimates add no transactions.

The salary clock shows your cost for today and a workday target that covers days off. If a prepaid balance lacks history, you can still see the partial estimate and what’s missing.

### New in v1.7.1

On-device OCR has been removed. Enter your provider URL, model and API key under Settings → Vision service. Confirming recognition sends the entire compressed image to that provider. Fees may apply. Mask sensitive details first and check the amount, date and product crop before saving.

Manual entry and card art changes still work offline. Card art is cropped and saved locally without an API call or automatic checks for sensitive text.

### New in v1.7.0

Open a durable item and mark it as rarely used, starting today or on an earlier date. Choose logarithmic decay, faster exponential decay or a full pause. Preview the affected dates and daily cost, then save or undo. A pause from January 10 to 12 leaves January 13 on its original curve. Resuming regular use counts a full day immediately.

A ¥290 purchase on January 1 still costs ¥10 per day on January 30 without adjustments. Zero effective days show a pending amount. Editing usage periods leaves cash transactions unchanged.

### New in v1.6.0

Track transit cards, prepaid phone plans and API credits under Consumables. Tap **+** to create a pool. An opening balance has no cash effect. Each top-up can debit a matching wallet pocket and locks its own exchange rate. Edit or undo the entry to adjust the linked debit. All changes stay in the local ledger.

Two top-ups on different dates establish an estimated daily cost. Enter a balance to measure actual usage. The forecast uses recent checkpoints when available and shows whole days left. Only the overall daily cost enters the daily running total. Durable item averages stay separate.

### New in v1.5.0

Tap **+** to add accounts, rent, subscriptions or investments. Hold it for a quick entry. Split each account into pots with separate currency balances and annual rates. Choose a payment source, enter the amounts sent and received for transfers, record fees separately and reconcile balances.

Open a wallet card or a durable item's cover to choose from five finishes. Tune gloss, iridescence, relief and foil angle. On-device portrait detection disables relief. Reduced motion and devices without WebGL2 get a static finish. Turn finishes off in Settings to show the original art.

### New in v1.4.0

In the ledger, enter take-home pay or estimate monthly net pay from gross salary, contributions and cumulative withholding. Today’s break-even view follows your shifts in Shanghai time and compares estimated earnings with daily costs. Earnings refresh when you return to the app.

Add rent or subscriptions under Finance → Recurring bills. Split a bill, preview service dates and check currency conversions. Automatic posting is opt-in and runs locally at launch, resume and day changes. Skip a renewal to omit its cost or reverse a cash entry while retaining paid coverage. These actions never charge a payment method or cancel a contract.

### Net worth

Statistics → Net worth combines recorded cash flow, active items with a reference price and holdings at their latest close. Missing prices and rates are flagged. Holdings do not create ledger entries. Income and non-living outflows affect the balance separately from spending. Purchases and resales can use different currencies with locked rates from Frankfurter / ECB or manual input.

Enter positions manually or review suggestions from your configured vision service before saving. While enabled, daily close lookups send market and symbol to Tencent or Eastmoney. These price lookups exclude quantities, costs and screenshots. Confirm any replacement of a manual price for the same date. Turning the view off in Settings keeps the data. Plain-text backups include holdings and daily snapshots.

### Everyday spending

**Long-press + for a three-second entry.** Pick lunch, type `18 + 5` and save. Undo just that entry from the receipt. Tap + for the full form or review a payment or delivery screenshot using your vision service.

Keep durable assets, consumable batches and daily expenses separate. Received gifts cost you zero and can still carry a market estimate. Check price history and daily milestones in item details. Finish a batch to freeze its cost, then record a repeat purchase with a fresh start date.

The ledger combines daily costs for durable items, consumables (including prepaid balances), recurring bills and everyday spending. Select a segment to inspect its sources. Daily and monthly bars show actual outflows. Export v9 backups and restore v1–v9. Only a confirmed full backup includes wallet artwork. With salary records present, redaction also excludes wallet accounts and their bindings. A redacted export omits salary data, related flows and net worth snapshots. Keep full plain-text backups private.

### Vision service and themes

In Settings, enter the base URL (including the version path, e.g. `https://example.com/v1`), model and API key of an OpenAI-compatible vision service. The key is stored unencrypted on this device and excluded from backups. Use HTTPS. Android allows plain HTTP only for loopback and the emulator host at `10.0.2.2`. Web previews also require CORS.

Share an order screenshot or photograph an item on Android. Orders, payments, deliveries, holdings and reference prices use the same service. **Only confirming recognition sends the entire resized image to the displayed provider.** Mask sensitive information first. Provider fees may apply. Check the amount, date, item and crop before saving. Manual entry remains available offline. Choosing covers, changing card art and restoring backups never call the vision service. Card art is no longer screened for sensitive text.

Switch between your own items and gifts. Compare your original spend with the estimated market value of active items that have a reference price. Obsidian Glass and Cool Studio themes support system appearance and reduced motion. Android checks GitHub for stable releases every 12 hours and verifies the APK checksum before opening the system installer.

Download a signed APK from [Releases](https://github.com/iiishop/worth-it/releases) and check its SHA-256 before installation. No account is required. Product previews use public metadata and stop at access checks. Remote covers may require a connection. Export a plain-text JSON backup before uninstalling or restoring. A confirmed restore replaces the local library.

本仓库当前未附授权许可文件。No license is currently included.

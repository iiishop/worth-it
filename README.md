<div align="center">

# 记物 · WorthIt

**把每一笔消费变成看得见的陪伴价值**<br>
每一触，都有弹簧与马达的回响。

[![CI](https://github.com/iiishop/worth-it/actions/workflows/ci.yml/badge.svg)](https://github.com/iiishop/worth-it/actions/workflows/ci.yml)
![Android 7+](https://img.shields.io/badge/Android-7%2B-195645?logo=android&logoColor=white)
![React](https://img.shields.io/badge/React-19-356688?logo=react&logoColor=white)
![Local first](https://img.shields.io/badge/Local--first-IndexedDB-8B5B29)

[下载 Android 版](https://github.com/iiishop/worth-it/releases) · [快速上手](#三步看懂一件物品) · [本地构建](#本地构建) · [English](#worthit-in-english)

</div>

> 一副 ¥320 的耳机，陪你走过 400 天，最后卖了 ¥120。<br>
> **这 400 天的音乐，每天花了 ¥0.50。**

## 三步看懂一件物品

1. **记下来**　粘贴分享文案，核对名称与链接，填入实付金额和购买日期。也可以完全离线，从相册挑一张照片。
2. **看变化**　在物品库按日均排序，点照片看陪伴天数。卖掉时填入回血价，日均按结算日冻结。
3. **找答案**　统计里点分类、月份或排行，直接打开那件物品。试试从「在役物品」切到「全部含已出退役」，看看哪类投入变化最大。

| 日常记录 | 看懂投入 | 留在自己手里 |
| --- | --- | --- |
| **贴链接** · 从淘宝、京东、拼多多等分享文案取线索，公开页面可用时补充标题、封面和参考价。遇到登录或验证即停，实付由你确认。 | **日均成本** · 按本地日历计天，最少一天。未来购买暂不计入。全库日均加总每件已舍入到分的日均。 | **离线物品库** · 无需账号。可自定义分类与配色，删除分类时物品迁往「其他」。 |
| **KitesMotion + Haptics** · 卡片原位展开、滚轮数字、弹簧分段和可关闭的 Android 触觉反馈，支持减弱动效。 | **回血与趋势** · 购入减回血得到净成本。环图和趋势按购入额统计，按年、月追溯，比较最值与最贵 Top 5。 | **本地备份** · 导出 v2 JSON，兼读 v1。替换前核对日期、数量和偏好。货币符号只改变显示。 |

### 安装与备份

在 [GitHub Releases](https://github.com/iiishop/worth-it/releases) 选择已发布版本，下载 APK 和同版 `SHA256SUMS`。核对 SHA-256 后在 Android 打开 APK，按系统提示安装。建议使用更新的 Android System WebView。换设备、卸载或更换签名证书前，先在「设置 → 本地备份」导出并妥善保存。

- 本机数据库包含记录与本地照片。解析或刷新链接时会请求公开页面，显示网络封面时会联系图片来源。离线时外链可能不可用。
- 备份为**明文**，含备注、照片与设置，外链只保存地址。确认恢复会替换整个本机库，无法撤销。草稿与撤销仅当前会话有效。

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

**What did a year of daily use really cost?** WorthIt is a local-first Android inventory built with React, TypeScript, Motion and Capacitor. Track purchases, subtract resale proceeds, and compare daily costs. Tap a spending category or a month to see the actual items behind it.

Download a signed APK from [Releases](https://github.com/iiishop/worth-it/releases) and check its SHA-256 before installation. No account is required. Product previews use public metadata and stop at access checks. Remote covers may require a connection. Export a plain-text JSON backup before uninstalling or restoring. A confirmed restore replaces the local library.

本仓库当前未附授权许可文件。No license is currently included.

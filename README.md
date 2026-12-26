# WorthIt · 记物

React + Dexie 离线物品库，使用 Capacitor 构建 Android 应用 `top.deardeer.worthit`。参见 [数据与解析契约](mention://doc/4d47996b-81d2-4b12-976e-2004647df2ff)。

使用 Node 24 LTS、JDK 21、Android SDK 36 和 Build Tools 35.0.0、36.0.0。设置 `JAVA_HOME` 和 `ANDROID_HOME`。

```sh
npm ci
npm run dev
```

检查与打包请在仓库根目录执行

```sh
npm run typecheck
npm test
npm run sync
cd android
./gradlew assembleDebug assembleRelease
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose app/build/outputs/apk/release/app-release.apk
```

缺少 `android/key.properties` 时 Release 使用本机调试签名，仅供安装测试。自定义签名需设置 storeFile（相对 android/ 或绝对路径）、storePassword、keyAlias、keyPassword。更换证书后无法覆盖安装，卸载前请备份数据。禁止提交密钥、签名配置、APK 或真实记录。

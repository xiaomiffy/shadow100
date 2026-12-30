# 影子100 离线版

基于 [yesaiwen2008/shadow100](https://github.com/yesaiwen2008/shadow100) 的个人分支。main 保留上游代码，dev 用于离线版。包名 io.github.xiaomiffy.shadow100.offline，可与原版并存。应用私有数据不会自动迁移。

发布构建不申请 INTERNET，禁止明文流量，关闭调试和系统自动备份，并限制 WebView 加载外部资源。保留录音和音频设置权限。选择文件夹时会保留对所选目录的读取授权，建议选择专用课程文件夹。系统文件选择器可能提供云端文件，请自行选择本机文件。

卸载前先手动导出备份，并另存课程原音。导出文件在公共下载目录，卸载不会删除这些文件。导入备份会覆盖当前数据。仅导入可信资料。

## 构建

使用 JDK 21、Android SDK 36、Build Tools 35.0.0 和 Node.js 22 以上版本。Windows PowerShell 下执行以下命令。

~~~powershell
npm.cmd ci --ignore-scripts
New-Item -Force -ItemType Directory www | Out-Null
Copy-Item -Force -Recurse index.html,js,css www
node node_modules/@capacitor/cli/bin/capacitor sync android
cd android
.\gradlew.bat :app:assembleRelease
~~~

使用 Android SDK 的 apksigner 给 release APK 签名并验证。签名密钥请保存在仓库外。升级须继续使用相同密钥。

## 真机检查

打开飞行模式，冷启动后导入本地 MP3，播放后授权麦克风，录音、回放、重启并确认记录保留。手动导出备份并检查文件。另在空白环境验证恢复，保留课程原音供重新导入。

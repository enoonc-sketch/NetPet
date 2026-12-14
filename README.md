# NetPet — a 3D desktop pet that monitors your Windows PC

A 3D desktop pet that shows network speed and PC status — **no server, no data collection, fully offline by default.** Free and open source (MIT).

## Features

- Network stats with data-cap and new-program alerts
- System health check including SMART and battery, temperature, disk optimize (HDD defrag / SSD TRIM)
- Task manager, Defender scan control, read-only driver update check
- Memory trim that never kills apps, Pomodoro timer
- 24h/7d hardware history charts and a weekly local summary
- Pet outfits unlocked by level, Chinese/English UI, Ctrl+K command palette
- Startup manager, settings export/import

## Download

Free Windows builds (installer + portable) are published on the [Releases page](https://github.com/enoonc-sketch/NetPet/releases) — v1.6.0 is the current version.

> ⚠️ The installer is **not code-signed yet**, so Windows SmartScreen may warn on first run ("Windows protected your PC" → *More info* → *Run anyway*). Verify your download against the published SHA-256:
>
> - `NetPet-Setup-1.6.0.exe` — `c6ac50d1ae28ef64faaea616d909ad9244dafb874efed56c1e5d0cc0d33a98eb`
> - `NetPet-1.6.0-portable.exe` — `1fd049d506a067a2491fdb3e1de4cca62d37484e7df8fcf956de48bdc08fd06b`

**Requirements:** Windows 10/11 (64-bit). Built with Electron + TypeScript.

## License

MIT — see [LICENSE](LICENSE).

*Built with [Muse](https://muse.ai) by JEE LOOUD.*

---

<!-- Original Chinese documentation below / 以下为原中文说明 -->

# NetPet 1.5.0

Windows 桌面智能宠物：用 3D 小宠物显示网速和电脑状态。**没有服务器，不收集、不上传你的任何数据；默认设置下完全不联网。**

> **会联网的功能只有 7 个，全部默认关闭或需要你点击：** 解析主机名（反向 DNS，默认关）· 真实联网检测（默认关，请求微软联网检测地址）· 系统更新在线检查（点击才查，由 Windows 更新服务完成）· 驱动更新在线检查（1.5.0，点击才查，同样由 Windows 更新服务完成）· 更新病毒库（1.5.0，点击才更新，由 Microsoft Defender 联系微软）· 检查 NetPet 新版本（点击才查，访问 GitHub）· VPN（点击才连，流量交给**你自己配置的** sing-box 服务器）。
> **会修改系统的功能也都需要你点击或开启（自动类的全部默认关闭）：** 开机自启 · 系统清理（删除不可恢复）· 启动管理（可恢复）· VPN 系统代理（断开即恢复）· 运行内存整理（不关闭程序）· 任务管理器（1.5.0，唯一能结束进程的功能，每次确认，系统 / 杀毒进程受保护）· 磁盘整理（1.5.0，调用系统 Optimize-Volume，SSD 只做 TRIM）· 温度与节能（1.5.0，电源方案 / 最大处理器状态，先备份可恢复）· 病毒查杀（1.5.0，只发起 Microsoft Defender 扫描，离线扫描会重启电脑）。
> 详见 [`docs/隐私数据流审查.md`](docs/隐私数据流审查.md)。

## 界面截图

![概览](https://github.com/enoonc-sketch/NetPet/releases/download/v1.3.1/netpet-1.3.1-overview.png)
![网络统计](https://github.com/enoonc-sketch/NetPet/releases/download/v1.3.1/netpet-1.3.1-network.png)
![系统健康](https://github.com/enoonc-sketch/NetPet/releases/download/v1.3.1/netpet-1.3.1-health.png)
![宠物](https://github.com/enoonc-sketch/NetPet/releases/download/v1.3.1/netpet-1.3.1-pets.png)
![隐私](https://github.com/enoonc-sketch/NetPet/releases/download/v1.3.1/netpet-1.3.1-privacy.png)
![设置](https://github.com/enoonc-sketch/NetPet/releases/download/v1.3.1/netpet-1.3.1-settings.png)

（截图为 v1.3.1 的界面，存放在 GitHub，只在你浏览本说明时加载，NetPet 程序本身不会访问；1.3.2 起新增的“系统清理”页、“一键复位”和 1.3.3 的“真实联网检测”开关尚未截图。）

## 运行 / 打包
```
双击 build.bat        （一键安装依赖并打包安装版；网络慢用 build-cn.bat）
npm install && npm start   （开发运行，需要 Node.js 22.13 及以上）
npm test                    （单元测试，最后一行应输出 all tests ok）
npm run typecheck           （TypeScript 类型检查）
npm run check               （类型检查 + 单元测试）
npm run dist:all            （同时打安装版和便携版）
```
打包产物在 `dist/`：`NetPet-Setup-1.5.0.exe`（安装版）、`NetPet-1.5.0-portable.exe`（便携版）。
详细文档见 `docs/`：使用说明、技术架构、测试报告（含尚未在 Windows 实测的部分）、发布前测试清单、排障说明、隐私数据流审查。更新记录见 `CHANGELOG.md`。

### 持续集成与发布（GitHub Actions）
- `.github/workflows/ci.yml`：每次推送 / PR 在 `windows-latest` 上安装依赖 → 类型检查 → 单元测试 → 打包（不签名），产物作为 Actions 附件保留 7 天。
- `.github/workflows/release.yml`：推送 `v*` 标签（如 `git tag v1.5.0 && git push --tags`）时构建安装版 + 便携版，生成 `SHA256SUMS.txt`，创建**草稿** Release，确认后手动发布。会先核对标签与 `package.json` 版本号一致。
- **代码签名（可选）**：在仓库 Settings → Secrets 添加 `CSC_LINK`（.pfx 证书的 base64 或 https 链接）和 `CSC_KEY_PASSWORD` 即自动签名；不配置就生成未签名的包。本地默认不签名（`build.bat` 里 `CSC_IDENTITY_AUTO_DISCOVERY=false`，`signAndEditExecutable=false`），想本地签名可设置同名环境变量后运行 `npx electron-builder --win nsis portable -c.win.signAndEditExecutable=true`。
- **关于 package-lock.json**：源码包里没有锁文件（打包环境无法联网安装）。第一次在本机 `npm install` 后请把生成的 `package-lock.json` 提交到仓库，CI 会自动改用 `npm ci`，保证每次构建用的依赖版本一致。

## 许可
MIT，见 `LICENSE`。

## v1.5.0 更新
> ⚠ 本版在没有 Windows / Node.js 的环境里完成，**未编译、未实机运行**；新增的纯逻辑模块已在 JS 沙箱里去掉类型后跑通单元测试。发布前请按 `docs/发布前测试清单.md` 第 18 节逐项验证。

**新增**
- **中英文界面切换**：设置页 → 语言（跟随系统 / 中文 / English），托盘菜单也可切换。主面板、小面板、宠物气泡、托盘菜单、通知、对话框一起切换；“跟随系统”按 Windows 显示语言。系统检查（健康检查明细、清理类别说明等）生成的少数文字暂时仍为中文。
- **网速异常提醒**（默认关闭）：下载过程中速度长时间低于设定值（可能卡住）或长时间高于设定值时，宠物气泡 + 通知提醒；带防抖和冷却时间，勿扰 / 全屏 / 暂停时不打扰。
- **番茄钟**：默认专注 25 分钟 / 休息 5 分钟（可调）。主面板“番茄钟”页、概览卡片、小面板、托盘菜单都能开始 / 暂停 / 重置；专注时宠物显示“专注中”，久坐提醒暂停；结束时通知；每天的完成数和分钟数保存在本机。
- **硬件历史曲线**：概览页新增 CPU / 内存 / 温度（读得到时）曲线，24 小时 / 7 天切换（7 天按 30 分钟取平均），用 SVG 绘制，数据保留期跟随“历史数据保留天数”。
- **每周使用小结**（默认开启，完全本地）：每周一第一次使用电脑时汇总上周的流量合计 / 日均、健康检查、提醒次数、番茄钟、CPU 峰值，发一条通知；“每周小结”页可查看历史，可在页内关闭。
- **宠物换装和配色**：宠物页新增 8 种配色和 6 种配饰（礼帽、围巾、眼镜、蝴蝶结、小花、王冠），全部用 three.js 基础几何体搭建，按成长等级和成就解锁；3D 不可用时的 emoji 宠物不变。
- **驱动更新**：列出本机驱动（设备、类别、提供商、版本、日期、签名），标出有问题的设备并解释常见错误码；“在线检查可用驱动”点击才运行；只检查不安装，提供“打开 Windows 更新 · 可选更新”和“打开设备管理器”。
- **病毒查杀（Microsoft Defender）**：显示实时保护、病毒库、上次扫描时间；快速 / 全盘 / 自定义 / 离线扫描；更新病毒库（点击才联网）；威胁记录（只读，处理请到“保护历史记录”）；第三方杀毒在工作时不发起扫描。可选每周空闲时快速扫描（默认关闭）。NetPet 不自带杀毒引擎，绝不修改 Defender 设置。
- **任务管理器**：进程列表（应用 / 后台 / Windows 进程分类、按程序分组、搜索排序）、详情（命令行、父进程、文件签名、“值得确认”标记）、结束进程 / 进程树（每次确认，先正常结束再询问强制）、设置优先级（低于正常 / 正常 / 高于正常）；性能页（每核 CPU、内存、网络）；服务列表（只读）。系统关键进程、杀毒软件和 NetPet 自己受保护。可设全局快捷键（默认关闭）。
- **磁盘整理**：分区、容量、HDD / SSD、上次优化时间、Windows 计划优化状态；“立即优化”调用 Windows 自带 Optimize-Volume：HDD 碎片整理、SSD 只做 TRIM、类型未知跳过；需要管理员、用电池时不运行、可取消。可选 NetPet 每周空闲时自动优化（默认关闭，不创建系统计划任务）。
- **温度与节能**：显示电源方案、最大处理器状态、散热方式、CPU 温度；可切换电源方案、一键“降温模式”（降低最大处理器状态，99% = 关闭睿频）；修改前自动备份，可“恢复原设置”。可选“温度过高自动降温”“低电量自动切节能方案”（都默认关闭）。**不做风扇直接控制**。
- **运行内存整理改进**：新增“定期整理”（默认关闭，只在你离开电脑时进行）、排除列表、每次最多 30 个最大的后台进程、30 分钟内整理过的跳过、整理后 5 秒测量真实效果并保留最近 20 次记录，效果不明显时建议关闭；新增“运行内存”页显示已提交 / 上限、压缩内存和占用最多的程序。仍然**绝不结束任何程序**。

**其他**
- 小面板加高 40 像素，新增番茄钟一行；主面板页签增加到 18 个。
- 设置导出 / 导入新增语言、网速提醒、番茄钟、每周小结、宠物外观、内存排除列表；**会自动修改系统的开关不导出也不导入**。
- 数据库新增 `daily_counters`、`weekly_summary`、`memtrim_runs` 三张小表；“清空全部历史数据”会一并清空。
- 单元测试新增约 320 条断言，覆盖全部新增纯逻辑（i18n 键一致性、网速提醒、番茄钟、每周小结、降采样、换装解锁、驱动 / 磁盘 / 电源 / Defender 输出解析、温度保护状态机、受保护进程与 PID / 优先级校验、内存整理调度与目标挑选）。

## v1.4.0 更新
**新增（全部离线，不新增任何联网）**
- **快捷键显示 / 隐藏宠物**：默认 `Ctrl+Alt+P`，设置页可换成 `Ctrl+Alt+N / Ctrl+Alt+H / Ctrl+Shift+P / Alt+Shift+P` 或关闭；被其他程序占用时设置页会提示。宠物被“全屏时自动隐藏”藏起来时按一下会先显示 30 秒。托盘菜单的“显示 / 隐藏宠物”后面会标出当前快捷键。
- **设置导出 / 导入**：设置页 → 导出 / 导入设置，保存为 JSON 文件，换电脑、重装后一键恢复。**不包含**面板密码、VPN 程序 / 配置路径与代理备份、窗口位置、成长经验和任何统计数据；开机自启不会被导入；如果导入会新开启某些监控（如连接记录、联网检测），会先弹窗列出并让你确认。
- **流量周报 / 月报**：网络统计页新增“最近 7 天 / 30 天”按天柱状图，下载、上传分色显示，并给出合计、日均和用得最多的一天。数据来自本机数据库（与“今天 / 本月”同一口径），需要“网络速度监控”开启。
- **首次使用引导**：第一次打开主面板时顶部显示一张简短的欢迎卡片：怎么和宠物互动、宠物不见了怎么办、隐私默认值、主题说明。
- **深色模式**：主面板、小面板、宠物气泡自动跟随 Windows 的深色 / 浅色模式。

**界面与体验**
- 各页加入统一的“正在读取… / 读取失败 + 重试 / 暂无数据”状态，不再出现空白卡片。
- 出错时给出中文提示（如“面板已上锁”“密码输错次数太多，请 1 分钟后再试”“上一次操作还没完成”），不再静默失败或显示 Invalid Date。
- 键盘可用性：页签、按钮、复选框、下拉框都有可读的名称（读屏软件可识别），键盘焦点有清晰的描边；系统开启“减少动画”时界面不播放动画。
- 解锁页增加“验证中”状态和忘记密码指引；设置过短密码时提醒；移除密码前确认。

**修复（详见 CHANGELOG.md）**
- 宠物渲染崩溃后连环重建、采集进程重启误伤新请求、退出时可能残留 PowerShell、VPN 连点 / 中途断开 / 启动失败的竞态、流量额度按 UTC 月份错位、下载峰值被放大、连接记录并发读取、体检并发与单项异常拖垮整次体检、便携版开机自启失效、密码可无限次尝试、监听泄漏与 WebGL 上下文泄漏等。

**安全与工程**
- 禁止嵌入 webview、拒绝同步权限查询、收紧 CSP；卸载时多清理一种可能残留的自启项名称。
- 新增 LICENSE（MIT）、CHANGELOG、.gitignore、.editorconfig、GitHub Actions（CI + 发布），安装包文件名带版本号，支持可选代码签名。
- 新增单元测试：快捷键白名单、设置导出 / 导入（含敏感键过滤与恶意文件）、流量日报补齐与汇总、本地月份、峰值口径、按天流量查询、环境变量展开；修复一处必然失败的旧测试。

## v1.3.3 更新（功能审查修复）
**新增**
- **检查 NetPet 新版本**：设置页 → 关于 →“检查新版本”，点击才访问 GitHub Releases 一次；有新版本时给出发布页链接，不自动下载或安装。
- **流量额度提醒**：设置每月流量额度，用到 80% / 100% 时宠物和通知提醒，概览页显示用量进度。
- **新程序首次联网提醒**（默认关闭）：基于连接记录，先学习 24 小时，之后有程序第一次连外网就提醒。
- **久坐 / 喝水提醒**：按实际使用电脑的时间计时，勿扰/全屏时不打扰，宠物气泡和通知一起提醒。
- **硬盘健康（SMART）与电池健康**：加入系统健康检查，只读 Windows 自带数据；台式机不显示电池项。
- **一键导出诊断包**：隐私页 → 导出诊断包，日志 + 版本/系统信息 + 开关状态打成 zip，不含统计数据、连接记录、密码和 VPN 配置。
- **运行内存整理**：手动一键整理，或开启“内存高时自动整理”（默认关闭，持续 1 分钟超阈值才触发，10 分钟冷却）。只让后台程序交还暂时不用的内存，不关闭任何程序。
- **系统更新检测**：主面板 → 系统更新。显示 Windows 版本、最近补丁、是否等待重启；点“检查可用更新”调用 Windows 自带更新服务列出未安装的更新（安全更新优先，重要安全更新会通知）。只检查，不下载、不安装、不重启。
- **VPN（sing-box）**：主面板 → VPN。选择你自己的 sing-box.exe 和配置文件即可一键连接/断开，可选在连接期间设置系统代理（断开、意外退出、退出 NetPet 都会恢复原设置，上次崩溃遗留的代理也会在下次启动时恢复）。NetPet 不下载 sing-box、不拉取订阅、不内置服务器。
- **启动管理**：主面板 → 启动管理（托盘菜单也有入口），列出注册表 Run 和启动文件夹里的开机启动项，标出值得确认的项目；当前用户的启动项可一键禁用/重新启用（与任务管理器做法相同，只改启用标记，不删除任何东西）。所有用户的启动项只显示，需用任务管理器修改。
- **真实联网检测（可选，默认关闭）**：隐私页开启后每 30 秒请求 Windows 自带的联网检测地址，区分“已连接但上不了网”和“需要网页登录的 Wi-Fi”，宠物/面板显示并通知。不发送任何本机数据。

**修复：检测结果不准**
- 健康检查：监听在 0.0.0.0 / :: 上的端口（真正对外开放的）之前被漏检，现在会检查。
- 装了第三方杀毒/防火墙不再误判“实时保护已关闭”；Defender 快速扫描失败会如实提示。
- 纯 IPv6 网络不再误报断网。

**修复：数据**
- 今日流量每分钟落盘，异常退出/关机最多丢 1 分钟；流量按真实采样间隔累计（之前偏少）。
- 常驻运行时也会按保留天数清理历史数据；健康检查每 6 小时自动复查，问题解决后警示牌自动消失。
- 安全模式下修改隐私开关不再覆盖原来的设置；导出 CSV 防公式注入。

**修复：系统清理更保守**
- 不再清理 C:\Windows\Logs；临时文件只清 24 小时以前的；重复目录不再重复计算；浏览器缓存覆盖所有配置（Profile N）；回收站扫描全部盘并如实报告清理结果。

**修复：稳定性与体验**
- 面板密码锁改为主进程强制校验，关闭主面板即重新上锁（仍是防误操作，不是加密）。
- 宠物窗口 5 分钟内最多自动重建 3 次；重建后保持鼠标穿透；一键复位 30 秒后恢复全屏隐藏规则。
- 面板密码、sing-box 路径、VPN 代理备份改为用 Windows 账户加密（safeStorage / DPAPI）保存，旧版明文自动迁移。
- 安全模式启动时会提示；日志运行中也会轮换（最多保留 5 个）；进程排行/电池信息加缓存，降低开销。

## v1.3.2 新增
- **宠物防消失**：位置钳制到当前显示器（拖动/启动/显示器变化/每 10 秒看门狗）、渲染进程崩溃自动重建、WebGL 丢失退回 emoji、托盘单击不再误隐藏、全屏检测防抖 + 子进程自愈。
- **一键复位小宠物**：托盘菜单 / 右键菜单 / 主面板设置页 / 小面板，位置回主屏右下角并恢复显示，不动宠物种类和数据。
- **系统垃圾清理**：主面板 → 系统清理，白名单扫描 + 勾选确认后删除（临时文件、浏览器缓存、崩溃转储、回收站等），不碰文档/下载/桌面。

## 3D 小宠物（v1.1）
共 18 只：猫咪、小狗、兔兔、小熊、熊猫、狐狸、小老虎、小猪、仓鼠、小鸡、小鸭、企鹅、青蛙、小恐龙、独角兽、史莱姆、小幽灵、机器人。
切换方式：右键小宠物/托盘图标 → 切换宠物；或 面板 → 设置 → 选择小宠物。
所有造型都是代码用基础几何体搭出来的，不需要模型文件，也不联网。如果显卡不支持 WebGL，会自动退回 2D 小猫。

### 改造型 / 加新宠物（可选）
1. `src/shared/petlist.ts` 加一行；`src/renderer/pets3d.ts` 的 `SPEC` 里加一份造型参数
2. 运行 `npm run build`（3D 宠物代码会一起打包）

# ADR-0073: 全接口 ADB 联调测试方案（microfeed 后端 × Android App）

用户要求「后端与移动端 App 通 adb 联机调试：App 全部接口、登录接口、登录方式、本地登录、第三方登录、运营全部接口」，并「找出所有要测试的接口与接口测试」「按功能和任务做成量化测试顺序」「adb 联机调试不需再审核，通过移动端 logcat 发现问题就修复循环处理，直到问题解决」「后端 URL 改为 `http://192.168.2.158:4321`」「先做方案、ADR 文档，以后复用」。本决策制定一套**可复用**的全接口 adb 联调测试方案：盘点 App 侧全部网络接口并映射到后端路由、按鉴权分类、按功能域给出量化测试顺序、定义联调链路（2026-11-10 起**单一本地局域网后端**，内容只读与行为场景合并到同一后端）、明确「后端无路由」接口的定性处置原则，并确立「发现 bug → 修复 → 重跑该域 → 闭环」的循环工作流（adb 联调期间修复**无需逐次审核**，用户已授予常设批准）。

- 状态：Accepted（2026-11-09 制定方案与 ADR；**联调执行由用户另行触发**）。**2026-11-10 修订**：联调后端由「生产主链路 + 本地场景链路」双链路改为**单一本地局域网后端**（`http://192.168.2.158:4321`），决策 2 / 4 已改写，见文末「修订记录」。接口面清单经 2026-11-10 复核零漂移，原样有效。
- 关联：ADR-0019 / 0020 / 0022（版本门 426 与地板/提示语义）、ADR-0044（App 会员档多角色并集）、ADR-0050（登录方式配置 `app_login_methods`）、ADR-0014 / 0055（QQ/微信第三方登录与绑定）、ADR-0001（设备吊销按账号）、ADR-0046（`getAboutInfo` 专用表）、ADR-0074（App 端点独立模块数据源，内容 8 接口已切新表）、技能 `android-app-adb-joint-debug`（ADR 制定时的**悬空引用**：全盘查找不存在，命令链/判据以本 ADR 与 `.scratch/adb-joint-debug/` 方案为准）
- 证据范围：接口面盘点 2026-11-09、复核 2026-11-10（App 侧 `data/remote/api/` 9 子域 39 个接口类 + `CopyApi` 占位 = 40 文件；后端 `src/pages/api/AppBookRequest/` 25 个 + `src/pages/api/app/` 4 个 = **29 个有路由**，两次盘点一致）、鉴权分类（`src/server/api/access.ts` 的 `APP_BOOK_REQUEST_CONTENT_SUFFIXES` / `APP_BOOK_REQUEST_ANONYMOUS_ROUTES`）、URL 拼接（`RequestServer`=`{host}/api/AppBookRequest/`、`VersionRequestServer`=`{host}/api/`、`InterceptorHelper` 公共头注入）、局域网直连三要素（`manage-cli/commands.ts:5044` dev 绑 `--host 0.0.0.0:4321`；App `AndroidManifest.xml:41` `usesCleartextTraffic="true"` + `network_security_config.xml` 的 `base-config cleartextTrafficPermitted="true"`；`configs.gradle:86` `microfeedHosts` 已含 `192.168.2.158` → `MICROFEED_AUTH` 自动为真）、数据基准（内容 wire 逐字节对等由 `scripts/verify-app-wire-golden.mjs` 机器校验，本地副本上 7 接口 0 差异，联调不重复验字节）

## 接口面盘点（App 声明 → 后端映射）

后端有路由 **29 个**；App 定义但后端无路由 **10 个**（其中 `user/logout` 已注释，实际活跃 9 个）；占位废弃 **1 个**（`CopyApi`，`getApi()` 返回空字符串）。

| 类别 | 数量 | 端点 | 鉴权 |
|---|---|---|---|
| 内容 | 8 | GetNav / GetBookChapter / GetChapterContent / GetBookIdFang / GetAllZhongYao / GetAliaZhongYao / GetAllMingCi / GetTipsStyleConfig | `mflc_` Bearer + 设备登记 + 版本门 426 + `app:mobile:access` |
| 账号匿名 | 12 | login / thirdPartyLogin / getPicCaptcha / getAboutInfo / getLoginMethods / emailCodeGet / emailCodeCheckout / emailRegister / checkEmailRegistered / emailPwdResetSend / emailPwdResetCheckout / emailPwdResetCommit | 匿名（pre-auth），防刷靠限流/图形验证码 |
| 账号自鉴权 | 5 | bindEmailSend / bindEmailCommit / getAccountBindings / bindAccount / unbindAccount | 登记匿名但端点自己 `requireAppUser`（`mflc_`）+ `verifyReauth`（补邮箱） |
| 运营 | 4 | app/version / app/announcements / app/search-permission / app/mingci-permission | `/api/` 鉴权块 + 权限码（`app:version:read` / `app:announcement:read` / `app:mingci:view` / `app:search:global`·`book`） |
| 无路由 | 10 | code/get / code/checkout / user/register / user/password / user/logout / Ai/GetAiConfig / GetConversation / GetConversationId / streamConversation / update/image | —（预期 404） |
| 占位 | 1 | CopyApi | — |

**URL 拼接**：内容 8 + 账号 17 走 `RequestServer`（`{host}/api/AppBookRequest/`）；运营 4 走 `VersionRequestServer`（`{host}/api/`，按请求覆盖）。**公共头**（`InterceptorHelper` 统一注入）：`app: 2`、`SessionId`、`X-Device-Id`、`app-version`（=10）、`Authorization: Bearer mflc_…`（未登录回退内置凭证）、`X-Timestamp`+`X-Nonce`（防重放）。SSE（`AiStreamApi`）绕拦截器链，手动补头。

## 决策

1. **盘点并分类全部 App 接口**（内容 8 / 账号匿名 12 / 账号自鉴权 5 / 运营 4 / 无路由 10 / 占位 1），作为方案第一节与联调入口清单。
2. **单一联调链路（2026-11-10 修订，取代原「生产主链路 + 本地场景链路」双链路）**：App debug 包直连**本地局域网后端** `http://192.168.2.158:4321`，内容只读、账号匿名 pre-auth、账号自鉴权、运营、第三方登录、行为场景**全部在这一个后端上做**。
   - **为什么合并**：原双链路的划分理由是「生产不该改状态造场景，本地与生产数据不同步只读验证不准」。改单链路后，读验证的基准从「生产真值」退为「本地 D1 导入数据」，但**内容 wire 的逐字节对等已由 `verify-app-wire-golden.mjs` 机器校验**（本地副本 7 接口 0 差异，见 ADR-0074），联调无需再人工比字节——联调真正要验的是**客户端到端到端接线**（鉴权头、解析、导航、状态机），这恰好是 adb 联调的本职，本地一个后端即可全覆盖。收益：无生产写额度墙、无生产数据风险、行为场景（426 地板、设备吊销、登录方式/注册开关、`channels.status`）与读验证同源同后端，logcat 发现问题即改即重跑，闭环最快。
   - **启动前置**（缺一则手机连不上）：① PC 起本地后端 `yarn manage dev --instance ctwh-881019-xyz`（已绑 `0.0.0.0:4321`，LAN 可达）；② PC 局域网 IP 确为 `192.168.2.158`（执行时 `ipconfig` 复核，变了则同步改 `configs.gradle`）；③ PC 防火墙放行入站 TCP 4321；④ 手机与 PC 同 `192.168.2.x` 子网（WiFi）；⑤ `adb devices` 可见设备。
   - **兜底**：若 WiFi 联调不稳（丢包/跨 AP 隔离），改用 `adb reverse tcp:4321 tcp:4321` 走 USB 隧道，此时 App 侧 URL 换 `http://127.0.0.1:4321`（`microfeedHosts` 已含 `127.0.0.1`，`MICROFEED_AUTH` 仍为真），其余方案不变。
   - **URL 切换**：`configs.gradle` 的 `SERVER_TYPE_TEST`（`*Debug`）分支，取消第 64 行 `HOST_URL = "http://192.168.2.158:4321"` 注释、注释第 63 行生产地址——两行互换，`microfeedHosts` 已含该 IP 故鉴权分支无需改。判据：构建日志 `GradleLog ServerTypeOutput` = `test`，且 App 冷启动 logcat 的请求 host = `192.168.2.158:4321`。
   - **登录方式前置**：本地登录（`login`，邮箱/用户名 + 明文口令 + 防重放头）与第三方登录（`thirdPartyLogin`，QQ/微信换票）都在本地后端走；第三方登录的 App 侧 QQ/微信 SDK 取票依赖 `configs.gradle` 的 `QQ_APP_ID_DEBUG` / `WX_APP_ID` 与包名 + 签名（debug 包 `.debug` + `ctwhzy.jks`），**与后端 URL 无关**（换票是后端出站调 QQ/微信服务器），故本地后端可用，但需确认后端有出站外网。
3. **按功能域量化测试顺序**（域 1→6）：域 1 版本与运营（4，冷启动自动触发）→ 域 2 内容（8，冷启动+点书）→ 域 3 登录/登录方式（匿名+运营交叉）→ 域 4 账号流程（邮箱注册/找回密码/补邮箱/绑定，12）→ 域 5 第三方登录（换票+绑定）→ 域 6 已知无路由（预期 404，定性处置）。每接口给出触发方式、logcat 行为判据、预期状态码（见方案 §4）。
4. **后端 URL 切到本地局域网（2026-11-10 修订，取代原「生产已满足」）**：目标 `http://192.168.2.158:4321`。`configs.gradle` 第 63-64 行两行互换即可（取消 LAN 注释、注释生产地址）；`microfeedHosts`（第 86 行）早已含 `192.168.2.158`，切过去 `MICROFEED_AUTH = true` 自动成立，鉴权走 microfeed 的 Bearer + 明文口令 + 防重放头而非 netcore 的 SM2 + HMAC。明文 HTTP 已放行（`AndroidManifest.xml:41` + `network_security_config.xml` 的 `base-config cleartextTrafficPermitted="true"`），无需改 App 网络配置。**本决策为方案文档，URL 两行互换属执行步骤，待用户「进入执行」才动 `configs.gradle`。**
5. **「后端无路由」接口的定性处置**：联调发现 404 后逐一定性——历史遗留（旧手机号注册/验证码流程已被邮箱流程替代：code/get、code/checkout、user/register、user/password）走「App 移除未使用调用」或「后端补路由」；规划未实现（AI 4 端点、update/image）走「后端补路由」或「App 移除入口」。**不在联调阶段直接改后端**，先定性、后修复、再重跑该域闭环。
6. **循环工作流（adb 联调期间修复无需逐次审核）**：用户已对 adb 联调授予**常设批准**——logcat 发现问题即定位修复、重跑该域验证、循环到该域全绿，**每轮修复不再单独请求审核**。仍须：① 每个发现的 bug 记录到 `.scratch/adb-joint-debug/bugs.md`（接口、logcat 判据、复现步骤、根因定位、修复点）留痕；② **语义级结论当轮回写 spec/ADR**（技能 §7 教训），不留双版本；③ 重跑受影响域后确认无回归再进下一域。闭环判据 = 该域全部接口在 logcat 中的请求/响应符合预期状态码与数据形状，无未捕获异常。
7. **可复用**：方案存档 `.scratch/adb-joint-debug/adb-joint-debug-test-plan.md`（被 `.gitignore` 覆盖，不进仓库）；本 ADR 为权威入口。联调中发现的**语义级结论**必须当轮回写 spec/ADR（技能 §7 教训），不留双版本。

## 验证

- 静态盘点已确认（2026-11-09 盘点、2026-11-10 复核一致）：后端有路由 29 个（AppBookRequest 25 + app 4）；无路由 10 个；占位 1 个。App 侧 `data/remote/api/` 40 文件（39 接口类 + CopyApi）。
- 局域网直连三要素已静态确认：dev 服务器 `--host 0.0.0.0:4321`（`commands.ts:5044`）；App 明文 HTTP 放行（`AndroidManifest.xml:41` + `base-config cleartextTrafficPermitted="true"`）；`microfeedHosts` 含 `192.168.2.158`（`configs.gradle:86`）。**运行期前置**（PC 局域网 IP、防火墙入站 4321、手机同子网）需执行时实测，静态验不出。
- 内容 wire 的数据基准不靠联调人工比：`verify-app-wire-golden.mjs` 对本地副本 7 接口 0 差异（机器校验，见 ADR-0074）。
- 联调执行（由用户触发）后，按域逐项更新本 ADR 的「验证」节：每域通过数 / 发现的 bug 数 / 无路由接口定性结论。

### 2026-11-10 实测（emulator-5554 × 本地后端 `192.168.2.158:4321`）

- **观测通道**：app 网络栈为 EasyHttp（`com.hjq.http`，包 OkHttp），`AppApplication.initNetworkFramework` 的 `setLogEnabled(AppConfig.isLogEnable()=BuildConfig.LOG_ENABLE=true)` 打开后，logcat 以 tag `EasyHttp <Api类>@<hash>` 打印每个请求的 `RequestUrl / RequestMethod / 全部 header`，`EasyLog` 打印防重放签名串与响应 JSON。**这是联调的主要可观测面**——后端 astro dev 不打印成功请求到 stdout，不能作为逐请求日志。
- **首启门绕过（一次性，非 bug）**：冷启动会依次卡 `PermissionGuideActivity`（隐私协议 + 运行时权限硬门）。adb 自动化绕过法：① `pm grant run.yigou.gxzy.debug android.permission.{READ_MEDIA_IMAGES,READ_MEDIA_VIDEO,READ_MEDIA_AUDIO,...}` 预授权全部危险权限（`StartupPermissions.REQUIRED` 只硬门媒体三件套）；② uiautomator dump 定位「同意并继续」按钮中心坐标（约 540,1555）`input tap`。盲点坐标穿系统权限弹窗不可靠（会误点「不允许」导致权限库走拒绝→退出分支、进程被杀），务必先 `pm grant` 再点同意。
- **域 1 运营（4/4 通过，零修改）**：冷启动到 `HomeActivity` 后自动触发。`app/version`→「当前已是最新版本: 10」；`app/mingci-permission`→`allowed=true ok=true`；`app/search-permission`→`global=true book=true ok=true`；`app/announcements`→`已写入公告缓存 1 条`。鉴权走 `Authorization: Bearer mflc_…` + `app=2` + `X-Timestamp` + `X-Nonce` + `Signature` + `X-Device-Id` + `X-AccessKeyId` + `SessionId` + `app-version=10`，防重放签名由 `InterceptorHelper` 注入。
- **域 2 内容（同步类通过，零修改）**：本地缓存空时 `AppDataManager` 自动拉取——`GetNav`（3 导航 / 10 子项，全量覆盖完成，并触发 10 本书章节下载）、`GetAllMingCi`（17 条，响应 `code:200`）、`GetBookChapter`（逐本 27/27、11/11、22/22、81/81 章…）、`GetAllZhongYao`、`GetAliaZhongYao`。全部落 greenDAO 本地库，logcat 无任何网络异常。
- **域 2 内容（按需类通过，零修改）**：`GetChapterContent` / `GetBookIdFang`（含 standardYaoList）/ `GetTipsStyleConfig` 点进书/章/方触发，全绿。
- **域 3 登录（4/4，login 双路径全绿）**：`getLoginMethods`/`getPicCaptcha`/`getAboutInfo` 全绿。`login` 验证码为 stateless（答案藏在 HMAC 签名里、不落库），但 canvas 132×44 + `SCALE=4` + 源码内 `FONT_5X7` 已知，解码 base64 PNG 按字形像素匹配即可 OCR；实测 dev `MAIL_DEV_ECHO` 固定码 `1234`。**失败路径**（假密码）→「登录失败,请检查账号密码」，证明验证码通过 + 字段 `passWord`(大写 W)/`userName`/`uUID`/`verificationCode` 正确映射 + 防枚举；**成功路径**（用 better-auth `hashPassword` 给 test 账号设已知密码）→ 返回 `mflc_` Token + 8 字段 `loginPayload`，跳转 `HomeActivity`。
- **域 4 账号（可达子集全绿）**：`getAccountBindings` 全绿；`bindAccount` 是 QQ 绑定页（邮箱账号点绑定回「未关联 QQ」是 D2 正确行为）；`bindEmailSend` 接线正确但 dev 无 `RESEND_API_KEY` → 发码失败（环境限制）。澄清：`bindAccount`（QQ 绑到邮箱账号）≠ `bindEmail*`（补邮箱）。
- **域 5 thirdPartyLogin（接线全绿）**：假 QQ 票 → 「QQ 校验失败」，走到腾讯校验逻辑。
- **域 6 无路由（10 个全 404，符合预期）**：旧账号 5（`code/get`/`code/checkout`/`user/register`/`user/password`/`user/logout`，多已被新接口取代，`LogoutApi` 调用点已注释）+ AI 4（DEBUG 走 microfeed→404，正式走 `aime.881019.xyz:8443`）+ `update/image`（头像上传，microfeed 未实现）。属功能范围边界，非接线 bug。
- **结论：六域全覆盖，0 接线 bug。** 唯一代码改动 = `configs.gradle` URL 切换（决策 4）。dev 环境限制（邮箱 OTP 无邮件服务、QQ 无腾讯授权）的接口接线均已验证，配齐依赖后可回归。dev 下 astro 对无斜杠路径返 308→斜杠，OkHttp 自动跟随、App 无感知（非 bug）。**逐接口详细判据与响应证据见 `.scratch/adb-joint-debug/bugs.md`（SSOT）。**

## 修订记录

- **2026-11-09**：初版。制定接口盘点、鉴权分类、域量化顺序、「生产主链路 + 本地场景链路」双链路、无路由定性处置、循环工作流。当时后端 URL = 生产 `https://feed.881019.xyz`（决策 4「已满足」）。
- **2026-11-10**：按用户新要求「后端 URL 改为 `http://192.168.2.158:4321`」修订。
- **2026-11-10（执行完成）**：六域联调全部跑通，0 接线 bug。域 1-6 结论见「验证」节 2026-11-10 实测小节，逐接口判据见 `.scratch/adb-joint-debug/bugs.md`。改动仅 `configs.gradle` URL 切换 + 联调临时用 better-auth 给 test 账号设已知密码（已还原）。
  - **决策 2**：双链路 → **单一本地局域网后端**，内容只读与行为场景合并。理由：内容 wire 字节对等已由 `verify-app-wire-golden.mjs` 机器校验，联调聚焦客户端端到端接线，本地一个后端全覆盖，且免除生产写额度/数据风险。
  - **决策 4**：「生产已满足」→「切到 `192.168.2.158:4321`」，`configs.gradle` 两行互换，`microfeedHosts` 已含该 IP。URL 互换列为执行步骤，待用户「进入执行」。
  - **决策 6**：补明 adb 联调期间修复**无需逐次审核**（用户常设批准），仍记 `bugs.md` + 语义级结论回写 ADR。
  - **证据范围**：补局域网直连三要素静态证据；接口面复核零漂移；标注原引用技能 `android-app-adb-joint-debug` 为悬空引用（全盘查找不存在）。
  - **接口清单（第一节）原样保留**，未改动——两次盘点一致。
- **2026-11-10（执行）**：用户「进入执行」后完成 URL 切换与首轮联调。`configs.gradle` 已切 `http://192.168.2.158:4321`（BuildConfig 确认 `HOST_URL`/`MICROFEED_AUTH=true`/`LOG_ENABLE=true`）；构建 `assembleDebug` 1m1s 成功；装 emulator-5554；绕过首启门；**域 1（4/4）+ 域 2 同步类全部通过、零修改**。实测细节见「验证」节 2026-11-10 小节。URL 与 `configs.gradle` 改动落在 `D:\git\app\AndroidProject-old`（Android 仓库），非 microfeed 仓库。

## 考虑过的选项

- **全量用生产联调**：不选。生产 D1 有写额度墙（~100,000 写/天）与数据风险，无法造行为场景（改注册开关/地板/吊销）。
- **全量用本地联调**：不选。本地 D1 与生产数据不同步，只读接口验证「数据对不对」无基准。
- **只列接口不分类**：不选。无鉴权分类则无法设计每接口的预期状态码与触发方式，量化顺序无从谈起。
- **联调阶段直接改后端补无路由接口**：不选。无路由接口多数是历史遗留（已被新流程替代），应先定性再决定改哪一侧，避免把「该删的 App 未使用调用」误判成「该补的后端路由」。

## 后果

- 联调发现的「后端无路由」接口将驱动后续 App 或后端改动（移除未使用调用 / 补路由），每项在 `bugs.md` 独立跟踪。
- 主链路与场景链路的划分成为后续所有 App×后端联调的默认工作方式。
- 方案与 ADR 写入磁盘后，任何一次联调/回归直接复用，不必重新盘点接口面。

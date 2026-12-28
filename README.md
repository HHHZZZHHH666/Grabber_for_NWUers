# Grabber_for_NWUers

适配正方教务系统 V-9.0 的非官方选课助手，针对 NWU 做了优化。其他使用正方 9.0 的高校也可试用，实际兼容性取决于学校配置。**Windows 桌面端**和 **Node.js 命令行版**均支持自动发现选课分项、按教师和时间筛选教学班、检查余量。首次使用请先在模拟模式核对结果。

## [下载 Windows x64 公开测试版 v0.1.5](https://github.com/HHHZZZHHH666/Grabber_for_NWUers/releases/tag/v0.1.5)

本版修复了刷新分项时误报登录过期的问题。刷新时先显示分项列表，课程数量随后逐项更新。标有「上次」的数字是当前档案的历史计数。只想更新一个分项时，点击该行的刷新按钮即可。

在「添加课程」中填写同一组名，即可设置多选一或多选 N 和组内优先级。留空的目标继续独立处理。「档案管理」支持导出、导入同一教务站点的课程和分项。遇到问题，可在「运行日志」导出脱敏 TXT，检查后附到 [GitHub Issue](https://github.com/HHHZZZHHH666/Grabber_for_NWUers/issues/new)。请勿上传档案 JSON、账号密码、登录状态文件或原始日志。

软件启动后会在后台检查 GitHub Release。发现新版本时，点击顶部更新按钮，程序会下载 GitHub 官方安装包并用 SHA256SUMS.txt 校验，通过后打开安装向导。更新检查不会阻塞启动，也不会在任务运行中下载或替换文件。

## [演示视频](https://www.bilibili.com/video/BV1JfSLzQEFB/?share_source=copy_web&vd_source=3d36b035fa97c80c15f99e4df09f36aa)

推荐从 Assets 下载 **Green.zip 绿色版**，完整解压一次，以后直接运行文件夹中的 `Grabber_for_NWUers.exe`。也可选择 `Setup.exe` 安装版或 `Portable.exe` 单文件版。单文件版每次启动都会解压，等待时间较长。三种版本均未签名，Windows 可能提示未知发布者。需要 Chrome 或 Edge，无需另装 Node.js。

## 来源与致谢

本项目基于 [ThisIsLittleSky/grabber](https://github.com/ThisIsLittleSky/grabber) 独立维护。感谢原作者 [ThisIsLittleSky](https://github.com/ThisIsLittleSky) 开源选课工具、提供基础实现和接口分析文档；桌面端工程骨架取自 [electron-vite-vue](https://github.com/electron-vite/electron-vite-vue)。本项目在此基础上增加了多页签自动发现、教学班优先级筛选、冲突保护、Windows 单窗口桌面端与离线回归测试。

保留原项目与桌面模板的版权声明，两份 MIT 许可分别保存于 [LICENSE](LICENSE) 与 [desktop/LICENSE-TEMPLATE-MIT.txt](desktop/LICENSE-TEMPLATE-MIT.txt)。

> 请遵守学校的选课规定。选课接口开放期已实测分项查询、教学班筛选、余量读取和单门课程正式提交。提交后请到教务系统的已选课表核实结果。自动退课尚未经过线上验证，建议保持关闭。请勿公开个人配置、登录状态、请求模板或运行日志。

---

## NWU 版做了哪些改进

以下对照基于原作者的 [`3c48836` 版本](https://github.com/ThisIsLittleSky/grabber/tree/3c488367bc9495e2ee73d0d66de16c0a0f54aa88)。原版已实现浏览器登录、会话复用、课程轮询、自动提交和冲突重选。NWU 版沿用这套流程，重点改进了分项查询、教学班筛选和误操作防护。

| 使用场景 | 原版 | NWU 版 |
| --- | --- | --- |
| 提前启动 | 登录后等待页面发出查询请求，采集参数 | 识别尚未开放的提示，先保存会话并定时刷新，开放后自动发现分项 |
| 跨分项找课 | 一次按一个课程类别查询，默认类别为 `10` | 默认依次查询发现的所有分项，例如主修、体育和英语。支持分页、去重，也可指定单个类别 |
| 选择教学班 | 按课程号、教学班 ID 或关键词匹配列表 | 每门课可单独设置教师优先级、班号、时间和地点。最高优先级并列或模糊匹配多门课时暂停，避免误选 |
| 模拟运行 | 显示课程列表匹配结果 | 展开教学班详情，标出符合条件的班级，区分满员、余量未知和缺少提交凭据 |
| 处理时间冲突 | 从冲突课程中寻找可退的选修课并重选 | 默认关闭自动退课。开启后要求时间可完整解析，且只有一门冲突课并可退。退后重选未确认时暂停并提醒核对 |
| 登录失效 | 运行中提示重新登录并停止 | 主程序可重新打开登录窗口，登录后继续运行，保留已完成和待人工核对的课程 |

**已选判定按课程处理。** 教师和时间用于筛选尚未选上的课程。只要已选课表中有同一门课，程序就会标记完成，即使任课教师不同也不会自动换班。

v0.1.1 通过 422 项核心离线断言、46 项桌面端单元测试和 8 项界面测试，覆盖多分项查询、候选排序、重复提交保护、会话恢复、档案隔离与自动登录。实际选课结果以教务系统为准。

---

## Windows 桌面端（无需终端）

桌面端位于 `desktop/` 目录，复用仓库根目录的唯一业务核心 `grab.js` 与 `lib/`：
- **默认安全**：每次启动默认「模拟运行（零提交）」、冲突自动退课默认关闭且不持久化；登录密码由独立浏览器窗口处理，软件默认不保存密码。
- **档案管理** 支持选择和删除本地档案，按教务地址与档案隔离登录状态、查询缓存和日志。清除登录会保留档案及已设置的自动登录信息。
- **可选自动登录** 仅适配 NWU，其他高校页面可能无法使用。在「档案管理」中启用后，账号密码由 Windows 在本机加密保存。启动时自动连接当前档案，不会自动选课。遇到验证码需手动完成验证。
- **单窗口流程**：顶部连接状态与设置 → 分项自动/指定选择 → 目标课程表格与添加/编辑弹窗 → 主控启动/停止 → 实时脱敏日志（最近 500 行）。

### 桌面端开发、测试与打包命令（PowerShell，在仓库根目录执行）

```powershell
# 1. 安装桌面依赖（首次生成锁文件后使用 ci）
npm.cmd --prefix desktop ci

# 2. 类型检查（覆盖主进程、沙箱预加载、渲染进程）
npm.cmd --prefix desktop run typecheck

# 3. 离线单元测试与界面交互测试
npm.cmd --prefix desktop test
npm.cmd --prefix desktop run test:ui

# 4. 本地开发启动
npm.cmd --prefix desktop run dev

# 5. 构建 Windows x64 绿色版（ZIP）、安装版（NSIS）与单文件版（Portable），关闭自动发布
npm.cmd --prefix desktop run build:win

# 6. 核验打包产物（ASAR、白名单核心、双份许可、离线冒烟与 SHA-256 清单）
npm.cmd --prefix desktop run verify:package
```

从 v0.1.2 本地构建起，推荐完整解压 `Green.zip` 到独立文件夹，直接运行其中的 `Grabber_for_NWUers.exe`。日常使用可为它创建桌面快捷方式。安装版也只需安装一次。单文件 Portable 每次运行时都要解压。校验脚本将逐个比对 ZIP 与 `win-unpacked` 内的文件，并在全部通过后写入 `SHA256SUMS.txt`。

> 若出现浏览器无法启动提示，请确认本机已安装最新版 Chrome 或 Microsoft Edge，或在桌面端「设置」中切换登录浏览器偏好。

---

## 环境与快速开始（命令行版）

- 本地测试环境为 Node.js 24 和 Chrome。也可使用 Edge 或 Playwright Chromium。
- 在项目根目录打开 PowerShell，依次运行以下命令。

```powershell
npm ci
if (-not (Test-Path -LiteralPath config.json)) { Copy-Item config.example.json config.json }
# 编辑 config.json，只需填写 base、目标课程 targets 与 dryRun（先保持 dryRun: true）
node grab.js
```

> 若 Windows PowerShell 限制脚本执行策略，可将 `npm` 替换为 `npm.cmd`。登录若出现验证码需人工输入，本工具不做验证码识别或绕过。

---

## 配置说明（虚构示例）

以下示例全部使用虚构地址、课程号与教师名（注意：无需填写 `kklxdm`、隐藏域或接口模板）：

```json
{
  "base": "https://jwgl.example.edu.cn/jwglxt",
  "indexPath": "/xsxk/zzxkyzb_cxZzxkYzbIndex.html",
  "gnmkdm": "N253512",
  "targets": [
    {
      "kch": "100101",
      "kw": "示例大学物理",
      "teacher": "李某,张某",
      "cls": "02",
      "jxbmc": "",
      "sksj": "星期二第1-2节",
      "jxdd": "",
      "jxb": "",
      "njdm_id": "2025"
    }
  ],
  "intervalSec": 2.5,
  "pageSize": 50,
  "maxPages": 10,
  "checkSeat": true,
  "minSeat": 1,
  "autoDropOnConflict": false,
  "dryRun": true,
  "headless": false,
  "browserChannel": "chrome",
  "loginTimeoutMin": 5,
  "waitOpenMin": 30,
  "waitOpenRefreshSec": 5,
  "login": {
    "username": "",
    "password": ""
  },
  "notify": {
    "webhook": "",
    "beep": true
  }
}
```

### 关键配置项

| 键 | 默认值 | 说明 |
|---|---|---|
| `base` | 必填 | 教务系统根地址（如 `https://jwgl.example.edu.cn/jwglxt`） |
| `indexPath` / `gnmkdm` | `/xsxk/zzxkyzb_cxZzxkYzbIndex.html` / `N253512` | 自主选课入口路径与功能模块代码 |
| `targets` | 推荐数组 | 目标课程意图规则数组：单条规则内非空字段为 **AND**；字段内中英文逗号/换行分隔为 **OR**，其中 `teacher` / `cls` / `sksj` / `jxdd` 按填写先后排优先级。单字段旧版单对象仍兼容；若旧版单对象混填多个定位字段（`kch`/`jxb`/`kw`/`jxbmc`），启动前直接报错并提示拆分为独立数组规则 |
| `dryRun` | `true`（缺省开启） | **仅允许布尔值**。`true` 仅自动发现并输出详情匹配诊断，选课与退课调用均为 `0`；仅明确设为 `false` 才武装实跑提交 |
| `kklxdm` | 可选（缺省为空） | 可选覆盖项。缺省时程序自动发现并串行扫描全部候选页签；填写单值（如 `"10"`）或多值（如 `"01,10"`）时仅扫描指定类别页签 |
| `checkSeat` | `true`（缺省开启） | **仅允许布尔值**。开启时对已知余量低于 `minSeat` 的教学班直接跳过；余量未知时明确提示「无法确认最低余量」并继续尝试提交 |
| `minSeat` | `1` | 余量阈值，已知余量达到 `minSeat` 即允许提交 |
| `autoDropOnConflict` | `false`（缺省关闭） | **仅允许布尔值**。是否允许在满足严格条件时自动退选冲突通识选修课 |
| `intervalSec` | `2.5` | 轮询间隔秒数（最低不小于 1，建议不低于 1.5） |
| `pageSize` / `maxPages` | `50` / `10` | 课程列表分页大小与最大页数 |
| `browserChannel` / `headless` | `"chrome"` / `false` | 优先复用的本机浏览器渠道（缺失时自动回退）与无头开关 |
| `loginTimeoutMin` / `waitOpenMin` / `waitOpenRefreshSec` | `5` / `30` / `5` | 登录等待、未开放选课自动刷新蹲守时长（分钟）及刷新间隔（秒） |
| `login` | `{username:"",password:""}` | 可选预填登录凭据；出现验证码仍需人工处理 |
| `notify` | `{webhook:"",beep:true}` | 通知 Webhook 与提示音开关 |

> 严禁向 `dryRun`、`checkSeat`、`autoDropOnConflict` 填入 `"true"`、`"false"`、`0`、`1`、`null` 或空串，否则启动前直接报错。

---

## 开放期验证顺序

1. **先干跑确认（`dryRun: true`）**：保持默认 `dryRun: true` 启动一次，确认程序自动发现全部候选页签、自动定位目标并获取到当轮详情凭据，同时提交与退课调用为 `0`。
2. **核对命中摘要**：检查日志中脱敏输出的课程号、课程名、教师、班号、上课时间与自动绑定的页签类别（若出现 `[多候选暂停]` 或 `[模糊命中暂停]`，先补全 `teacher`/`cls`/`sksj` 等筛选条件）。
3. **开启实跑（`dryRun: false`）**：仅修改一次 `dryRun` 为 `false` 后重新启动，无需再改动页签或模板参数；验证命中即提交、成功后去重及停止时资源清理。
4. **恢复默认或持续监控**：验证完成后恢复 `dryRun: true` 安全默认，或按需保持持续监控直至手动关闭。

---

## 冲突自动退课规则与高风险提示

- **退课不可逆**：默认 `autoDropOnConflict: false`，遇到时间冲突只告警并尝试同一课程的下一唯一顺位候选班。
- 即使手动设为 `true`，也必须**同时满足全部条件**才会执行退选：
  1. 目标课与**全部已选课**的上课时间片及周次（单双周按实际周数奇偶筛选，如 `1-6(双)` 得 `2,4,6`，`2-6(单)` 得 `3,5`）均可完整解析；
  2. 定位到**唯一 1 门**时间重叠的已选课程；
  3. 该唯一冲突课程为可退通识选修课（`kklxdm=10` 且 `rwlx=2`）。
- 存在多门冲突课（含“必修+可退选修”混合冲突或两门及以上可退选修冲突）、含不可退课程、无法定位冲突源或任一课程时间/周次无法完整解析时，**一律只告警不退课**。
- **退后重选未确认保护**：若原课已退但重选目标课遇到满员、再次冲突、接口异常或会话过期，工具**绝不会递归再退其他课，也不会误标为完成**，而是输出「原课已退、目标未确认」告警并暂停该目标等待人工核对（人工核对状态跨规则且跨会话重登严格保留）。

---

## 退出条件与退出码

| 场景 | 行为与退出码 |
|---|---|
| 配置非法（缺 `base`、布尔开关传入非布尔值、旧版单对象混填多个定位字段）或实跑模式（`dryRun: false`）无有效目标 | 启动前直接报错拦截，退出码 `1` |
| 干跑模式（`dryRun: true`）且 `targets` 为空 | 执行 1 次列表连通性自检，释放请求上下文后正常退出（退出码 `0`） |
| 运行中会话失效（`SessionError`） | 先释放失效上下文与处理中锁，保留 `claim` 与 `manualHold` 状态并自动重新打开登录页等待人工登录，重登成功后继续发现与提交；仅在重登失败/超限或独立无重登循环中终止，退出码 `2` |
| 全部目标完成与手动停机 | 保留持续监控，不自动退出，需由用户手动关闭（如 `Ctrl+C`）；已完成课程不再重复处理，「自动发现完成」与「自动提交完成」单次提醒各只发一次，停止时清理在途计时器并幂等释放请求上下文 |

---

## 选课结果

完成提醒也可能表示课程已在课表中。请在教务系统核实实际教学班，详见[结果码说明](使用说明.md#如何理解完成提醒)。

---

## 验证范围

v0.1.1 便携版通过 Windows x64 离线验收，并在 NWU 实测了自动登录。已核对安装包与便携版的登录代码和界面文件一致，本次未重新安装测试。

v0.1.0 安装版和便携版均通过 Windows 11 x64 虚拟机离线验收。便携版另在 NWU 实测了登录、分项发现、教师与时间联合筛选和一次正式选课。该次提交返回成功，网页显示成功，随后两轮查询中未观察到重复提交。

尚未覆盖全部课程类别、其他学校的字段差异、线上自动退课以及安装包升级和卸载。当前不支持父子教学班、权重或志愿选课、强制选教材弹窗、退课短信验证码等特殊流程。

---

## 离线测试与安全边界

```powershell
node lib/self_test.js
```

- 离线测试全部使用虚构数据、假时钟与内存日志，不读取 `config.json` / `state.json` / `templates.json` / `grab.log`，不联网、不启动浏览器。
- `config.json`、`state.json`、`templates.json`、`*.log` 已在 `.gitignore` 忽略，属敏感或运行时文件，请勿外传或提交；发现快照与运行日志均严格脱敏，绝不输出 Cookie、Token 或 `do_jxb_id` 明文。
- 详细配置与故障排查请见 [使用说明.md](使用说明.md)。

## 许可证与免责声明

本项目基于 MIT License。使用本工具可能违反所在学校教务系统使用条款，由此产生的任何后果（包括误选、误退、账号受限等）由使用者自行承担。

# LingoPal — 本地 AI 口语陪练（英语 / 西班牙语）

一个跑在你自己电脑上的小型 Web 应用：在浏览器里和 AI **语音对话**练习英语/西班牙语，
每轮说完后右侧给出 **≤2 条纠错 + 自然重述（recast）+ 少量生词**，AI 在对话中**先示范正确说法、不打断你**。
对话记录与生词本存在本机 SQLite（`data/app.db`），**不保存任何原始音频**。

- 引擎：OpenAI Realtime（GA，WebSocket 服务端中继），默认模型 `gpt-realtime-2.1-mini`
- 输入转写（字幕 + 教练层）：`gpt-transcribe`（$0.0045/分钟，按通话音频时长计）
- 轮末教练层：`gpt-4o-mini`（/v1/responses 结构化 JSON，约 $0.0002/轮）
- 前端：原生 ES Modules + CSS（零构建、零前端依赖），浏览器只连本机 `127.0.0.1:8787`
- API Key 只留在本机后端（`.env`），不会下发到浏览器

> 没有 API Key 也能启动：自动进入 **模拟模式（mock）**，仅文字可用（用来熟悉界面/测试流程，不产生任何费用）。

---

## 1. 快速开始

前置：**Node.js ≥ 24**（使用内置 `node:sqlite` 与 TypeScript 类型擦除；本机实测 v26.15.x 可直接 `node server/index.ts`）。

```powershell
cd D:\_APP\_program-LingoPal
npm install
# 复制 .env.example 为 .env，并填入你的 OPENAI_API_KEY
notepad .env
npm start
# 打开 http://127.0.0.1:8787 （建议 Chrome / Edge 最新版）
```

`.env` 最少只需一行：

```
OPENAI_API_KEY=sk-...
```

其余可选变量见下表（默认值即推荐值）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `OPENAI_API_KEY` | 空 | 留空 → mock 模拟模式 |
| `VOICE_PROVIDER` | `auto` | `auto` / `openai` / `mock`（强制模拟） |
| `REALTIME_MODEL` | `gpt-realtime-2.1-mini` | 或 `gpt-realtime-2.1`（更强，约 3 倍价格） |
| `TRANSCRIBE_MODEL` | `gpt-transcribe` | 输入转写模型；如账号不可用会自动降级（见排错） |
| `TRANSCRIBE_LANGUAGES` | `en,es,zh` | 允许语种提示；设为空则不提示（自动识别） |
| `COACH_MODEL` | `gpt-4o-mini` | 轮末文字教练层 |
| `VOICE` | `marin` | 音色（marin / cedar 质量最佳；另有 alloy ash ballad coral echo sage shimmer verse） |
| `VOICE_SPEED` | `1.0` | 0.25–1.5 |
| `PORT` | `8787` | 只绑定 `127.0.0.1` |
| `OPENAI_REALTIME_URL` | `wss://api.openai.com/v1/realtime` | 走代理/中转时修改 |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | 教练层 `/responses` 用 |

---

## 2. 怎么用

1. **设置页**：目标语言（英语 / 西班牙语）→ 变体（`es-ES` 默认，可切 `es-419` / `es-MX` / `en-US` / `en-GB`）→ 等级（A1–C2）
   → 模式（`immersion` 沉浸 / `scaffold` 带中文提示）→ 场景（自由聊、咖啡点单、问路、购物、旅行、求职面试、看医生、酒店入住、闲聊）
   → 音色 / 语速 / 单次时长（5–30 分钟）/ 每日预算（分钟 + 美元）。
2. 点 **开始对话** → 浏览器请求麦克风权限 → AI 先说一段开场白。
3. 直接说目标语言（英语或西班牙语）；页面显示实时字幕（你的话 + AI 的话）。
4. **打断**：AI 说话时你直接开口，本地检测到人声会立刻发 `interrupt`（取消当前回复 + 截断已说话音）并让你先说。
   也可以点麦克风按钮临时静音；不方便说话时用底部输入框**打字**（AI 会用语音回复你）。
5. **每轮结束**：右侧（手机上在消息流末尾）出现一条反馈卡片：1–2 条纠错（原句 → 修正 + 中文解释 + 类型：语法/用词/语序/读音提示）、整句中文翻译、最多 3 个生词（自动进入生词本）、下一步小提示。
   AI 的口头反馈遵循"自然重述（recast）"：先接话，再顺带示范正确说法，不打断对话节奏。
6. 顶部：**历史**（查看过往会话、导出 JSON、清空记录）、**生词本**、**设置**。
7. 时长到点会自动结束并保存；也可以随时点 **结束**。

> 模拟模式（无 Key）下麦克风不可用，请用输入框打字；教练层会返回占位卡片。

---

## 3. 架构

```
浏览器 (web/)                        本机 Node 服务 (server/, 仅 127.0.0.1:8787)                    OpenAI
┌──────────────────────────┐        ┌───────────────────────────────────────────────┐      ┌────────────────────┐
│ AudioWorklet 采集 24k PCM │  WS    │ hub.ts: 会话状态机 / 草稿(draft)归并 / 成本      │ WSS  │ Realtime API       │
│ 排队播放 24k PCM          │◄──────►│   → adapters/openai.ts (session.update, 事件映射)│◄────►│ gpt-realtime-2.1-… │
│ 原生 ES Modules UI        │ /ws/…  │   → adapters/mock.ts (无 Key 时的文字替身)        │      └────────────────────┘
└──────────────────────────┘        │ coach.ts: /v1/responses (JSON Schema 反馈)       │─────► OpenAI /responses
                                    │ db.ts: node:sqlite (data/app.db)                 │
                                    └───────────────────────────────────────────────┘
```

- **传输**：浏览器 ↔ 本机 = WebSocket（JSON 文本帧，音频是 base64 的 PCM16 24kHz 单声道，20ms 一包）；
  本机 ↔ OpenAI = 服务端 WebSocket（`wss://api.openai.com/v1/realtime?model=…`，`Authorization: Bearer` 头）。
  这样 API Key 不出本机，也不受浏览器 CORS 限制；也可改 `OPENAI_REALTIME_URL` 指向兼容中转。
- **VAD / 轮次**：`session.update` 里 `turn_detection: { type: "semantic_vad", eagerness: "low", create_response: true, interrupt_response: true }`；
  后端收到 `response.done` 且拿到该轮用户转写后，把 `用户` / `助手` 两行写入 SQLite，并异步调用教练层，把反馈作为 `coach` 消息推回。
- **输入转写**：`audio.input.transcription = { model: "gpt-transcribe", languages: [...] }`，用 OpenAI 原生转写事件做用户字幕；
  若该参数被账号/模型拒绝，会**自动降级重试**（先去掉 languages，再关闭转写），不阻塞语音对话。
- **打断/截断**：收到本地或服务器 `speech_started` → 浏览器立刻停播当前回复；若正在播放 AI 音频，
  发送 `{ type:"interrupt", itemId, audioEndMs }` → 后端 `response.cancel` +（有 itemId 时）`conversation.item.truncate`，
  让模型上下文中只保留真正听到的部分。
- **对话语言**：会话开始时通过 `session.update.instructions` 设定目标语言/变体/等级/场景/模式；`immersion` 全目标语（难句放慢+简单重述），`scaffold` 可在卡住时给一词中文提示。
- **不保存原始音频**：音频只在内存中转发；数据库只存文本（会话、轮次、反馈、生词）。
- **费用**：按 OpenAI 官方价目估算 —— Realtime 按 token 用量（`response.done.usage`）
  + `gpt-transcribe` 按用户讲话音频时长（$0.0045/分钟）+ 教练层按文字 token。
  右侧费用、顶部"今日"用量实时更新；超过每日预算会提示（不强制中断，可自行控制）。

### 浏览器 ↔ 本机 WS 协议（`/ws/voice?sessionId=<id>`）

客户端 → 服务端：`start` | `audio {b64}` | `user_text {text}` | `interrupt {itemId?, audioEndMs?}` | `stop` | `ping`

服务端 → 客户端：`ready {mock,model,voice,sessionId,targetLang,variant,level,scenario,mode,sessionLimitSec}` · `notice` · `error` · `speech_started` · `speech_stopped` ·
`user_transcript_delta {itemId,delta}` · `user_transcript {itemId,text}` · `transcript_failed` ·
`response_started {responseId}` · `audio.delta {responseId,itemId,b64}` · `assistant_transcript_delta` · `assistant_transcript_done` ·
`response_done {status}` · `turn_saved {userTurnId,assistantTurnId,userText,assistantText,interrupted}` ·
`coach {turnId,data}` · `coach_error {turnId,message}` · `usage {costUsd,todayMinutes,todayCostUsd,dailyBudgetUsd,dailyMinutes,budgetExceeded}` ·
`time_up` · `upstream_closed {code,reason}` · `pong`

衡量"这一轮"的归并规则在 `server/hub.ts` 的 `Draft` 中：用户轮（语音 item 或打字）与其后的助手回复配成一对；
服务器返回非 `completed`（被打断）时仍保存文本并标注 `interrupted`。

### HTTP API

`GET /api/health` · `GET /api/meta` · `GET|PUT /api/settings` · `POST /api/sessions` · `GET /api/sessions` ·
`GET /api/sessions/:id` · `POST /api/sessions/:id/end` · `GET /api/vocab` · `GET /api/export`（下载 JSON） ·
`POST /api/data/clear {scope:"all"|"sessions"}`

仅接受 `Host` / `Origin` 为 `127.0.0.1` 或 `localhost`；无鉴权（单机本地工具）。

### 数据（`data/app.db`，可用 `LINGOPAL_DB` 指定路径）

`sessions`（含 `cost_usd`、`provider`、`model`、`voice`、`status`）· `turns`（`role`、`text`、`interrupted`、`audio_ms`）·
`coaches`（每条用户轮的反馈 JSON）· `vocab`（生词本，去重）· `settings`（界面设置持久化）。

---

## 4. 费用估算（2026-12 OpenAI 标准价，USD）

| 项目 | 单价 |
|---|---|
| `gpt-realtime-2.1-mini` 音频输入 / 输出 | $10 / $20 每 100 万 token（约 $0.015–0.03/分钟语音） |
| `gpt-realtime-2.1` 音频输入 / 输出 | $32 / $64 每 100 万 token |
| `gpt-transcribe` | $0.0045 / 分钟音频 |
| `gpt-4o-mini` 教练层 | $0.15 / $0.60 每 100 万 token（每轮 ≈ $0.0002） |

大致体感：用 mini 每天说 30 分钟 ≈ **$0.6–1.2**（对话 + 转写 + 教练层）。价格若有调整改 `server/config.ts` 顶部价目表即可。
模拟模式（mock）**零费用**。

---

## 5. 测试

```powershell
npm test
```

共 14 个用例（node:test，无额外依赖）：

- `tests/unit.test.js`：提示词（语言/变体/等级/场景/模式）、价目与成本估算（含 `cached_tokens_details.audio_tokens`）、provider 解析、设置校验（语言切换时变体回退/未知场景拒绝）、教练 JSON 解析（截断到 ≤2 纠错 / ≤3 生词、容错 markdown 围栏）。
- `tests/db.test.js`：设置校验与持久化、会话/轮次/反馈/生词全生命周期、导出、清空（保留生词）。
- `tests/e2e.test.js`：以 mock 引擎真实启动服务（临时端口 + 临时 SQLite），走 HTTP 会话创建 → WS `start` → 开场白 → 打字发一轮 → `turn_saved` + `coach` → `stop` → 复查会话详情与导出。

真实引擎（OpenAI）因消耗额度未纳入自动测试；可用 `VOICE_PROVIDER=openai OPENAI_API_KEY=sk-… npm start` 手工验证，启动后会先输出一条 `notice`/`error` 说明连接状态。

---

## 6. 与最初 `PROPOSAL.md` 的差异（已与使用者确认）

| 项 | 最初提案 | 现在 |
|---|---|---|
| 引擎 | 对比 OpenAI / 豆包 / 通义 后可插拔 | **只用 OpenAI**（用户 2026-12-24 决策；`VoiceAdapter` 接口保留，仍可扩展） |
| 形态 | 桌面端壳 / Electron 候选 | **本机浏览器 Web**（用户决策；零构建原生前端，避免打包链） |
| 实时对话实现 | 尚未定 | **Realtime GA 服务端 WebSocket** + 客户端 AudioWorklet PCM 24k（不用 WebRTC，少一层推流复杂度） |
| 教练层 | 轮末异步文字模型 | 同提案：`gpt-4o-mini`（`/v1/responses` + `json_schema` 严格模式） |
| 反馈展示 | 侧栏 ≤2 条 + 口头 recast | 一致（右侧卡片；移动端折到消息流内） |
| 语料库 / 等级体系 | 用户要求"可后天输入语料库" | 等级 A1–C2 + 10 个场景 + 变体现已内置；**自定义语料库导入**留作后续（`prompt.ts` 结构已支持） |

## 7. 故障排查

- **页面能开但对话连不上 / "上游连接"**：看终端日志；检查 `.env` 的 `OPENAI_API_KEY`（401）与网络；`OPENAI_REALTIME_URL` 默认 `wss://api.openai.com/v1/realtime`。
- **提示"模型不可用"**：你的账号可能没有 `gpt-realtime-2.1-mini` 权限 → 把 `REALTIME_MODEL` 换成 `gpt-realtime-2.1` 或 `gpt-realtime-mini` 重试。
- **没有字幕**：`gpt-transcribe` 不可用时会自动降级（通知栏会说明）；语音对话仍可用。可把 `TRANSCRIBE_MODEL` 换成 `gpt-4o-mini-transcribe` 尝试。
- **麦克风没反应**：必须用 `http://127.0.0.1:8787` 或 `localhost` 打开（不要用局域网 IP），并允许浏览器麦克风权限；耳机可避免回声。
- **AI 自说自话/被打断**：戴耳机或用页面上的静音按钮；本地打断阈值 0.055 RMS 连续 180ms。

## 8. 目录结构

```
D:\_APP\_program-LingoPal
├─ package.json / .env.example / README.md / PROPOSAL.md
├─ server/
│  ├─ index.ts          HTTP 静态服务 + API + WS 升级
│  ├─ hub.ts            会话状态机、Draft 归并、成本、转写与教练触发
│  ├─ config.ts         .env 加载、provider 解析、价目与成本估算
│  ├─ db.ts             node:sqlite：settings/sessions/turns/coaches/vocab
│  ├─ prompt.ts         提示词（变体、等级、场景、模式）、开场指令、教练 Schema
│  ├─ coach.ts          轮末教练层（/v1/responses）
│  └─ adapters/{types,openai,mock}.ts
├─ web/
│  ├─ index.html / styles.css / app.js / pcm-worklet.js
├─ tests/
│  └─ unit.test.js / db.test.js / e2e.test.js
└─ data/app.db          （运行时生成，已 gitignore）
```

## 9. 后续可选

- 自定义语料库/主题导入（粘贴对话示例或场景描述，写入 `scenario` 指令）与自定义等级权重
- 会话小结（每次结束生成一段中文复盘 + 常见错误清单）
- 更细的成本开关（如关闭教练层 / 关闭转写 / 只用文字）
- 多引擎适配（豆包 / 通义 的 realtime 适配器，接口已备好 `VoiceAdapter`）
- 打包为单文件启动器（双击启动并自动打开浏览器）

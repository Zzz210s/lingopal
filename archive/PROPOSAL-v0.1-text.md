# 英/西语 AI 对话练习本地项目 · 方案提案

> 状态：**待审计 v0.1** · 2026-12-24
> 目录：`D:/_APP/_program-LingoPal`（当前为空）
> 已核实环境：Windows、Node v26.15.1、npm 11.21.3、Python 3.13.17、Docker 29.10.2；Node 内置 `node:sqlite` 可用（无需原生编译依赖）。

---

## 1. 目标与边界

**目标**
- 本地运行的**个人**练习工具：打开浏览器就能用。
- 接入任意 **OpenAI 兼容 API**（`base_url` / `api_key` / `model` 可配，不绑定厂商）。
- 核心体验：用目标语言（**英语、西班牙语**）与 AI 对话，每轮给出**少量、可理解、不打断对话**的纠错。
- 数据保存在本地（SQLite），无账号、无云端依赖（除所选的模型 API）。
- 成本可控、延迟可感、可持续改进。

**首版非目标**：多用户/鉴权、云托管、完整 Duolingo 式课程与游戏化、移动端 App、发音音素级打分。

**待确认假设**：你已有或能获得一个 OpenAI 兼容的 API key；主要在 Windows 上用 Chrome/Edge；希望“很快能用 + 之后能加功能”。

---

## 2. 方案空间与调研（2026-12 实测数据）

调研分四类：现成开源语言学习 App、通用聊天前端、极简开源参考、自建。以下星标/日期取自 2026-12-24 的 GitHub API。

### 2.1 现成开源语言学习应用（自部署或下载）

| 项目 | 形态 / 技术栈 | 语言与能力 | 许可 / 热度 | 评价 |
|---|---|---|---|---|
| **Sprigo**（`ozerozdas/sprigo`）/ **Tigolingo**（fork） | Tauri 桌面应用（TS + Rust），本地 SQLite；有 Win/mac/Linux 安装包 | 英/西/法/德/土/匈 A1–C2；AI 课程、故事、角色扮演、实时语音、SRS、支持 OpenAI/Anthropic/Gemini/OpenRouter/任意 OpenAI 兼容/Ollama | MIT；Sprigo ~74★（2026-09 创建，12-23 仍有提交）；Tigolingo 为个人 fork（0★） | **开箱即用最完整**。但定位是课程+游戏化平台（XP/金币/联赛），体量大、项目年轻；要改提示词/纠错交互得改源码，Tauri 构建链偏重 |
| **FreeLingo**（`ArtCC/freelingo`） | Next.js + FastAPI + Docker | A1–C2 课程、Lingu 语音导师、50 个场景角色扮演、SM-2、测评 | **AGPL-3.0**；~391★ | 平台级最全，但自部署组件多、AGPL 对二次分发不友好、体量重 |
| **OpenLingo**（`pretzelai/openlingo`） | Next.js 16 + PostgreSQL + Bun + Vercel AI SDK + R2 | 15+ 语言（含英/西）；AI 导师（工具/记忆/SRS/练习/文章翻译） | MIT；~384★（最后 push 2026-05） | 架构按“托管平台”设计，自建要 Postgres/Docker/Bun；课程生成导向 |
| **poligloti**（`isa-aguilar/poligloti`） | Python 本地优先 + Web 页面 + 可接本地/云模型 | 9 种练法、语音、纯文本数据目录；**仅德/英/法，无西语** | MIT；~2★ | 理念很好（每轮最多 3 条纠错、渐进式 TTS、明文记忆），值得借鉴思路，不直接采用 |
| **Sotto**（`affromero/Sotto`） | Next.js/Docker，Windows 需 WSL2 | CEFR 课程、BYOK、可离线 | **PolyForm Noncommercial**；~49★ | 许可非商业 + Windows 体验绕；不选 |
| **Profe**（`drintoul/language-tutor`） | FastAPI + 原生 JS + SQLite | 西语（拉美）A1–C2、德语、法语；LibreLingo 课程；仅 Ollama | 无 License 文件；~0★；西语 A1–A2 内容 CC BY-SA 4.0 | **架构最接近“轻量本地”的参考**（单进程、SQLite、极简）；无语音、UI 简陋、仅 Ollama |
| **english.now** | Postgres + Expo + TS | 英语课程/对话/发音 | MIT；~14★ | 偏英语、平台级，不选 |

### 2.2 通用自托管聊天前端 + 提示词/预设

- **Open WebUI**（~162k★，Svelte，Docker，自定义许可）：对 Ollama / OpenAI 兼容支持最好，可建模型预设、知识库、语音。
- **LibreChat**（~48k★，MIT，Node/React）：多提供商、预设/Agents、RAG。
- **LobeChat**（~86k★，自定义许可，设计精致）：插件、多模型。

| | 优点 | 缺点 |
|---|---|---|
| 通用聊天前端 | 零开发，5 分钟可用；流式、历史、语音、多模型都现成 | 没有“逐句纠错卡片 / 错误分类统计 / 单词本 SRS / 场景达成度”；纠错只能靠 system prompt，呈现不可控；本质上不是“练习系统” |

**结论**：适合当“今天就练起来”的临时基线或体验对照，不推荐作为最终形态。

### 2.3 方案对比结论

| 维度 | A. 现成学习 App | B. 通用 Chat UI + 提示词 | C. 自建轻量专用应用（推荐） |
|---|---|---|---|
| 上手时间 | 10 分钟 | 5 分钟 | 0.5–1.5 天（构建） |
| 纠错体验 | 中（受其 UI 限制） | 弱（纯文本） | **强（完全可控）** |
| 定制成本 | 高（改大仓库 / 各自技术栈） | 低但能力封顶 | 低（自己的代码） |
| 维护负担 | 跟上游 | 跟上游 | 自维护（代码量小） |
| 许可风险 | AGPL / 自定义 / 非商业 各有限制 | 各有限制 | 无 |
| 语音 | 强（部分现成） | 中 | 首版浏览器语音，后续可升级 |

> **推荐：C（自建轻量本地 Web 应用）**。
> 若想立刻练、同时当对照，可并行下载 Sprigo 的 Windows 安装包（MIT，不改它、不影响本项目）。

---

## 3. 推荐方案详述

### 3.1 一句话

一个只在本机运行的**单人 Web 应用**：浏览器里选语言 / 水平 / 场景 → 与目标语言 AI 对话 → 每轮得到**流式回复 + 最多 N 条纠错卡片** → 会话结束生成复盘并写入本地记忆 → 错词/错题进入 SRS 复习。

### 3.2 技术栈

| 层 | 选型 | 理由 |
|---|---|---|
| 运行时 | **Node 26 + TypeScript（strict）** | 本机已装 v26.15.1；**内置 `node:sqlite` 已实测可用**，零原生编译依赖（Windows 友好）；前后端同一语言 |
| 前端 | **Vite + React + TS + Tailwind CSS** | 轻、热更新快；页面不多，无需元框架 |
| 后端 | **Hono**（`@hono/node-server`），SSE 流式；生产环境同进程托管前端静态文件 | 极轻、API 风格简洁、TS 原生；不需要 Next.js 的 SSR 能力 |
| 数据库 | **SQLite 单文件** `data/app.db`（`node:sqlite`，WAL） | 单机单人足够；易备份/导出；无服务进程 |
| AI 调用 | `openai` npm SDK（`baseURL` 可配）或原生 `fetch` + SSE；Chat Completions 协议 | 兼容 DeepSeek / Qwen / OpenRouter / OpenAI / 本地 Ollama 等所有 OpenAI 兼容端点 |
| 语音（阶段 4） | 浏览器 `SpeechRecognition`（Chrome/Edge）+ `speechSynthesis`；可选服务端 STT/TTS（Whisper / OpenAI 兼容 / 本地 faster-whisper） | 首版零成本、零依赖；后续可插拔升级 |
| 测试 | Vitest；`MOCK_AI=1` 离线模式 | 不花 token 也能跑通全流程 |
| 运行方式 | `npm install` → `npm run dev`（Vite 5173 代理 `/api` → Hono 8787）；或 `npm run build && npm start` → `http://127.0.0.1:8787` | 一条命令起；仅绑定回环地址 |

**备选**：若你更偏好 Python，后端可换 FastAPI + `sqlite3`，前后端契约不变。但我推荐 TypeScript 单语言栈（Node 已就绪、SDK 生态、前后端共享类型）。
**明确不用**：Next.js（用不上的 SSR/路由能力，依赖与构建更重）、Electron/Tauri（Web 应用足够，避免桌面打包链）。

### 3.3 目录结构（建议）

```
.
├─ package.json  tsconfig.json  vite.config.ts  index.html
├─ .env.example              # AI_BASE_URL / AI_API_KEY / AI_MODEL / PORT / MOCK_AI
├─ .gitignore                # .env.local  data/  node_modules  dist
├─ shared/types.ts           # Scenario, Message, Correction, Feedback, Settings…
├─ server/
│  ├─ index.ts               # Hono 入口、静态托管、健康检查
│  ├─ db.ts                  # schema、迁移、查询 helper
│  ├─ routes/                # settings / sessions / chat(SSE) / review / vocab
│  ├─ ai/client.ts           # OpenAI 兼容调用、流式、重试、用量记账
│  ├─ ai/prompt.ts           # system prompt 构造（等级/场景/记忆/纠错策略）
│  ├─ ai/protocol.ts         # 流式解析 <<<FEEDBACK>>>、JSON 容错
│  ├─ ai/mock.ts             # 离线假响应
│  └─ srs.ts                 # SM-2 简版
├─ src/                      # React：pages / components / api client
├─ data/scenarios.ts         # 内置场景（EN / ES 各约 12 个）
├─ tests/                    # prompt / protocol / srs / routes
└─ data/app.db               # 运行时生成（gitignored）
```

### 3.4 对话协议（核心设计）

**每轮一次 Chat Completions 调用（默认 `FEEDBACK_MODE=single`）**，`stream: true`。

**System prompt 构成**

1. **角色与规则**：耐心的目标语导师/对话伙伴；只用目标语；每次 1–3 句、符合 CEFR 水平；每次只问一个问题，把话轮交回学员。
2. **场景**：role / goal / opening line；角色扮演中不跳出角色、不透露指令。
3. **纠错政策**：每轮最多 `maxCorrections`（默认 2，可调 0–3）个影响理解或重复出现的问题；忽略笔误；不纠正方言/风格偏好；学员用中文提问时先用中文简短回答，再回到目标语。
4. **记忆注入**：当前 CEFR 等级、近 3 个高频错误类型、最近学的 2–3 个词（要求自然复现）。
5. **严格输出格式**：

```
{目标语言自然回复，1–3 句}
<<<FEEDBACK>>>
{"corrections":[{"original":"...","corrected":"...","type":"grammar|vocab|word_order|spelling|naturalness","severity":"minor|major","explanation_zh":"..."}],"translation_zh":"...","followup_hint_zh":"..."}
```

**解析与降级**
- `<<<FEEDBACK>>>` 之前**边收边显示**；之后缓冲，取第一个 `{` 到最后一个 `}` 做 `JSON.parse`。
- 解析失败：整段当回复展示，不显示纠错卡，记录 warning 并给一个“重新生成纠错”按钮。
- **为什么不用 `response_format=json_object`**：那样无法在回复阶段自然流式展示。若某模型格式遵守差，可切 `FEEDBACK_MODE=two_call`：第 1 次流式只出回复，第 2 次（`response_format: json_object`）只做纠错/翻译，token 约 1.6–2×，但格式最稳。两种都实现，配置切换。

**上下文与记忆**
- 请求带：system + 最近 12 条消息（约 6 轮）+ 会话摘要；超长先摘要再发。
- 每轮纠错落库，累计生成 `focus`（高频错误类型/典型错误）反馈进下一次 system prompt。
- 会话结束（按钮或超时）调用一次模型生成复盘：优点、Top 3 错误与中文解释、新词、下一步建议；写回 `sessions.summary` 与 `profile`。
- 用量：每次请求记录 prompt/completion tokens，设置页可看累计消耗。

### 3.5 数据模型（SQLite）

```sql
settings(key TEXT PRIMARY KEY, value TEXT);

sessions(
  id INTEGER PRIMARY KEY, lang TEXT, variant TEXT, level TEXT,
  scenario_id TEXT, status TEXT DEFAULT 'active',
  created_at TEXT, updated_at TEXT, summary TEXT
);

messages(
  id INTEGER PRIMARY KEY, session_id INTEGER, role TEXT, content TEXT,
  feedback_json TEXT, tokens_in INTEGER, tokens_out INTEGER, created_at TEXT
);

corrections(
  id INTEGER PRIMARY KEY, session_id INTEGER, message_id INTEGER, lang TEXT,
  original TEXT, corrected TEXT, type TEXT, severity TEXT,
  explanation TEXT, created_at TEXT
);

vocab(
  id INTEGER PRIMARY KEY, lang TEXT, term TEXT, meaning_zh TEXT, example TEXT,
  source TEXT, ease REAL DEFAULT 2.5, interval INTEGER DEFAULT 0,
  reps INTEGER DEFAULT 0, due_at TEXT, created_at TEXT,
  UNIQUE(lang, term)
);

profile(lang TEXT PRIMARY KEY, current_level TEXT, focus_json TEXT, updated_at TEXT);
```

**场景**：MVP 用内置 TS 数据（`{ id, lang, title_zh, role, goal, opening_line, level_min, level_max }`），每个语言约 12 个：咖啡馆/点餐、自我介绍与寒暄、问路/旅行、机场酒店、购物退换、看病买药、电话预约、求职面试、工作会议、租房、和朋友约计划、表达观点/讨论。西语按 `variant`（`es-ES` 西班牙 / `es-419` 拉美，默认后者）调整用词与语法（tú/usted、vosotros/ustedes）。自定义场景放阶段 2（存 DB）。

### 3.6 页面与交互（MVP）

1. **首页 / 开始练习**：语言（EN/ES）、水平（A1–C2 默认 A2，或“让 AI 先测”）、模式（自由对话 / 场景）、场景卡片、最近会话。
2. **对话页**：聊天气泡；AI 回复旁 🔊 朗读；每条学员消息下方可折叠**纠错卡**（~~原文~~ → 修正、类型标签、中文解释）；可选显示中文翻译；输入框 + 发送；`提示` 按钮（中文给一句接话建议，按需调用）；`结束并复盘`。
3. **复盘页**：本次会话总结 + 新词一键加入单词本。
4. **复习页**（阶段 3）：到期单词卡片（认识/模糊/忘记）、按错误类型统计。
5. **设置页**：API 配置（`base_url` / `model` / key 掩码显示）、各语言当前等级、西语变体、纠错强度、是否显示翻译、自动收录词汇开关。

### 3.7 功能范围与里程碑

| 阶段 | 内容 | 预计 |
|---|---|---|
| **M0 脚手架** | 项目初始化、SQLite schema、设置/配置读写、健康检查、`MOCK_AI` | 0.5 天 |
| **M1 核心对话** | prompt 构造、流式 SSE、协议解析、纠错卡 UI、会话持久化、内置场景（EN/ES 各 ~12）、会话列表 | 1–2 天 |
| **M2 复盘与记忆** | 结束复盘、profile/focus、词汇提取与一键入库、用量统计 | 1 天 |
| **M3 复习与进度** | SM-2 单词复习页、错误类型统计/趋势 | 1 天 |
| **M4 语音** | 浏览器 STT/语音输入（按住说话）+ TTS 朗读；可选服务端 Whisper/TTS 适配器 | 1–2 天 |
| **M5 打磨** | 单元/E2E 测试、错误处理、无障碍、文档 | 0.5–1 天 |

> 以上为代理开发估算，**M1 完成即可日常使用**。

### 3.8 验收标准（可测）

1. `npm install && npm run dev` 在 Windows 一条命令起；浏览器打开 `http://localhost:5173`（或生产 `127.0.0.1:8787`）。
2. 英语 A2 自由对话发送 `Yesterday I go to the park with my friends` → 收到目标语言回复 + 纠错卡（指出时态，go→went，中文解释）。
3. 切西班牙语（拉美）发送 `Ayer yo voy al parque` → 纠错卡指出 `voy→fui`；回复符合拉美变体。
4. 回复**流式**出现（首个 token 能在合理延迟内看到）。
5. 刷新/重启后历史会话与纠错完整保留（SQLite 文件）；API key 不出现在前端 bundle、日志、SQLite 明文字段中。
6. 断网/错误 key 时给出可读错误提示 + 重试，不崩溃。
7. `MOCK_AI=1` 下 `npm test` 全部通过（解析器、SM-2、prompt 构造、路由）。
8. 模型返回格式异常时，对话仍可继续（降级为纯回复）。

### 3.9 风险与对策

| 风险 | 对策 |
|---|---|
| 模型不严格遵守输出格式 | 流式解析 + 容错降级；`two_call` 模式；可换模型 |
| 小模型西语纠错质量差 | 推荐使用多语能力强的模型（DeepSeek/Qwen/GPT/Gemini 等，实测后定）；提示词强调“宁缺毋滥”，不确定不纠 |
| 浏览器语音识别（Web Speech）仅 Chrome/Edge，默认走云端识别 | 默认关闭语音输入；页面注明；后续接本地 whisper.cpp / 服务端 STT |
| 上下文过长导致成本上升/质量下降 | 只带最近 6 轮 + 摘要；`max_tokens` 上限；用量统计 |
| 成本不可控 | 单次请求小（system 约 500–800 token + 短历史）；每次对话成本在分/厘级，设置页可见累计 |
| API key 泄露 | `.env.local` / 本机配置文件（gitignored）；后端读取、永不下发前端；仅监听 127.0.0.1 |
| 纠错过密打击信心 | 纠错节流（默认 ≤2 条/轮、“仅 major 优先”可调）；忽略笔误与风格偏好 |
| 许可问题 | 自建代码无第三方许可约束；若借用 LibreLingo 课程内容需署名 CC BY-SA 4.0 |

---

## 4. 需要你审计 / 拍板的问题

1. **技术栈**：是否同意 Node/TS（Vite+React + Hono + `node:sqlite`）？还是你更想用 Python FastAPI？（我推荐 TS）
2. **是否先试玩 Sprigo**（Windows 安装包，MIT）作对照，还是直接开建本项目？
3. **AI 提供商 / 模型**：你现有哪些 OpenAI 兼容 key（DeepSeek / Qwen / OpenRouter / OpenAI / Gemini / 本地 Ollama）？实际用哪个 `base_url` + `model`？西语练习建议选一个多语强模型。
4. **纠错强度默认值**：默认每轮最多 2 条，可调 0–3。是否同意？
5. **是否默认显示中文翻译**？（我建议默认关，点“看翻译”时展开）
6. **西语变体**：默认拉美（`es-419`）还是西班牙（`es-ES`）？还是可切换？
7. **语音**：放 M4 可以吗？浏览器语音（免费、零配置，Chrome/Edge）先够用，还是一开始就要接 Whisper/TTS？
8. **隐私**：是否接受把练习对话发送给云端模型（你自己的 key）？需要同时支持本地 Ollama 开关吗？

---

## 5. 参考链接

- Sprigo: https://github.com/ozerozdas/sprigo （Tigolingo fork: https://github.com/itsmefdil/tigolingo）
- FreeLingo: https://github.com/ArtCC/freelingo
- OpenLingo: https://github.com/pretzelai/openlingo
- poligloti: https://github.com/isa-aguilar/poligloti
- Sotto: https://github.com/affromero/Sotto
- Profe (language-tutor): https://github.com/drintoul/language-tutor
- LibreLingo: https://github.com/LibreLingo/LibreLingo
- Open WebUI: https://github.com/open-webui/open-webui · LibreChat: https://github.com/danny-avila/LibreChat · LobeChat: https://github.com/lobehub/lobe-chat

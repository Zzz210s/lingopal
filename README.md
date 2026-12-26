# LingoPal · 本地 AI 口语陪练（英语 / 西班牙语）

一个**本地运行**的实时语音口语陪练 Web 应用：浏览器开麦 → 你的电脑后端 → AI 实时语音对话。
AI 以你选择的**评价体系与等级**（英语：IELTS / 剑桥；西班牙语：DELE）为准扮演陪练，
**保证对话质量与等级真实匹配**；每轮结束在侧栏给出 ≤2 条纠错 + 1 条口头自然重述（不打断），
对话中若上传了学习文档，AI 会自动覆盖文档内知识点并在结束时给出评估与覆盖度。

> 设计评审文档：`PROPOSAL.md`（v0.2 基础方案）、`PROPOSAL-v0.3.md`（v0.4 评价体系 + 文档巩固方案）、`PROPOSAL-voice.md`（v0.6 本地语音方案）。

> **v0.6 本地语音**：对话内容可由 OpenCode Go 上**任一文字模型**生成（SSE 流式），语音识别用本机 **Qwen3-ASR**，语音合成可选 **Kokoro（本地）/ Edge TTS / XTTS（零样本克隆或语料微调）**——即「Go 套餐任一 AI 输出内容都能直接语音给你」。

---

## 1. 快速开始

**环境要求**：Windows 10/11（或 macOS/Linux）、Node.js ≥ 22.18（本机 v26 验证）、一个现代浏览器（Chrome / Edge / Safari 新版，支持 WebSocket 与 AudioWorklet）。

```powershell
cd D:\_APP\_program-LingoPal
npm install
# 填入 OPENAI_API_KEY 后：
npm start
# 浏览器打开 http://127.0.0.1:8787
```

**启用本地语音（推荐，配合 OpenCode Go 套餐）**：

```powershell
voice\install_voice.cmd     # 一次性：创建 voice\.venv，装 PyTorch CUDA + Qwen3-ASR + Kokoro + Edge TTS，下载模型（约 3–4 GB）
voice\start_voice.cmd       # 每次：启动本地语音服务 http://127.0.0.1:8178（识别 + 合成）
npm start                   # 启动 LingoPal 后端（也可直接双击项目根目录 LingoPal.cmd，一键启动语音 + 后端 + 浏览器）
```

- 本地语音 sidecar 未启动时，后端会自动回退为「文字模式」（浏览器语音识别 + 浏览器朗读），不会报错。
- 语音引擎 / 本地音色 / 对话模型在设置页选择；「音色库」里可上传参考音频做 **XTTS 零样本克隆**，或登记语料目录做 **XTTS 微调训练**（实验性，需 GPU）。

### 环境变量（`.env`，可选）

`npm start` 会自动读取项目根目录的 `.env`；系统环境变量优先于 `.env`。模板见 `.env.example`。

| 变量 | 默认 | 说明 |
|---|---|---|
| `OPENAI_API_KEY` | 无 | **必填**；用于文字层（教练/评估/文档抽取/定级）。留空则自动进入模拟模式（仅文字，无语音/纠错/评估） |
| `REALTIME_API_KEY` | 沿用 `OPENAI_API_KEY` | 仅实时语音使用的 Key；使用 OpenCode Go 等纯文字网关时需单独填写才能启用真实语音 |
| `VOICE_PROVIDER` | `auto` | `auto`：有实时 Key 用 `openai`；只有文字 Key 用 `local`（本地语音：Qwen3-ASR + 本地 TTS，sidecar 未启动时自动回退文字模式）；都没有用 `mock`。可强制 `mock` / `text` / `local` / `openai` |
| `VOICE_SIDECAR_URL` | `http://127.0.0.1:8178` | 本地语音 sidecar 地址（`voice/voice_server.py`） |
| `TTS_ENGINE` | `kokoro` | 默认语音合成引擎：`kokoro`（本地）/ `edge`（在线）/ `xtts`（克隆/训练音色） |
| `TTS_VOICE` | 空（自动） | 默认本地音色（留空按引擎与语言自动选） |
| `REALTIME_MODEL` | `gpt-realtime-2.1-mini` | 实时语音模型；可换 `gpt-realtime-2.1`（更贵、更聪明） |
| `TRANSCRIBE_MODEL` | `gpt-transcribe` | 用户语音转写模型（`gpt-live-transcribe` 更快但无 VAD；`gpt-realtime-whisper` 支持 delay） |
| `TRANSCRIBE_LANGUAGES` | `en,es,zh` | 转写提示语言列表；留空则只用模型自动识别 |
| `COACH_MODEL` | `gpt-4o-mini` | 文字教练模型（纠错 + 重述） |
| `ASSESS_MODEL` | `gpt-5.4-mini` | 水平评估 / 定级模型（评估质量的关键） |
| `EXTRACT_MODEL` | `gpt-5.4-mini` | 文档知识点抽取模型 |
| `VOICE` | `marin` | 音色：`alloy ash ballad coral echo sage shimmer verse marin cedar`（推荐 `marin` / `cedar`） |
| `VOICE_SPEED` | `1.0` | 0.25–1.5 |
| `PORT` | `8787` | 只监听 `127.0.0.1`（或 `::1`），不对外暴露 |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | 兼容代理地址（教练 / 评估 / 抽取走这里） |
| `OPENAI_REALTIME_URL` | `wss://api.openai.com/v1/realtime` | 兼容代理地址（语音走这里） |
| `LINGOPAL_DB` | `<项目>/data/app.db` | SQLite 数据库文件（测试用） |

> **费用提醒**：实时语音按 token 计费（`gpt-realtime-2.1-mini` 约 $0.009/分钟音频往返，`gpt-realtime-2.1` 约 $0.03/分钟），另有转写约 $0.0045/分钟与教练/评估的小额费用。顶栏"今日"实时显示估算花费；在设置页可设**每日时长/预算**，到达后只提醒不强制中断。

### 使用 OpenCode Go（或其它 OpenAI 兼容文字网关）

OpenCode Go 订阅 Key（`oc_sk_...`）只能用于**文字层**（OpenAI 兼容 `/responses` 接口），不能开 OpenAI Realtime 语音。配置如下：

```ini
OPENAI_API_KEY=oc_sk_...
OPENAI_BASE_URL=https://opencode.ai/inference/go/openai/v1
COACH_MODEL=gpt-5.6-luna
ASSESS_MODEL=gpt-5.6-luna
EXTRACT_MODEL=gpt-5.6-luna
# 本地语音（推荐）：运行 voice\start_voice.cmd 即可，无需 REALTIME_API_KEY
# 或者填 OpenAI 官方 Key 使用 Realtime 全双工语音：
# REALTIME_API_KEY=sk-...
```

- Go 网关要求每个请求带 `x-opencode-session` 与自定义 User-Agent，程序检测到 `opencode.ai/inference/go` 会自动附带。
- 模型需选 Go 列表里声明支持 `responses` 的模型（如 `gpt-5.6-luna` / `gpt-6-luna` / `grok-4.7`）；`deepseek-*`、`glm-*` 等仅支持 `chat/completions`，不能用于教练/评估。
- 没有实时语音 Key 时自动进入 **本地语音模式（`local`）**：你的语音由本机 **Qwen3-ASR**（`voice/voice_server.py`）识别，AI 回复由所选 Go 模型（设置页「对话模型」可任选 Go 列表中的模型）流式生成，再经 **Kokoro / Edge TTS / XTTS** 合成 24kHz PCM 回传浏览器播放——任一 Go 模型的输出都能直接语音给你。
- 若 sidecar 未启动（未运行 `voice\start_voice.cmd`），自动回退为 **文字模型语音模式（`text`）**：浏览器 `speechSynthesis` 朗读 + Web Speech API 识别（推荐 Chrome / Edge）。
- 对话、教练纠错、水平评估、定级、文档知识点抽取均为真实模型结果；语音识别/合成语言跟随当前语言变体（如 `es-ES` / `en-US`）。
- 想要全双工实时语音：在 `platform.openai.com` 申请 Key 填入 `REALTIME_API_KEY`（约 $0.009/分钟，最省）；或给 OpenCode Zen 充值余额后用 `gpt-live-1`（约 $0.05/分钟音频输入，需另接 GPT-Live 协议适配器，尚未实现）。

### 本地语音与音色库（v0.6）

- **语音识别**：Qwen3-ASR-0.6B（本机 GPU/CPU，支持 30 种语言，含中/英/西）。
- **语音合成**（设置页「语音合成引擎」切换）：
  - `kokoro`：Kokoro-82M ONNX 本地推理，零费用、低延迟，内置多语言音色（es: `ef_dora` 等 / en: `af_heart` 等）。
  - `edge`：Microsoft Edge 神经网络音色（在线、免费、音质最自然，需联网）。
  - `xtts`：XTTS-v2 零样本克隆（上传 6–15 秒参考音频即可模仿音色）或语料微调（登记 `metadata.csv + wavs/` 目录，在 GPU 上训练专属音色，实验性，见 `voice/train_xtts.py`）。
- **对话模型**：设置页「对话模型」下拉列出 OpenCode Go 全部可用模型（也可填任意 OpenAI 兼容 `/responses` 模型），每轮都走流式生成；`gpt-5.6-luna` 等支持 responses 的模型为默认。
- **朗读按钮**：教练纠错、生词、历史记录、生词本里的任意句子都可点 🔊 用当前引擎朗读。
- **sidecar 接口**（`http://127.0.0.1:8178`，仅本机）：`GET /health`、`GET /voices`、`POST /asr?lang=es`、`POST /tts`、`POST /train`、`GET /train/status`。
- **模型位置**：`voice/models/Qwen3-ASR-0.6B`、`voice/models/kokoro`、`voice/models/xtts_v2`；克隆参考音频保存在 `data/voices/`。
- **本机实测**（RTX 3060 Laptop 6GB）：Qwen3-ASR-0.6B 首句约 7 秒（含预热），之后 2.7 秒西语语音约 0.6 秒识别完成；Kokoro 西语一句约 1–3 秒合成；Edge TTS 约 3 秒。完整链路（识别 → gpt-5.6-luna 回复 → TTS 播放 → 教练 → 评估）已用真实 Go Key 跑通。

---

## 2. 怎么用

1. 点「设置」选择：
   - **学习语言**：英语（English）或西班牙语（Español）
   - **评价体系**：英语 → `IELTS` 或 `Cambridge`；西班牙语 → `DELE`
   - **等级**：如 `IELTS 6.5`、`Cambridge B2`、`DELE A2`（点"定级自测"可让 AI 根据你的口头自我介绍推荐等级）
   - 变体（en-US / en-GB、es-ES / es-419 / es-MX）、场景、模式（沉浸 / 脚手架）、单次时长、每日时长/预算
   - 可选：从「学习文档」下拉选择已就绪的文档作为本次练习的知识点范围
2. 点「开始练习」：允许麦克风后 AI 先开口打招呼，然后自由对话；**直接开口说话**即可，AI 检测到你说话会自动停止并回应。
3. 每轮结束右侧出现「教练反馈」卡片（≤2 条纠错 + 中文翻译 + 新词 + 下一句提示）；口语里 AI 会把你的错误**自然重述**进它的回答，不打断你。
4. 随时可打字：底部输入框输入英文/西班牙语后回车（作为"你的一句话"参与对话）。
5. 点「结束」：显示本次**水平评估**（按所选体系的评分维度 + 是否达到所选等级 + 优势/下一步）与**文档知识点覆盖度**，并写入历史。

### 评价体系与水平契约

| 语言 | 体系 | 级别（共 19 个） | 评分维度（AI 评估依据） |
|---|---|---|---|
| 英语 | IELTS | 4.0 / 4.5 / 5.0 / 5.5 / 6.0 / 6.5 / 7.0 / 7.5 / 8.0 / 8.5 / 9.0 | 流利与连贯、词汇、语法多样与准确、发音（由转写推断，注明局限） |
| 英语 | Cambridge | A2 Key / B1 Preliminary / B2 First / C1 Advanced / C2 Proficiency | 语法与词汇、语篇管理、发音、互动沟通 + 整体表现（0–5，3 分为本级通过） |
| 西班牙语 | DELE | A1 / A2 / B1 / B2 / C1 / C2 | 连贯、流利、准确、范围（各 0–3，2 分为本级达标；整体 40% + 分析 60%） |

**水平质量如何保证（五层）**：

1. **水平契约注入系统提示**：每次会话把所选等级的官方"能做什么/不能做什么"（CEFR + 该体系该级别的任务复杂度、句法、词汇、语速、错误容忍度）写进实时模型指令，并明确"若学习者明显低于该级别，把语言收在本级边界内但保持自然；若高于则跟上其水平"。
2. **轮末自查信号**：文字教练每轮返回 `level_signal`（on / above / below），低于本级时侧栏提示"下一轮可适当降低难度"。
3. **会话结束正式评估**：用 `ASSESS_MODEL` 依据该体系官方评分维度对全部对话打分、给出 `estimated_level` 与是否通过所选等级（写入历史，可对比趋势）。
4. **定级自测**：用目标语言说一段自我介绍，AI 按目标体系推荐等级（需真实 Key）。
5. **质量评测脚本**：`npm run eval-levels` 用同一段考生答案分别按 3 个不同级别（IELTS 5.0/6.5/8.0、Cambridge B1/B2/C1、DELE A2/B2/C1）评估，校验"低水平答案不会在高级别通过、高水平答案不会在低级别被低估"，验证评分区分度（成本几分钱）。

> 模型无法物理约束，以上是工程上能做的"硬约束 + 可审计"闭环：提示契约 → 逐轮信号 → 终局评分 → 定级 → 评测脚本。

### 学习文档巩固

- 支持上传 **`.txt` / `.md` / `.pdf` / `.docx`**（≤10MB，≤30 万字），后端抽取文本并切成片段，用 `EXTRACT_MODEL` 抽取**知识点**（vocabulary / grammar / phrase，含中文释义、例句、笔记；最多 400 条），抽取失败会重试，未配 Key 时文档标记为"抽取失败"并给出原因。
- 会话开始时按优先级（未掌握 → 学习中 → 间隔复习到期）选出最多 8 条知识点（"知识点窗口"）注入实时模型指令；每轮教练返回 `kp_used` 后更新掌握度（**答对 2 次且跨 2 个会话**才算掌握，否则 1–2 天后复习），并自动刷新窗口（文档就绪前开始的会话会自动接入）。
- 会话中侧栏显示文档覆盖度徽标（掌握 / 总数），结束时显示本次评估 + 覆盖度（已巩固 / 学习中 / 未涉及）。

---

## 3. 架构

```
浏览器 (web/)                      本机后端 (server/, Node + TypeScript 直跑)
┌───────────────────────┐        ┌──────────────────────────────────────────────┐
│ index.html / styles.css│        │ index.ts  HTTP API + 静态文件 + WS 升级       │
│ app.js  界面/状态机     │ HTTP   │ db.ts     SQLite（node:sqlite 内置）           │
│ pcm-worklet.js 采 PCM  │──────▶│ hub.ts    每连接会话状态机：草稿/落库/教练/评估  │
│ AudioContext 24k 播放  │  WS    │ adapters/ openai.ts（Realtime）| local.ts（本机语音）| textchat.ts | mock.ts │
└───────────────────────┘        │ coach.ts  文字教练 / 转写文本抽取              │
                                 │ assess.ts 水平评估 / 定级（Responses API）     │
                                 │ docs.ts   文档解析 / 切块 / 知识点抽取          │
                                 │ prompt.ts 语言/体系/级别/场景目录 + 指令构建    │
                                 │ config.ts 配置、价格表、费用估算               │
                                 └───────────────────┬──────────────────────────┘
                                                     │ WSS
                                     OpenAI Realtime API（gpt-realtime-2.1-mini）
                                     OpenAI Responses API（教练 / 评估 / 抽取 / 对话）
                                                     │ HTTP
                                     voice/voice_server.py（本机 127.0.0.1:8178）
                                     Qwen3-ASR 识别 · Kokoro / Edge / XTTS 合成
```

- **音频**：浏览器麦克风采集 24kHz 16-bit PCM 单声道 → base64 通过 WS 发后端 → 后端转发给 Realtime；模型输出 24kHz PCM → 前端用 `AudioBufferSourceNode` 排程无缝播放（客户端收到 `response.output_audio.delta` 即播，`response.output_audio_transcript.delta` 实时显示字幕）。
- **本地打断**：前端按已播放时长估算 `audioEndMs`，检测到用户开口（RMS 阈值）立即停止播放并向 Realtime 发 `response.cancel` + `conversation.item.truncate`（`content_index:0`，`audio_end_ms` 为已播放毫秒数），后端把被打断的轮次标记为 `interrupted`。
- **API Key 只在后端**：浏览器只连本机 WS/HTTP，不接触 Key；静态文件目录已做路径穿越防护；Host/Origin 校验防 DNS 重绑定。
- **轮次落库**：Realtime 不提供历史 → 每轮结束后端用草稿对象组装 `{userText, assistantText}` 写入 SQLite；用户语音转写与 AI 输出转写均来自 Realtime 事件（服务端转写，前端只显示）。

### WebSocket 协议（`/ws/voice?sessionId=<id>`）

**客户端 → 服务端**（JSON）：

| type | 字段 | 说明 |
|---|---|---|
| `start` | — | 开始会话（建立上游、下发 greeting） |
| `audio` | `b64` | 追加用户麦克风 PCM（24kHz 16-bit 单声道 base64） |
| `user_text` | `text` | 文字模式发送用户的一句话 |
| `interrupt` | `itemId`, `audioEndMs` | 打断当前 AI 回复 |
| `stop` | — | 主动结束（触发评估与结算） |
| `ping` | — | 心跳 → `pong` |

**服务端 → 客户端**：

| type | 关键字段 | 说明 |
|---|---|---|
| `notice` | `message` | 提示（如模拟模式说明） |
| `ready` | `mock, model, voice, sessionId, targetLang, variant, level, evalSystem, scenario, mode, sessionLimitSec, docId, focus, docCoverage` | 会话就绪 |
| `response_started` | `responseId` | AI 开始回复 |
| `assistant_transcript_delta` / `assistant_transcript_done` | `text` / `responseId, itemId, text` | AI 字幕增量 / 定稿 |
| `audio_delta` | `b64` | AI 音频（24kHz PCM16 单声道） |
| `user_transcript_delta` / `user_transcript` / `transcript_failed` | `text` / `itemId, text` / `itemId` | 用户语音转写 |
| `user_text_ack` | `text` | 文字消息已收到 |
| `speech_started` / `speech_stopped` | `itemId` | 服务端 VAD 事件 |
| `turn_saved` | `turnId, userTurnId, assistantTurnId, userText, assistantText, interrupted` | 一轮已落库 |
| `coach` / `coach_error` | `turnId, data` / `turnId, message` | 教练反馈（含 `level_signal`, `kp_used`）/ 失败 |
| `focus` | `kps[]` | 知识点窗口刷新 |
| `doc_progress` | `doc` | 文档抽取进度 |
| `usage` | `costUsd, todayMinutes, todayCostUsd, dailyBudgetUsd, dailyMinutes, budgetExceeded` | 用量与预算 |
| `time_up` | — | 到达单次时长（随后自动结束并评估） |
| `assessment` | `data, system, level, doc_coverage` | 水平评估结果 |
| `assessment_skipped` / `assessment_error` | `reason` / `message` | 评估跳过（模拟模式等）/ 失败 |
| `session_ended` | `reason, doc_coverage` | 会话结束（随后服务端关闭连接） |
| `upstream_closed` / `error` | `message` / `message, code` | 上游断开 / 错误 |

### HTTP API（仅 127.0.0.1）

| 方法 & 路径 | 说明 |
|---|---|
| `GET /api/health` | `{ok, version, provider}` |
| `GET /api/meta` | 前端启动数据：版本、引擎、模型、音色、语言/变体、体系与等级（含官方描述与维度）、场景、设置、今日用量、文档列表、已抽取知识点 |
| `GET /api/settings` · `PUT /api/settings` | 读取 / 校验并保存设置（评价体系感知的等级校验与映射） |
| `POST /api/sessions` | 保存设置并创建会话（body: settings 字段 + `voice`；若 `docId` 就绪则绑定）→ `{session, provider, mock}` |
| `GET /api/sessions?limit=` | 历史列表（含轮数、平均分、评估概要） |
| `GET /api/sessions/:id` | 会话详情（扁平 SessionRow + `turns[]`（含 coach）+ `assessment` + `doc_coverage`） |
| `GET /api/docs` | 文档列表（含覆盖度、抽取进度） |
| `POST /api/docs?name=&title=` | 上传原始字节（body 为文件内容，`Content-Type` 任意）→ `{doc, chunk_count}`；文本立即抽取，PDF/DOCX 后台抽取 |
| `GET /api/docs/:id` | 文档详情（含 `coverage`, `chunk_count`, `kps`） |
| `DELETE /api/docs/:id` | 删除文档及其知识点 |
| `POST /api/docs/:id/retry` | 重试抽取 |
| `POST /api/placement` | 定级自测（body: `{targetLang, evalSystem, text}`；需真实 Key）→ `{placement, costUsd}` |
| `GET /api/vocab` | 词汇本 |
| `GET /api/export` | 导出全部数据 JSON（含 `exported_at, settings, sessions, turns, coaches, vocab, docs, kp, assessments, placements`） |
| `POST /api/data/clear` | `{scope:"sessions"}` 清会话与评估（保留词汇/文档）；`{scope:"all"}` 清空全部（含文档与知识点） |
| `GET /ws/voice?sessionId=` | WebSocket 升级（`Sec-WebSocket-Protocol: lingopal` 可选） |

### 数据表（SQLite，`data/app.db`）

- `settings(key, value_json)` · `sessions(id, started_at, ended_at, target_lang, variant, level, eval_system, scenario, mode, voice, model, provider, doc_id, status, cost_usd, duration_ms)` · `turns(id, session_id, idx, role, text, interrupted, audio_ms, created_at)` · `coaches(id, session_id, turn_id, corrections_json, translation_zh, new_vocab_json, next_hint_zh, level_signal, kp_used_json, created_at)` · `vocab(term, lang, meaning_zh, example, first_seen, count)`
- `docs(id, title, kind, filename, char_count, status, error, chunk_count, created_at, extracted_at)` · `doc_chunks(id, doc_id, idx, text)` · `kp(id, doc_id, term, kind, meaning_zh, example, note, created_at)` · `kp_state(kp_id, status, productions, correct, sessions_seen, last_seen, next_review)` · `assessments(id, session_id, system, level_code, payload_json, cost_usd, created_at)` · `placements(id, target_lang, system, transcript, payload_json, cost_usd, created_at)`
- 旧库自动迁移（`ALTER TABLE ... ADD COLUMN`）。

---

## 4. 费用估算（2026 年价格，按分钟/次估算）

| 项目 | 模型 | 单价 | 说明 |
|---|---|---|---|
| 实时语音 | `gpt-realtime-2.1-mini` | 音频输入 $10/1M，输出 $20/1M | 约 $0.009/分钟（输入约 30 tok/s、输出约 25 tok/s 粗估，实际按 token） |
| 实时语音 | `gpt-realtime-2.1` | 音频输入 $32/1M，输出 $64/1M | 约 $0.03/分钟；缓存输入 $0.40/1M |
| 转写 | `gpt-transcribe` | $0.0045/分钟 | 按用户说话时长计 |
| 教练（每轮） | `gpt-4o-mini` | $0.15/$0.60 每 1M | 约 $0.0005/轮 |
| 评估（每次会话结束） | `gpt-5.4-mini` | $0.75/$4.50 每 1M | 约 $0.002–0.005/次 |
| 文档抽取（每份） | `gpt-5.4-mini` | 同上 | 约 $0.005–0.03/份（视字数） |

> 顶栏"今日"按 `usage` 事件累计（Realtime 的 `input_token_details.audio_tokens/cached_tokens_details.audio_tokens/text_tokens` 与 `output_token_details`），**估算值**，最终以 OpenAI 账单为准。15 分钟语音对话 ≈ $0.20（mini 实时 + 转写 + 教练 + 评估）。

---

## 5. 测试

```powershell
npm test               # 23 个用例：单元 + 数据库 + 文档 + 端到端（mock 模式，不花 API 费用，约 5 秒）
npm run eval-levels    # 真实 API 的评估质量自检（需 Key，约几分钱；验证不同级别区分度）
```

- `tests/unit.test.js`（10 个用例）：提示构建（含水平契约、西语变体、脚手架模式）、目录完整性、费用估算（含缓存音频 token）、provider 解析（含 OpenCode Go → 本地语音）、Go 请求头、教练价格、教练报告解析、设置校验等。
- `tests/db.test.js`（5 个用例）：设置校验与跨体系等级映射、文档/知识点/掌握度规则/覆盖度、会话/评估/定级/导出/清空、等级归一化、v0.6 语音设置与音色档案。
- `tests/docs.test.js`（6 个用例）：等级归一化、评价体系元数据（含 IELTS 各级别通过线）、指令含水平契约与知识点、教练载荷与解析、评估解析与模拟评估（三体系）、文档类型识别/docx 解析/切块/知识点抽取解析与合并。
- `tests/e2e.test.js`（1 个用例）：起真实 HTTP 服务（mock 引擎）跑完设置 → 上传文档 → 建会话 → WS 对话（问候、两轮文字对话、教练、ping）→ 结束（评估 + session_ended + 连接关闭）→ 详情/列表/导出 → 定级 400 → 清空。

---

## 6. 与 PROPOSAL 的差异

| 方案 | 实现情况 |
|---|---|
| 实时语音引擎（OpenAI Realtime） | 已实现（`gpt-realtime-2.1-mini`，可切 `gpt-realtime-2.1`）；未实现 Gemini/Qwen/豆包/本地模型（`VoiceAdapter` 接口已预留） |
| 文字教练层（轮末 ≤2 条纠错 + 口头 recast） | 已实现；`level_signal` / `kp_used` 扩展已实现 |
| 评价体系 + 水平契约 + 评估 + 定级 + 评测脚本 | 已实现（IELTS / Cambridge / DELE） |
| 文档上传与知识点巩固 | 已实现（txt/md/pdf/docx，≤10MB；知识点窗口 + 掌握度 + 覆盖度） |
| 前端 | 零构建原生 HTML/CSS/ES Modules（方案曾写 Vite+React，为降低本地运行门槛改为零构建） |
| 多用户 / 登录 / 云同步 | 未实现（本地方案，单用户） |
| 自定义语料库（自由文本粘贴） | 已由文档上传覆盖（纯文本文件即可） |
| SQLite / 导出 JSON / 每日预算 | 已实现（`node:sqlite` 内置，无需原生依赖） |

---

## 7. 故障排查

| 现象 | 处理 |
|---|---|
| 顶部提示"模拟模式" | `.env` 未填 `OPENAI_API_KEY` 或填错；填好后重启服务 |
| 文字语音模式下麦克风按钮灰色 | 浏览器不支持 Web Speech 识别（用 Chrome/Edge）；或未通过 `127.0.0.1` 访问 |
| AI 回复没有朗读 | 先点页面任意位置；确认系统有对应语言语音包（Windows 设置 → 时间和语言 → 语音）；可在对话中直接打字 |
| 麦克风无反应 / 页面提示无法访问麦克风 | 浏览器地址需为 `http://127.0.0.1:8787`（不要用 `file://` 或局域网 IP）；检查 Windows 麦克风权限；用 Chrome/Edge 打开 |
| 页面显示"未收到语音，请检查麦克风" | 检查系统默认输入设备；浏览器控制台是否有 AudioWorklet 报错（需 Chrome 66+） |
| 服务启动报 `EADDRINUSE` | 端口被占用：`netstat -ano | findstr 8787` 找 PID 后 `taskkill /F /PID <pid>`，或改 `.env` 的 `PORT` |
| 对话没声音 | 先点一下页面任意位置（浏览器自动播放策略）；检查输出音量与系统输出设备 |
| 回答太长/不等你说完就抢话 | 已用 `semantic_vad` + `eagerness: low`；可调 `OPENAI_REALTIME_URL` 走其他兼容端点 |
| 文档抽取失败 | 详情里看 `error`（如"未配置 OPENAI_API_KEY"）；修复后点"重试"；PDF 为扫描件无法提取文字 |
| 评估/定级失败 | 看服务器窗口日志与界面提示（如模型无权访问 `ASSESS_MODEL`，可改成 `gpt-4o-mini` 或 `gpt-5.4-mini`） |
| 控制台报 `response_cancel_not_active` 等 | 上游可忽略事件，后端已过滤，不影响使用 |
| 想重置数据 | 删除 `data/app.db`（或设置页"清空会话/全部数据"） |
| 想确认服务在跑 | 浏览器访问 `http://127.0.0.1:8787/api/health` 应返回 `{"ok":true,...}` |
| 本地语音 sidecar 启动报 `WinError 1114` / `c10.dll` / `onnxruntime` 加载失败 | 系统 `msvcp140.dll` 太旧（14.0.x）。`voice/msvcrt/` 已自带新版运行库（`voice_server.py` 启动时自动预加载），确保该目录存在；或安装微软最新 VC++ 2015–2022 运行库 |
| 本地语音识别慢/没反应 | 打开 `voice\start_voice.cmd` 窗口看日志；首次加载 Qwen3-ASR 约需 20–60 秒；`/health` 中 `asr.loaded` 为 true 后再说话 |

---

## 8. 目录结构

```
D:\_APP\_program-LingoPal\
├─ server/
│  ├─ index.ts         HTTP 服务、静态文件、API 路由、WS 升级
│  ├─ hub.ts           单会话状态机（草稿、落库、教练、评估、知识点窗口）
│  ├─ adapters/
│  │  ├─ types.ts      VoiceAdapter / AdapterEvent 类型
│  │  ├─ openai.ts     OpenAI Realtime（WebSocket）适配器
│  │  ├─ local.ts      本地语音适配器（Qwen3-ASR + 本地 TTS + 任意文字模型 SSE）
│  │  ├─ textchat.ts   文字模型 + 浏览器朗读/识别适配器
│  │  └─ mock.ts       离线模拟适配器（无 Key 演示）
│  ├─ prompt.ts        语言/体系/等级/场景目录、指令构建、JSON Schema
│  ├─ coach.ts         文字教练（Responses API，json_schema 输出）与报告解析
│  ├─ assess.ts        水平评估 / 定级（Responses API）
│  ├─ docs.ts          文档解析（txt/md/pdf/docx）、切块、知识点抽取
│  ├─ tts.ts           本地语音 sidecar 客户端（/tts /asr /voices /train）
│  ├─ db.ts            SQLite 封装与迁移（含 voice_profiles）
│  └─ config.ts        .env 读取、配置、价格表、费用估算
├─ web/
│  ├─ index.html       单页结构
│  ├─ styles.css       样式
│  ├─ pcm-worklet.js   麦克风 PCM 采集 AudioWorklet
│  └─ app.js           界面逻辑、WS 协议、播放与打断
├─ voice/              本地语音 sidecar（Python）
│  ├─ msvcrt/          新版 MSVC 运行库（修复旧系统 torch/onnxruntime 加载失败）
│  ├─ voice_server.py  HTTP 服务：/health /voices /asr /tts /train
│  ├─ download_models.py  下载 Qwen3-ASR / Kokoro / XTTS 模型
│  ├─ train_xtts.py    XTTS 语料微调脚本（实验性）
│  ├─ install_voice.cmd / start_voice.cmd / stop_voice.cmd
│  └─ models/          模型文件（已 gitignore）
├─ scripts/
│  └─ eval-levels.mjs  评估质量自检（真实 API）
├─ tests/              unit / db / docs / e2e（node:test）
├─ data/               SQLite 数据库（自动创建，已 gitignore）
├─ .env.example        环境变量模板
├─ PROPOSAL.md         基础方案评审稿（v0.2）
├─ PROPOSAL-v0.3.md    评价体系与文档巩固方案评审稿（v0.4）
├─ PROPOSAL-voice.md   本地语音方案评审稿（v0.6）
├─ LingoPal.cmd        一键启动语音 sidecar + 后端 + 浏览器
└─ README.md
```

---

## 9. 后续可选

- 接入其他实时语音引擎（Gemini Live / Qwen-Omni / 豆包 / 本地 Whisper+LLM）：实现 `VoiceAdapter` 即可。
- 语音：本地更强的 TTS（CosyVoice / Fish Speech）、音素级发音评分、真流式 ASR（边说边识别）、XTTS 微调的稳定性与质量优化。
- 长期学习报告（周/月趋势、知识点复习提醒）、更多评价体系、口音/发音专项评分（需额外 ASR 音素级能力）。
- 导出 Anki 词卡、文档上传后自动生成练习题、多设备同步。

## 10. 健壮性与安全加固（v0.6.1）

经过多轮代码审计并修复，重点改动：

**状态机与并发**
- 所有 `async` 请求带 25–90 秒超时；用户输入/打断可立即取消在途请求与 TTS 队列（`AbortController`）。
- OpenAI Realtime / 文本 / 本地三个适配器统一"未连接即排队、连接后按序发送"；`session.update` 在活跃回复期间自动延迟到 `response.done` 后补发；`response.create` 带 5 秒上限重试，避免卡死。
- 前端会话启动用序号令牌防止"准备中返回设置再开始"造成双连接；`handleServerMessage` 在会话结束后忽略迟到消息；WS 消息按来源校验。
- 结束流程幂等：`stop` → 解析 → 定级/评估（单次调用，失败回退 `coachModel`）→ 推送 → 关闭；中途断开也会在后台落库评估。

**降级链**
- 本地语音 sidecar 未启动/模型缺失 → 自动回退文本模型语音（浏览器识别+朗读）→ 再不行纯打字；界面横幅提示当前实际模式。
- 文档知识点抽取模型 404/400 自动回退到 `COACH_MODEL`；教练/评估/抽取共用同一套回退与错误上报。
- 组件/GPU 不可用时明确报错（如 CPU 上 qwen-asr 缺 vllm 的提示）。

**资源生命周期**
- 前端：`AudioContext`、`MediaStreamTrack`、Worklet 端口、TTS 队列、识别器、计时器、轮询定时器、`endTimer` 全都在切换视图/结束时释放与清理。
- 后端：WS 关闭后不再向已关闭连接发送；定时器全部 `clearTimeout/clearInterval`；下载脚本支持 `.part` 中断重试、校验 Content-Length、`--verify-only`；XTTS 训练结束清理临时数据集并原子替换权重。

**安全**
- 本地 sidecar 绑定 `127.0.0.1`，校验 `Host`/`Origin`、请求体大小（`413`）、`Content-Type`（`415`）、路径参数与模型目录沙箱（禁止路径穿越）、文本长度、训练 epochs 与并发任务。
- 文档上传限制类型与大小；前端所有服务端字符串统一 `esc()` 转义；`.env`、`data/`、`voice/models/`、`voice/.venv/` 均在 `.gitignore`。
- 全部关键路径有 `node --check` + `python -m py_compile` + 23 个自动化测试覆盖。

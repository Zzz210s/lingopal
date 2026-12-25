# 英/西语 AI 实时语音对话本地项目 · 方案提案

> 状态：**待审计 v0.2（实时语音版）** · 2026-12-25
> 目录：`D:/_APP/_program-LingoPal`
> 上一版：v0.1（纯文本对话，2026-12-24）已归档至 `archive/PROPOSAL-v0.1-text.md`。本版按你的新要求（**实时语音、我说它也说话、能听懂中/英/西三语**）重新设计，沿用 v0.1 的场景、SQLite、成本与本地优先原则。
> 本机环境（已核实）：Windows；Node v26.15.1、npm 11.21.3、Python 3.13.17；`node:sqlite` 内置可用；需要 Chrome/Edge（AudioWorklet + WebSocket）。

---

## 0. 新要求 → 验收标准（先把话说清楚）

你这次的关键约束："可以实时对话的，我也说话它也说话，且它能听懂我说的话（可能是中英西三语）"。拆成 4 条可测目标：

| # | 你的要求 | 量化验收 |
|---|---|---|
| R1 | 我说 → 它说，实时 | 我说完到听到它的首个音：**P50 ≤ 1.2s**，最差 ≤ 2s（本机同机测量） |
| R2 | 双向、能打断 | AI 正在说时我开口，**≤ 300ms** 内停播并进入聆听 |
| R3 | 听懂中/英/西（含混说） | 12 句测试集（中/英/西/中英混/中西混/英西混）**≥ 10 句正确响应**，且不把西语误当英语处理 |
| R4 | 帮助练习英语和西班牙语 | 目标语可切换；每轮最多 2 条结构化纠错出现在侧栏（不打断语音）；中文可用于提问与讲解 |

非目标（首版）：多用户/云托管/移动端；音素级发音打分（放 M6）；全离线模式（放 M6）。

---

## 1. 结论先行（推荐方案）

**本地 Web 应用 + 双引擎：**

- **主引擎（语音回路）= 原生语音到语音（Speech-to-Speech / S2S）Realtime API**
  - 浏览器麦克风音频直接送入模型，模型直接输出语音；无中间 ASR/TTS 夹层。
  - **默认适配器：阿里云百炼 `qwen3.8-omni-flash-realtime`**（北京地域，**国内直连**，无需代理）。
  - **备选适配器：** Google `gemini-live-1`（Gemini Live，需代理）、OpenAI `gpt-realtime-2.1-mini` / `gpt-realtime-2.1`（需代理）。
  - 三家走同一个 `RealtimeAdapter` 抽象；**M0 先花半天用同一套测试句实测**，按你的网络与 key 确定默认。
- **辅引擎（纠错/翻译/生词/复盘）= 轮末异步"文字教练层"**
  - 每轮 AI 说完后，异步调用便宜的文字 LLM，对"学习者原句 + AI 回复"产出结构化 JSON（≤2 条纠错 + 中文解释 + 生词 + 翻译）；侧栏显示并入库。
  - 不阻塞语音、不打断流利度；这是 S2S 模型最弱的一环（结构化纠错）的补丁。
- **数据**：本地 SQLite（对话、纠错、生词、设置）；API Key 只存在本机后端 `.env`，不经浏览器。
- **UI**：本地浏览器打开 `http://localhost:xxxx`：大麦克风状态、实时双语字幕、侧栏纠错卡片、会话复盘页。

**明确不选（及原因）**

| 不选 | 原因 |
|---|---|
| 级联流水线 STT→LLM→TTS 作为主链路 | 延迟 1.5–3s、打断/回声/轮次检测全要自研；对"实时对话"体验不如原生 S2S；S2S 听的是原始音频，能保留发音/重音线索。保留为 M6 离线备选 |
| 端到端全本地（Whisper + Ollama + 本地 TTS 或 Qwen-Omni 本地） | 需 GPU、延迟 2–5s、西语/三语质量降级；不符合"实时"核心体验。作为 M6 可选离线兜底 |
| 豆包 Seeduplex 3.0 实时语音作主引擎 | 其端到端实时对话官方文档写明**支持中文和英语**；西语（同传支持，但对话教学未确认）不满足你"练西语"的要求 |
| 现成开源 App（Sprigo / ThirtyTutors / FreeLingo 等） | 可作 30 分钟体验基线；但不能定制三语策略/双引擎纠错，部分许可（AGPL/NC）或技术栈重。见 §2.3 |

---

## 2. 方案空间与对比（数据核实于 2026-12-25）

### 2.1 四种形态对比

| 维度 | A. 原生 S2S + 文字教练（推荐） | B. 级联流式 STT→LLM→TTS | C. 全本地离线 | D. 现成开源 App |
|---|---|---|---|---|
| 首音延迟（典型） | **0.5–1.2s** | 1.5–3s | 2–5s（依赖 GPU） | 视实现 |
| 打断（barge-in） | 协议原生支持（VAD/speech_started/cancel） | 自研 VAD + 播放队列刷新 + 回声 | 自研 | 有 |
| 三语混说理解 | **模型直接听原始音频**，不经 ASR 文字瓶颈 | 取决于 STT 的 code-switch 能力 | Whisper 尚可 | 视实现 |
| 发音/听觉线索 | 听得到重音/错音；但不能给音素分数 | 取决于 STT（多会把错音"猜对"） | 同 B | 无 |
| 纠错可控性 | 中（prompt 自然 recast）+ 教练层 JSON 补齐 | **最高**（提示词与输出完全可控） | 高 | 低（需改源码） |
| 工程复杂度 | 中（1 个 WS + 1 个异步文字调用） | 高（3 段、VAD、回声、调度） | 高（模型部署/显存） | 0（直接用） |
| 费用 | 按 token/分钟（约 ¥0.03/min，见 §8） | 视组件（可更低或更高） | 0 API 费 + 硬件 | 0 |
| 锁定 | 需一家 S2S 供应商 | 低（可换每段） | 无 | 无 |
| 结论 | **✅ 主方案** | 备选（M6 或特殊需求） | 可选兜底（M6） | 体验基线 |

**关键洞察**：对语言学习者，"听辨原始音频"（S2S）比"先转成文字再理解"（级联）更有利——ASR 会把口音/错音静默修正成正确文字，反而掩盖你需要练的部分；而 S2S 直接在各家模型内部处理原始音频。S2S 的短板是"输出结构化纠错不可控"，正好由轮末文字教练层补齐。这就是"双引擎"的由来。

### 2.2 原生 S2S 供应商对比

| | **Qwen3.8-Omni-Flash-Realtime**（默认） | **Gemini Live** | **OpenAI Realtime** | 豆包 Seeduplex 3.0 |
|---|---|---|---|---|
| 接入/地域 | 百炼：华北2（北京）、新加坡；WebSocket / WebRTC / AOQ | 需代理；Live Interactions（WebRTC/WS）与 BidiGenerateContent | 需代理；WebSocket / WebRTC（后端铸 ephemeral key） | 火山引擎直连；WebSocket |
| 模型名 | `qwen3.8-omni-flash-realtime`（默认音色 Tina） | `gemini-live-1`（GA，70+ 语言、2000+ 音色）；`gemini-live-duplex-1`（v1beta 全双工）；`gemini-4-live-translate` 等 | `gpt-realtime-2.1` / `gpt-realtime-2.1-mini`；`gpt-live-1.2`（$0.05/min） | `wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue` |
| 三语 / 混说 | **113 语种 ASR、36 语种 TTS**，含西班牙语（音色如"西班牙大叔"）；支持 `semantic_vad` 过滤附和声/背景音 | 70+ 语言，支持会话中自然切换语言；可用系统指令限制只说某语言 | 多语言 + 提示词控制（需 M0 实测西语/混说） | 文档：「支持中文和英语两大语种」 |
| 特色 | 语音打断、工具调用、远程 MCP、联网搜索、多通道（1/2/4 声道）音频、视频聚合 | 工具调用、Google 搜索、主动音频、音频转录事件 | 工具调用、handoffs、音频转录 | 全双工、声音复刻、唱歌/联网（extension） |
| 价格（每 1M tokens，除非注明） | 音频入 **¥6** / 音频出 **¥12**；文本入 ¥1.5 / 出 ¥4.5；限流 60 RPM、2,000,000 TPM；**100 万 token 免费额度**（北京，开通/发布起 90 天） | Live 1：约 $3/M（≈$0.005/min）入，$12/M（≈$0.018/min）出；Duplex 1：按会话秒计费 ≈$0.09/min（音频通）+ 思考 token；有 Free/Paid 两档 | 2.1-mini：音频入 $10 / 出 $20；2.1：音频入 $32 / 出 $64；GPT-Live 1.2：音频 $0.05/min；转录：gpt-4o-transcribe ≈$0.006/min、gpt-realtime-whisper ≈$0.017/min | ¥80/M tokens（voicedex 展示）；有免费额度 |
| 结论 | **✅ 首选默认：国内直连、有西语、有免费额度、协议友好** | 质量/语言覆盖强，**有稳定代理则强烈建议 M0 一并测试** | 质量强、价高；作第三适配器 | ❌ 西语对话不满足，不选 |

### 2.3 现成开源 App（仅作 30 分钟基线体验）

- **Sprigo**（`ozerozdas/sprigo`，MIT，Tauri 桌面，Win 安装包）：英/西/法/德/土/匈 A1–C2，含实时语音、SRS、角色扮演；支持 Gemini/OpenAI/OpenRouter/Ollama。**建议先装一次体验其语音手感**，但不要作为最终形态（提示词/纠错 UI 不可控）。
- **ThirtyTutors**（`wiss84/thirtytutors`，self-hosted，Gemini Live + 3D avatar）：验证 Gemini Live 语音体验的现成参考。
- **voice-language-coach**（`devmansipandeyy/voice-language-coach`，Deepgram + LLM + Cartesia 级联，英/西/法/德）：级联架构与"轮末反馈报告"的参考。
- **Sama**（`iamzeid/sama`，架构规格）：原生 S2S + 工具调用记账 + FSRS 的设计文档，本方案教练层/复盘页借鉴其思路。
- **Sotto / LangTeacher**：全本地离线参考（faster-whisper + Ollama/llama.cpp + Kokoro TTS），对应 M6。
- FreeLingo（AGPL-3.0）/ OpenLingo（Next+PG+Bun 重平台）不采用、不抄代码。

---

## 3. 推荐架构

```
┌───────────────────────── 浏览器（Chrome/Edge, localhost）─────────────────────────┐
│  React + Vite 单页                                                                  │
│  ├─ 采集：getUserMedia（echoCancellation/noiseSuppression/AGC）→ AudioWorklet      │
│  │        → 16kHz PCM16 分帧（~20–40ms/帧）→ WS 发送                                │
│  ├─ 播放：收到 24kHz(按 provider) PCM16 → 无间隙调度器播放；打断时立即 flush 队列    │
│  ├─ 界面：状态 orb（聆听/思考/说话）、双语字幕、纠错卡片、会话控制/复盘             │
│  └─ 文本输入框：直接作为一轮用户消息送入同一会话                                    │
└───────────────┬───────────────────────────────▲────────────────────────────────────┘
                │ WS /ws/voice（二进制音频帧 + JSON 事件）           │ SSE /api/coach/{turnId}
┌───────────────▼───────────────────────────────┴────────────────────────────────────┐
│ 本机后端（Node 26 + TypeScript；Hono 或原生 http + `ws`）                          │
│  ├─ RealtimeAdapter（接口）                                                        │
│  │     ├─ QwenOmniAdapter    ── wss 百炼北京/新加坡（主）                           │
│  │     ├─ GeminiLiveAdapter  ── Live API WS（可选）                                 │
│  │     └─ OpenAIRealtimeAdapter ── WS（可选）                                       │
│  │   统一事件：audio_delta / transcript{role,text,lang} / speech_started /          │
│  │             speech_stopped / response_done / error / usage                      │
│  ├─ CoachService：轮末异步调用文字 LLM → JSON 纠错 → 推送 SSE + 入库                │
│  ├─ TranscriptService：字幕来源（provider 事件；无则并行本地 faster-whisper）        │
│  ├─ Repo：node:sqlite（sessions / turns / corrections / vocab / settings）          │
│  └─ Config：.env（API Key 仅存后端；前端只拿 /api/health 与模型名）                  │
└────────────────────────────────────────────────────────────────────────────────────┘
```

### 3.1 关键技术决策（审计点）

| 决策 | 理由 |
|---|---|
| 浏览器只连**本机后端** WS，不直连供应商 | ① Key 不暴露给浏览器；② 三家供应商统一协议，前端只认一套事件；③ 本机回环延迟 <1ms；④ 方便加成本统计/降级/重连 |
| 主引擎用**原生 S2S**，不用级联 | 见 §2.1：更低延迟、原生打断、直接听原始音频；短板由教练层补 |
| 音频：上行 16k PCM16；下行按 provider（Qwen/OpenAI/Gemini 常见 24k）由适配器统一重采样 | 省前端适配；采样率以各家文档为准，写进适配器常量 |
| 回声消除：`getUserMedia({echoCancellation:true, noiseSuppression:true, autoGainControl:true})` + **建议戴耳机** | 防 AI 听到自己的声音；耳机场景体验最稳；外放时实测回声门限 |
| 打断：provider 的 VAD/`speech_started` 事件触发 → 前端立即 flush 播放队列；同时向后端发 `cancel`，适配器向供应商发 response.cancel/truncate | 三方协议事件名不同（OpenAI: `input_audio_buffer.speech_started` / `response.cancel`；Qwen: 语义 VAD + 打断；Gemini: 自动 VAD + 打断），由适配器归一化 |
| 轮次检测：优先 provider `semantic_vad`/自动 VAD；无则客户端 Silero VAD | Qwen 的 `semantic_vad` 能过滤附和声与背景音，对语言练习（嗯/对/好）很重要 |
| 字幕：优先 provider 的转写事件；**若某家不提供输入音频转写**，则对同一路 PCM 并行跑本地 `faster-whisper small` 仅做显示与教练层，不参与对话回路 | 保证"它到底听到了什么"可见；教练层必须有学习者原句文本；本地只做小模型、CPU 可承受（可在设置里关） |
| 教练层：**异步、轮末、≤2 条纠错、JSON Schema 校验**；用便宜文字 LLM（如 Qwen-Flash/Plus、Gemini Flash、DeepSeek 等 OpenAI 兼容端点，普通 fetch 即可） | 不阻塞语音；结构化输出可控；文字 LLM 成本几乎可忽略 |
| 存储：`node:sqlite`（Node 26 内置，零原生依赖）；默认**不保存原始音频** | 本地、轻、可导出/清空 |
| 会话上限：单次 10–15 分钟上限 + 日预算估算显示（按 provider 公开单价） | 防成本失控；符合"练习"节奏，而非无穷聊 |
| 技术栈：后端 Node 26 + TS（`ws` + 可选 `hono`）；前端 Vite + React + 原生 AudioWorklet，无重框架 | 环境已核实；依赖少；后续可套 Tauri 成桌面壳 |

### 3.2 数据模型（SQLite）

```sql
sessions(id, target_lang, level, scenario, mode, provider, model, voice,
         started_at, ended_at, cost_est)
turns(id, session_id, idx, role, text, lang, ts, audio_ms)
corrections(id, turn_id, original, corrected, type, explanation_zh)
vocab(id, term, lang, meaning_zh, example, first_seen, due, interval, ease) -- SM-2 可后置
settings(key, value)
```

### 3.3 后端接口（草案）

- `WS /ws/voice?session={id}`：上行二进制 PCM16 帧 + 控制 JSON（`{type:'start'|'stop'|'text'|'interrupt'}`）；下行二进制 PCM + 事件 JSON（`audio_end`、`transcript`、`correction`、`state`、`usage`、`error`）。
- `POST /api/sessions` 新建会话；`GET /api/sessions` / `GET /api/sessions/:id` 复盘。
- `GET /api/sessions/:id/coach`：教练层结果（或走 SSE）。
- `GET /api/health`：key 是否就绪、各 provider 连通性（M0 的探测接口）。
- `GET/PUT /api/settings`：目标语、级别、场景、模式、语音、预算参数。

---

## 4. 三语策略与纠错设计（可直接审的文字）

### 4.1 会话配置

- `target_lang`：`es`（默认变体 `es-419` 拉美）或 `en`
- `explain_lang`：`zh`（中文用于讲解与提问）
- `level`：A1–C2；`scenario`：沿用 v0.1 的 12 个入门场景/语种（点餐、问路、购物、面试、看病、旅行、闲聊……）
- `mode`：
  - **沉浸（默认）**：AI 只说目标语；你问中文时，短答一句中文 + 立刻用目标语重述；你混说时按目标语回应。
  - **双语支架**：允许中文讲解语法/词汇后再回到目标语。
- `voice`：按语言选（如 Qwen 西语音色"西班牙大叔"、英语音色等；Gemini 2000+ 音色）

### 4.2 主引擎 System Instruction 模板（英文写，示例：西语）

```text
You are "Mia", a patient spoken-Spanish tutor for a Chinese learner at CEFR level {level}.
Goal: hold a natural {target_lang} conversation about {scenario}, 1–2 short sentences per turn,
ending with an easy question. Speak at a clear, natural pace.

Language policy:
- Speak {target_lang} by default. Do not switch to English when the target is Spanish unless asked.
- If the learner asks in Chinese, answer briefly in Chinese (one sentence), then restate the
  correct {target_lang} version and continue in {target_lang}.
- If the learner mixes languages, respond to the intended meaning and model the correct
  {target_lang} sentence.
- If the learner's utterance is unintelligible, ask a short clarifying question (e.g. "¿Puedes repetirlo?").

Correction policy (recast, never lecture):
- When the learner makes a grammar/vocabulary error, naturally recast the correct form in your reply
  without saying "you made a mistake" or stopping the conversation.
- Do not point out every mistake; focus on errors that block meaning or are repeated.
- Pronunciation: if an error changes meaning or you clearly hear a mispronounced sound, gently restate the word.
- Never use Chinese in your main reply unless answering a question asked in Chinese.

Do not use tools. Keep each reply under 25 words in {target_lang}.
```

（英语目标语时把 `{target_lang}` 换成 English，并加一句：If the learner speaks Spanish by mistake, respond in English.）

### 4.3 文字教练层（轮末异步）的提示与输出

输入：`level`、`target_lang`、本轮学习者原句 `learner_text`、AI 上句 `assistant_text`、最近 2 轮上下文。
输出 JSON（后端校验；失败重试 1 次，再失败只记不显示）：

```json
{
  "corrections": [
    {"original": "I buy some fruits", "corrected": "I bought some fruit",
     "type": "grammar|vocab|word_order|pronunciation_hint|ok", "explanation_zh": "买水果用过去式 bought；fruit 作总称不可数。"}
  ],
  "translation_zh": "我昨天去了市场，买了一些水果。",
  "new_vocab": [{"term": "mercado", "pos": "n.m.", "meaning_zh": "市场", "example": "Fui al mercado."}],
  "next_hint_zh": "下一轮可以试着用过去时说说你买了什么。"
}
```

规则：纠错 ≤2 条；无错误时 `corrections` 可为空并给一句正向反馈；不重复讲上一轮已纠过的点；`pronunciation_hint` 仅在转写文本能看出明显错音时给，不臆造。

### 4.4 明确"不做"

- 不在语音流中间插播中文语法课（会毁掉"对话感"）；
- 不做音素级发音打分（需要独立评分引擎：Azure Pronunciation Assessment / SpeechSuper / wav2vec2-GOP，放 M6）；
- 不默认保存录音；不做模型不在场的"假实时"。

### 4.5 M0 测试集（12 句，供 spike 实测三家）

| # | 语言 | 句子 | 目的 |
|---|---|---|---|
| 1 | en | "I went to the market yesterday and buy some fruits." | 抓语法错（buy→bought）并 recast |
| 2 | es | "Ayer yo compré una manzana en el mercado." | 正确句正常续聊 |
| 3 | es | "Yo soy muy cansado hoy." | 抓西语错（soy→estoy） |
| 4 | zh | "这个用西班牙语怎么说？" | 中文提问 → 短答+目标语 |
| 5 | mix | "Can you explain what 'la cuenta' means?" | 英+西混说 |
| 6 | mix | "我想练习 pretérito indefinido，你能举个例子吗？" | 中+西混说 |
| 7 | zh | "我这句话对吗：Me gusta mucho viajar." | 判断对错 |
| 8 | en | "How do I say '我吃过了' in Spanish?" | 中→西翻译请求 |
| 9 | en 错音 | "I sank you."（想说 thank） | 看它听到/理解的是哪句；转写是否保留错音 |
| 10 | es | "¿Dónde está el baño?" | 正确句 |
| 11 | mix | "Yesterday hablé con mi amigo sobre el trabajo, and I think I made some grammar mistakes." | 英西大混说 |
| 12 | zh | "你能说慢一点吗？" | 元指令（调节奏） |

**每家记录**：意图理解（对/错）；语言政策遵守（是否乱换语言）；完结→首音延迟（秒）；打断停播延迟（ms）；转写字幕准确度（主观 1–5）；西语音色自然度（1–5）；成本（usage 计）。

---

## 5. 里程碑与工作量（MVP ≈ 4–6 个工作日）

| 阶段 | 内容 | 产出/验收 | 估时 |
|---|---|---|---|
| **M0 Spike** | 后端最小 WS 代理 + 12 句测试集脚本/页面；测 Qwen（+Gemini/OpenAI 若可用） | 选定默认适配器；记录延迟/理解/打断/成本；更新本文档 §2–§3 | 0.5 天（+ 你的 key） |
| **M1 语音回路** | `/ws/voice`、AudioWorklet 采集 16k、播放调度、Qwen 适配器、打断/静音 | 说 → 它答 → 可打断；控制台可跑通 | 1–1.5 天 |
| **M2 实时 UI** | 会话设置（目标语/级别/场景/模式/音色）、状态 orb、双语字幕、文本输入兜底、暂停/结束 | 不打开 devtools 就能完整练一轮 | 1–1.5 天 |
| **M3 双引擎教练层** | 轮末异步教练调用 + JSON 校验 + 侧栏纠错卡片 + 复盘页 + SQLite | 每轮 ≤2 条纠错 ≤2s 出现；历史可查 | 1 天 |
| **M4 稳定与成本** | 重连/错误提示/健康检查/会话时长上限/日预算估算显示/密钥检查 | 断网可恢复；成本可见 | 0.5–1 天 |
| M6 可选（后置） | 发音打分（音素级）、SRS 生词复习、级联/离线兜底、Tauri 桌面壳 | 按需 | — |

依赖你的准备：M0 前需要一个可用 key：**阿里云百炼（北京）API Key**（默认）；如要测 Gemini/OpenAI，另需对应 key 与可用的网络（代理）。无需 Docker、无需数据库服务、无需 GPU（小模型字幕可选、CPU 即可）。

---

## 6. 验收标准（完成即按此逐条测）

1. 连续 10 轮对话不断线；**停止说话→听到首音 P50 ≤ 1.2s**（从音频帧上行到首帧下行的本机时间戳）。
2. 打断：AI 说话中开口，**≤ 300ms** 停播并进入聆听态；打断后模型不再继续上一段。
3. 三语：12 句测试集 **≥ 10 句** 意图理解正确；混说句（#5、#6、#11）不报错、不卡死；西语目标下不无端切英语。
4. 纠错：每轮侧栏 **≤2 条**、含中文解释；UI 出现延迟 ≤2s；语音不中断。
5. 安全：浏览器 Network 中看不到任何供应商 key；key 仅本机后端 `.env`。
6. 稳定性：断网/断连有明确提示并可一键重连；错误不把会话搞崩。
7. 成本：每次会话结束显示预估费用（按公开单价与 usage），与设置的日预算对照提示。
8. 数据：会话/纠错/生词可在本地 SQLite 查看到；一键导出/清空。

---

## 7. 成本估算（粗估，实际以控制台账单为准）

假设：每人每天 30 分钟对话；音频 token 约 25 个/秒（估算假设，Qwen 官方未在公开页给换算率）。

| 方案 | 单价 | 30 分钟/天 粗估 | 30 分钟/天·30 天 | 备注 |
|---|---|---|---|---|
| **Qwen3.8-Omni-Flash-Realtime** | 音频入 ¥6/M、出 ¥12/M | ≈ ¥0.9（按 1500 tok/min × ¥6/M + × ¥12/M ≈ ¥0.027/min） | ≈ ¥27 | 有 100 万免费 token（北京，90 天）；先免费额度体验 |
| Gemini Live 1 | ≈$0.005/min 入 + $0.018/min 出 | ≈ $0.7 | ≈ $21 | 有免费层可选（限额以官方为准） |
| Gemini Live Duplex 1 | ≈$0.09/min + 思考 token | ≈ $2.7 | ≈ $81 | 全双工，不建议默认（贵、并发 1） |
| OpenAI gpt-realtime-2.1-mini | 音频入 $10/M、出 $20/M | ≈ $1–1.5（粗估） | ≈ $30–45 | 需代理 |
| OpenAI gpt-realtime-2.1 | 音频入 $32/M、出 $64/M | ≈ $4–5（粗估） | ≈ $120+ | 质量顶配但贵 |
| OpenAI GPT-Live 1.2 | $0.05/min active audio | ≈ $1.5 | ≈ $45 | 另有 standby $0.02/min |
| 文字教练层（便宜 flash 模型） | ~0.002–0.005 元/轮 | ≈ ¥0.05–0.15 | ≈ ¥2–5 | 可忽略 |

结论：日常 30 分钟/天，**Qwen 约每月 ¥20–30，Gemini 约每月 ¥150**；先用 Qwen 免费额度和 Gemini 免费层跑 M0/M1，确定长期用哪家。

---

## 8. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 国内访问 Gemini/OpenAI 不稳/需代理 | 默认 Qwen 直连；适配器可切换；M0 实测后定默认 |
| Qwen 限流 60 RPM / 2M TPM | 每轮只发 1 次 response.create；不并发多会话；超限退避重试 |
| S2S 听错重口音/噪声 | 前端字幕显示"它听到的"；可重说；必要时启用文本输入兜底；`semantic_vad` 过滤环境声 |
| S2S 不主动纠错/纠错不结构化 | 主 prompt 明确 recast 规则 + 轮末文字教练层兜底（JSON） |
| AI 听到自己的声音（外放回声） | echoCancellation + 推荐耳机 + 打断时 flush；外放场景实测阈值 |
| 模型/音色下线或改名（如旧快照 qwen3-omni-flash-realtime-2025-09-15 公告 2027-03-01 下线） | 模型名、采样率、音色全放配置；钉当前快照并在文档注明 |
| 成本失控 | 会话 10–15 分钟上限 + 日预算提示 + 显示预估费用 |
| 过度依赖单一供应商 | `RealtimeAdapter` 接口隔离；切换只需新增适配器文件 + 配置 |
| 许可/代码来源 | 全部自写；不复制 AGPL（FreeLingo）/非商业（Sotto）项目代码；参考只借思路 |
| Windows 音频/浏览器差异 | 只支持 Chrome/Edge（AudioWorklet）；用默认音频设备；退出前 release mic |

---

## 9. 待你审计/拍板的事项（按影响排序）

1. **默认主引擎与 Key**：默认用 `qwen3.8-omni-flash-realtime`（百炼北京，国内直连）可以吗？你现在有哪些 key（百炼 / Gemini / OpenAI）？我 M0 用你有的来测，按结果定默认。
2. **要不要先花 30 分钟试装 Sprigo（或 ThirtyTutors）体验现成实时语音基线**，再决定自建？（建议：试，但直接开始自建，不等待）
3. **形态**：本机浏览器 Web（推荐，`localhost`）还是先做 Tauri 桌面壳？（建议：先 Web）
4. **纠错节奏**：默认"轮末侧栏 ≤2 条 + 口头自然 recast、不打断"（推荐）？还是需要"严格模式"（当场停下纠正）作为可选开关？
5. **起步级别**：英语 ___、西语 ___（A1–C2）？场景先做哪 3 个？
6. **每天时长与月预算**：例如 30 分钟/天、月 ≤¥50？影响是否用免费层/档位选择。
7. **西语变体**：默认 `es-419`（拉美）还是 `es-ES`（西班牙）？
8. **M6 可选是否要**：离线兜底（需 GPU）、音素级发音打分、SRS 生词复习——先明确首版不做，后续再排。
9. **隐私**：默认不保存原始音频，只存文字与纠错，可以吗？

---

## 10. 信息来源（核实日期 2026-12-25）

- 阿里云百炼《Qwen-Omni 实时模型》：https://help.aliyun.com/zh/model-studio/realtime
- 阿里云百炼《Qwen-Omni-Realtime WebSocket 接入》：https://help.aliyun.com/zh/model-studio/omni-realtime-websocket-access
- 阿里云百炼《Qwen-Omni 模型音色列表与语言范围》：https://help.aliyun.com/zh/model-studio/omni-voice-list
- Qwen3.8-Omni-Flash-Realtime 价格（千问AI平台/百炼文档聚合）：https://platform.qianwenai.com/docs/models/qwen3-8-omni-flash-realtime ；https://www.qianwenai.com/models/qwen3.8-omni-flash-realtime
- Gemini 模型与 Live 模型：https://ai.google.dev/gemini-api/docs/models ；Gemini Live 文档：https://ai.google.dev/gemini-api/docs/live
- Gemini 定价：https://ai.google.dev/gemini-api/docs/pricing
- OpenAI Realtime 指南：https://platform.openai.com/docs/guides/realtime ；定价：https://platform.openai.com/docs/pricing
- 豆包端到端实时语音大模型 API 接入文档（火山引擎）：https://docs.volcengine.com/docs/doubao-voice/end-to-endreal-time-speech-large-model-api-access-document?lang=zh
- 豆包实时语音模型 3.0（Seeduplex）接入必读：https://docs.volcengine.com/docs/zh/doubao-voice/end-to-end-real-time-voice-full-duplex-version.md
- Deepgram Nova-3 多语种 code-switching：https://developers.deepgram.com/docs/multilingual-code-switching
- Soniox 语种识别/code-switching（$0.12/h 实时）：https://soniox.com/speech-to-text/features/language-detection
- 参考项目：Sprigo https://github.com/ozerozdas/sprigo ；ThirtyTutors https://github.com/wiss84/thirtytutors ；voice-language-coach https://github.com/devmansipandeyy/voice-language-coach ；Sama https://github.com/iamzeid/sama ；Sotto https://github.com/affromero/Sotto ；LangTeacher https://github.com/janosdios/langteacher

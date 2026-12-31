# LingoPal · 本地 AI 口语陪练（英语 / 西班牙语，v0.10.2）

一个**本地运行**的实时语音口语陪练 Web 应用：浏览器开麦 → 你的电脑后端 → AI 实时语音对话。
AI 以固定默认的**评价基准与水平**（英语：IELTS 6.0；西班牙语：DELE A2）扮演陪练，
**保证对话质量与水平真实匹配**；每轮结束在侧栏给出 ≤2 条纠错 + 1 条口头自然重述（不打断），
对话中若上传了学习文档（PDF / DOCX / EPUB / PPTX / TXT / MD / SRT / VTT / 音频），AI 会自动覆盖文档内知识点并在结束时给出评估与覆盖度。

> 设计评审文档：`PROPOSAL.md`（v0.2 基础方案）、`PROPOSAL-v0.3.md`（v0.4 评价体系 + 文档巩固方案）、`PROPOSAL-voice.md`（v0.6 本地语音方案）。
> 评价体系中的 TOEFL iBT / SIELE 为模型内部可选基准，与 IELTS / DELE 一样均为**本地模拟评估，非官方成绩**。

> **v0.10.0 重点（超低延迟 D+E：全本机对话 + 按住说话 + 接话词）**：本地语音会话改为 **按住说话（PTT）**：按住麦克风按钮说话、松开立即识别（0 ms 端点等待）；对话由**本机 llama.cpp + Qwen3-4B Instruct 2507（Q4_K_M，Vulkan）**生成（首字 ~50ms，完全离线、零费用，无需 OpenCode Go）；TTS 默认 **Piper**（单句合成 ~0.2s，es_MX-claude-high / en_US-lessac-medium）；松开按钮瞬间播放**缓存接话词**（Piper 预生成的「嗯/Claro/Bueno…」，8 条/语言）；实测 100 次真实对话（真实 ASR + 本地 LLM + Piper，无 mock）：**首声 100/100 ≤ 0.5s**（T1 实测 10ms 以内），实质回答首帧 p50 ≈ 1.14s（p90 1.48s，主要耗时在 Qwen3-ASR ~0.7s）。
> **v0.9.0 重点（配置极简）**：界面只保留**练习语言**（English / Español）与**音色**（TTS 引擎 / 音色 / 音色库）两项配置；移除口音变体、评价体系、我的水平、教学模式、场景、单次时长、语速、对话模型、静音判定、流式模式、自动打断等选项，后端按语言强制默认（英语 → IELTS 6.0 · en-US；西班牙语 → DELE A2 · es-ES；场景自由对话、沉浸模式、单次 15 分钟、每日 30 分钟 / $3 预算）；同时移除法语/日语的界面、TTS 与文档解析支持。

> **v0.8.0 重点（低延迟 A+B）**：回复默认改用快模型 `deepseek-v4.1-flash-fast`（支持 `/responses` 流式，可设置页切换）、端点静音判定 640→**350ms**（可在设置页调 300–640ms）、首句短句约束、**TTS 流式合成边收边播**（sidecar `/tts stream:true` + 子句级首块切分）、WS **二进制音频帧**双向传输、sidecar 启动后台预热 Kokoro/XTTS/ASR、新增「说完了」强制提交按钮与首响延迟胶囊 `⏱ 首响 x.xs`（`timing` 事件含 `asrMs/ttftMs/firstChunkMs/firstAudioMs/totalMs`）。

> **v0.7.0 重点**：每日预算**硬拦截**（HTTP 402 / WS `budget_exceeded`）、文档格式扩展与全局串行抽取队列、本地语音 sidecar 自动拉起与自检、SQLite 版本化迁移（v2 + `kp_embeddings`）、历史搜索分页与备份导入导出、前端 ES Modules 拆分、语义检索知识点（BM25 + 可选 embedding）、结构化日志与优雅退出、Playwright 冒烟测试。

> **v0.6 本地语音**：对话内容可由 OpenCode Go 上**任一文字模型**生成（SSE 流式），语音识别用本机 **Qwen3-ASR**，语音合成可选 **Kokoro（本地）/ Edge TTS / XTTS（零样本克隆或语料微调）**——即「Go 套餐任一 AI 输出内容都能直接语音给你」。

---

## 1. 快速开始

**环境要求**：Windows 10/11（或 macOS/Linux）、Node.js ≥ 24（`package.json` engines；本机 Node 26 直接运行 TypeScript）、一个现代浏览器（Chrome / Edge / Safari 新版，支持 WebSocket 与 AudioWorklet）。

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
voice\start_voice.cmd       # 可选：手动启动本地语音服务 http://127.0.0.1:8178（识别 + 合成；加 --quiet 静默）
npm start                   # 启动 LingoPal 后端（也可直接双击项目根目录 LingoPal.cmd，一键启动语音 + 后端 + 浏览器）
```

- **自动拉起 sidecar**：`VOICE_AUTOSTART` 默认开启（`1`）；当 `VOICE_PROVIDER=local` 且 sidecar `/health` 失败时，后端自动启动 `voice/start_voice.cmd --quiet`（Windows）或 `python3 voice/voice_server.py`，失败后按 30 秒冷却重试最多 3 次；`/api/meta` 每 3 秒自愈式重试。根目录 `LingoPal.cmd`（桌面快捷方式已改为调用它）会先拉起 voice 再拉起后端并等 `/api/health` 就绪后打开浏览器。设 `VOICE_AUTOSTART=0` 可关闭。手动自检：`voice\.venv\Scripts\python.exe voice\selftest_voice.py`，成功输出 `SELFTEST OK`。
- **就绪判定**：`/health` 现在返回 `ready`（Qwen3-ASR 与至少一个 TTS 引擎均已加载）与 `warming`；模型按 Kokoro → Qwen3-ASR → XTTS 顺序在单个后台线程预热（冷启动约 1 分钟），`/voices` 直接读 `voices-v1.0.bin` 不再触发 Kokoro 加载。前端横幅按「启动中 → 预热中 → 就绪」自动流转（每 3 秒轮询，直到 ready 才停止）；会话在后端本地模式下若 sidecar 尚在预热，会等待最多 150 秒后再决定是否回退。
- 本地语音 sidecar 未安装、自动拉起多次失败或预热超时时，后端会自动回退为「文字模式」（浏览器语音识别 + 浏览器朗读），不会报错。
- sidecar 日志写入 `data/logs/voice-YYYY-MM-DD.log`（设 `VOICE_LOG_TO_FILE=0` 关闭），敏感信息自动脱敏。
- 设置页只保留两项配置：**练习语言**（English / Español）与**音色**（单一音色下拉：XTTS 克隆/训练音色 + Piper / Edge / Kokoro 内置音色合并展示，无需手动切换引擎）；「音色库」里可上传参考音频做 **XTTS 零样本克隆**，或展开「高级：语料微调」登记语料目录做 XTTS 微调训练（实验性，需 GPU）。对话模型固定由 `.env` 的 `LLM_MODEL` 或本地 llama.cpp 决定。

### 环境变量（`.env`，可选）

`npm start` 会自动读取项目根目录的 `.env`；系统环境变量优先于 `.env`。模板见 `.env.example`。

| 变量 | 默认 | 说明 |
|---|---|---|
| `OPENAI_API_KEY` | 无 | **必填**；用于文字层（教练/评估/文档抽取/定级）。留空则自动进入模拟模式（仅文字，无语音/纠错/评估） |
| `REALTIME_API_KEY` | 沿用 `OPENAI_API_KEY` | 仅实时语音使用的 Key；使用 OpenCode Go 等纯文字网关时需单独填写才能启用真实语音 |
| `VOICE_PROVIDER` | `auto` | `auto`：有实时 Key 用 `openai`；只有文字 Key 用 `local`（本地语音：Qwen3-ASR + 本地 TTS，sidecar 未启动时自动回退文字模式）；都没有用 `mock`。可强制 `mock` / `text` / `local` / `openai` |
| `VOICE_SIDECAR_URL` | `http://127.0.0.1:8178` | 本地语音 sidecar 地址（`voice/voice_server.py`） |
| `VOICE_AUTOSTART` | `1` | 当 `VOICE_PROVIDER=local` 且 sidecar health 失败时自动拉起本地语音 sidecar（Windows 用 `voice/start_voice.cmd`）；`0` 关闭 |
| `TTS_ENGINE` | `piper` | 默认语音合成引擎：`piper`（本地超快，推荐）/ `kokoro`（本地）/ `edge`（在线）/ `xtts`（克隆/训练音色） |
| `TTS_VOICE` | 空（自动） | 默认本地音色（留空按引擎与语言自动选） |
| `REALTIME_MODEL` | `gpt-realtime-2.1-mini` | 实时语音模型；可换 `gpt-realtime-2.1`（更贵、更聪明） |
| `TRANSCRIBE_MODEL` | `gpt-transcribe` | 用户语音转写模型（`gpt-live-transcribe` 更快但无 VAD；`gpt-realtime-whisper` 支持 delay） |
| `TRANSCRIBE_LANGUAGES` | `en,es,zh` | 转写提示语言列表；留空则只用模型自动识别 |
| `COACH_MODEL` | `gpt-4o-mini` | 文字教练模型（纠错 + 重述） |
| `ASSESS_MODEL` | `gpt-5.4-mini` | 水平评估 / 定级模型（评估质量的关键） |
| `EXTRACT_MODEL` | `gpt-5.4-mini` | 文档/音频知识点抽取模型 |
| `LLM_MODEL` | `deepseek-v4.1-flash-fast` | 云端文字网关对话模型（本地对话模型文件不存在时使用） |
| `LOCAL_LLM_AUTOSTART` | `1` | 检测到本地对话模型文件时自动拉起 llama-server（`voice/llama/llama-server.exe`） |
| `LOCAL_LLM_URL` | `http://127.0.0.1:8081/v1` | 本地 llama.cpp 服务地址 |
| `LOCAL_LLM_MODEL` | `qwen3-local` | 本地模型名称（仅标识） |
| `LOCAL_LLM_EXE` | `voice/llama/llama-server.exe` | llama-server 可执行文件 |
| `LOCAL_LLM_GGUF` | `voice/models/llm/Qwen3-4B-Instruct-2507-Q4_K_M.gguf` | 本地 GGUF 模型 |
| `LOCAL_LLM_CTX` | `4096` | 本地模型上下文长度 |
| `VOICE` | `marin` | 音色：`alloy ash ballad coral echo sage shimmer verse marin cedar`（推荐 `marin` / `cedar`） |
| `VOICE_SPEED` | `1.0` | 0.25–1.5 |
| `PORT` | `8787` | 只监听 `127.0.0.1`（或 `::1`），不对外暴露 |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | 兼容代理地址（教练 / 评估 / 抽取走这里） |
| `OPENAI_REALTIME_URL` | `wss://api.openai.com/v1/realtime` | 兼容代理地址（语音走这里） |
| `LINGOPAL_DB` | `<项目>/data/app.db` | SQLite 数据库文件（测试用） |
| `LOG_LEVEL` | `info` | 日志级别：`debug` / `info` / `warn` / `error`；日志写入 `data/logs/app-YYYY-MM-DD.log` |
| `LINGOPAL_LOG_DIR` | `<项目>/data/logs` | 覆盖日志输出目录（测试用） |
| `EMBED_MODEL` | 空 | 设置后启用知识点 embedding 语义检索（需文字层接口支持 `/embeddings`）；不可用时自动回退 BM25 词法 |

> **费用提醒**：实时语音按 token 计费（`gpt-realtime-2.1-mini` 约 $0.009/分钟音频往返，`gpt-realtime-2.1` 约 $0.03/分钟），另有转写约 $0.0045/分钟与教练/评估的小额费用。顶栏"今日"实时显示估算花费；在设置页可设**每日时长/每日预算（`dailyBudgetUsd`）**。预算为**硬限制**：今日花费达到预算后，`POST /api/sessions` 返回 HTTP 402 `{error, code:"budget_exceeded"}`；进行中的会话会收到 WS `{type:"budget_exceeded", dailyBudgetUsd, todayCostUsd}` 并自动结束（`session_ended`，`reason:"budget"`）；`dailyBudgetUsd<=0` 表示不限。顶栏花费胶囊会变黄提示（`#usagePill.warn`），结束面板也会提示预算原因。

### 使用 OpenCode Go（或其它 OpenAI 兼容文字网关）

OpenCode Go 订阅 Key（`oc_sk_...`）只能用于**文字层**（OpenAI 兼容 `/responses` 接口），不能开 OpenAI Realtime 语音。配置如下：

```ini
OPENAI_API_KEY=oc_sk_...
OPENAI_BASE_URL=https://opencode.ai/inference/go/openai/v1
COACH_MODEL=gpt-5.6-luna
ASSESS_MODEL=gpt-5.6-luna
EXTRACT_MODEL=gpt-5.6-luna
# 本地语音（推荐）：无需 REALTIME_API_KEY；VOICE_AUTOSTART=1（默认）时后端自动拉起 voice\start_voice.cmd，也可手动运行
# 或者填 OpenAI 官方 Key 使用 Realtime 全双工语音：
# REALTIME_API_KEY=sk-...
```

- Go 网关要求每个请求带 `x-opencode-session` 与自定义 User-Agent，程序检测到 `opencode.ai/inference/go` 会自动附带。
- 模型需选 Go 列表里声明支持 `responses` 的模型（如 `gpt-5.6-luna` / `gpt-6-luna` / `grok-4.7`）；`deepseek-v4.1-flash-fast` 实测 `/responses` 可用且为本地语音对话默认模型（最快），但 `glm-*` 等仅支持 `chat/completions`，不能用于教练/评估。
- 没有实时语音 Key 时自动进入 **本地语音模式（`local`）**：你的语音由本机 **Qwen3-ASR**（`voice/voice_server.py`）识别，AI 回复由 Go 网关模型（`.env` 的 `LLM_MODEL`，默认 `deepseek-v4.1-flash-fast`）流式生成，再经 **Kokoro / Edge TTS / XTTS** 合成 24kHz PCM 回传浏览器播放——任一 Go 模型的输出都能直接语音给你。
- 若 sidecar 未启动（且 `VOICE_AUTOSTART=0` 关闭自动拉起或启动失败），自动回退为 **文字模型语音模式（`text`）**：浏览器 `speechSynthesis` 朗读 + Web Speech API 识别（推荐 Chrome / Edge）。
- 对话、教练纠错、水平评估、定级、文档知识点抽取均为真实模型结果；语音识别/合成语言跟随当前语言变体（如 `es-ES` / `en-US`）。
- 想要全双工实时语音：在 `platform.openai.com` 申请 Key 填入 `REALTIME_API_KEY`（约 $0.009/分钟，最省）；或给 OpenCode Zen 充值余额后用 `gpt-live-1`（约 $0.05/分钟音频输入，需另接 GPT-Live 协议适配器，尚未实现）。

### 本地语音与音色库（v0.6 / v0.7）

- **语音识别**：Qwen3-ASR-0.6B（本机 GPU/CPU，支持 30 种语言，含中/英/西/法/日）。
- **语音合成**（设置页「语音合成引擎」切换）：
  - `kokoro`：Kokoro-82M ONNX 本地推理，零费用、低延迟，内置多语言音色（es / en / zh）。
  - `edge`：Microsoft Edge 神经网络音色（在线、免费、音质最自然，需联网；支持 es / en / zh）。
  - `xtts`：XTTS-v2 零样本克隆（上传 6–15 秒参考音频即可模仿音色）或语料微调（登记 `metadata.csv + wavs/` 目录，在 GPU 上训练专属音色，实验性，见 `voice/train_xtts.py`）。
- **对话模型**：local 模式下若 `voice/llama/llama-server.exe` 与 `voice/models/llm/Qwen3-4B-Instruct-2507-Q4_K_M.gguf` 存在，自动启动本地 llama.cpp 并优先使用（首字 ~50ms，指令前缀缓存）；否则用 `.env` 的 `LLM_MODEL` 走 OpenCode Go `/responses` 流式（`gpt-5.*`/`gpt-6.*` 自动带 `reasoning: {effort:"none"}`）。
- **按住说话 + 接话词（v0.10）**：本地模式 `#btnMic` 按住说话（WS `ptt_start` / `ptt_end`），松开立即结束本句话；松开瞬间前端播放预生成接话词（`data/fillers/<lang>/filler_N.wav`，`GET /api/fillers/...`），首声 ≤0.1s；Piper 生成脚本见 `scripts` 说明。
- **朗读按钮**：教练纠错、生词、历史记录、生词本里的任意句子都可点 🔊 用当前引擎朗读。
- **sidecar 接口**（`http://127.0.0.1:8178`，仅本机）：`GET /health`、`GET /voices`、`POST /asr?lang=es`、`POST /asr_file`（任意常见音频格式，≤25MB，自动解码识别）、`POST /tts`、`POST /train`、`GET /train/status`。
- **health 字段**：`ok`、`port`、`pid`、`asr_ready`、`tts_ready`、`models_loaded`，以及 `asr{model,present,loaded,loading,error,device}`、`tts{kokoro,edge,xtts}`；可用的 TTS 引擎与语言列表见 `GET /api/meta` 的 `localVoice.engines` / `localVoice.langs`。
- **自检与日志**：`voice\.venv\Scripts\python.exe voice\selftest_voice.py` 输出 `SELFTEST OK`；sidecar 日志写入 `data/logs/voice-YYYY-MM-DD.log`（`VOICE_LOG_TO_FILE=0` 关闭），敏感信息自动脱敏。
- **自动拉起**：`VOICE_AUTOSTART=1`（默认）时，后端起服务后若 provider=`local` 且 health 失败，会自动启动 sidecar（30 秒冷却、最多重试 3 次）；模型预热约 1 分钟，`/health` 的 `ready` 就绪前前端显示「预热中」并持续轮询，会话请求会等待最多 150 秒；`voice/start_voice.cmd` 支持 `--quiet`。
- **模型位置**：`voice/models/Qwen3-ASR-0.6B`、`voice/models/kokoro`、`voice/models/xtts_v2`；克隆参考音频保存在 `data/voices/`。
- **本机实测**（RTX 3060 Laptop 6GB）：Qwen3-ASR-0.6B 首句约 7 秒（含预热），之后 2.7 秒西语语音约 0.6 秒识别完成；Kokoro 西语一句约 1–3 秒合成；Edge TTS 约 3 秒。完整链路（识别 → gpt-5.6-luna 回复 → TTS 播放 → 教练 → 评估）已用真实 Go Key 跑通。
- **v0.10.0 实测（100 次真实对话，PTT + Qwen3-4B 本地 + Piper + Qwen3-ASR）**：T1 首声（接话词）**100/100 ≤0.5s**（客户端调度 <10ms，浏览器实测 0.1–0.3ms）；实质回复首帧 p50 **1.14s** / p90 1.48s / p99 2.18s，其中 ASR p50 0.70s、LLM 首字 ~40–50ms（前缀缓存命中）、Piper 合成 ~0.2s；浏览器真机（Edge + 假麦克风）3 轮实测 T1 0.1–0.3ms、T2 1.24–1.27s。复现：`node scripts/latency-bench.mjs --base http://127.0.0.1:8787 --trials 100`、`node scripts/ptt-browser-check.mjs --base http://127.0.0.1:8787 --trials 3`。
- **v0.8.0 实测（warm sidecar + deepseek-v4.1-flash-fast）**：WS 文字输入 → 本地语音，第 1 轮 `ttftMs 763 / firstChunkMs 764 / firstAudioMs 1350`，第 2 轮 `704 / 705 / 1272`（首响约 1.3s，较之前 3.5–6.5s 明显缩短）；`/tts stream:true` 首块：Kokoro ~1.4s（整句 4.2s 音频），Furina 克隆 warm 首块 **442ms** / 整句 2.4s，Furina 微调 warm 首块 2.4s / 整句 8.9s。

### 本地对话模型与 Piper 语音（v0.10，方案 D+E）

- **llama.cpp + Qwen3-4B（本地对话，D）**：解压 llama.cpp Vulkan 版到 `voice/llama/`（`llama-server.exe`），把 `Qwen3-4B-Instruct-2507-Q4_K_M.gguf`（2.5GB）放到 `voice/models/llm/`。模型文件存在时后端自动启动并优先使用；不存在则回退 `LLM_MODEL` 云端网关。可选 `LOCAL_LLM_*` 环境变量见上表。
- **Piper（默认 TTS）**：解压 Piper Windows 版到 `voice/piper/`（`piper.exe`），音色 onnx+json 放到 `voice/models/piper/<音色名>/`（`es_MX-claude-high`、`en_US-lessac-medium`、`en_US-ryan-high`）。启动时自动预热，单句合成约 0.2s。
- **接话词**：`data/fillers/<en|es>/filler_0..7.wav` 已随仓库提交；松开按钮瞬间播放，保证首声 <0.1s。
- **按住说话**：会话页麦克风按钮按住说话、松开即答；`#btnDoneUtterance` 在本地 PTT 模式下隐藏。

### 芙宁娜（Furina）预置音色（v0.7.1）

项目已内置《原神》角色芙宁娜（英语配音）的本地音色，用于英语与西班牙语陪练：

- **数据来源**：HuggingFace 数据集 `simon3000/genshin-voice` 的 Furina 英语语音包（1183 条 wav + 转写 json，48kHz）。官方语音仅有中/英/日/韩，**没有官方西语语音包**（粉丝西语配音质量不一且不可再分发），因此西语采用 XTTS-v2 跨语种克隆同一芙宁娜参考音色（`language=es`）。语音数据仅限本机个人使用，请勿再分发；`voice/corpora/`、`voice/models/`、`data/voices/` 均已被 `.gitignore` 排除。
- **预置档案**（已写入 `data/app.db` 并在「音色库」中显示）：
  - `furina-en` 芙宁娜 · 英语（参考克隆）：6 秒参考片段（`data/voices/furina-en.wav`，来自语音 `e01cc5b4ebf91d21.wav`），XTTS 零样本克隆；
  - `furina-es` 芙宁娜 · 西语（微调模型跨语种）：同一参考音频 + 微调后的模型（`data/voices/furina-trained-model/`）以 `language=es` 跨语种合成，长句经 ASR 回识逐字一致；
  - `furina-trained` 芙宁娜 · 英语（语料微调）：用筛选出的 93 条语音（约 9.7 分钟，`voice/corpora/furina-en/wavs/` + `metadata.csv`）对 XTTS GPT 微调 2 epoch（batch 1、梯度累积 8、lr 5e-6），产物在 `data/voices/furina-trained-model/`（`model.pth` 已去除优化器状态，约 2.1GB）。
- **启用方式**：设置 → 语音合成引擎选 `xtts` → 本地音色下拉选「芙宁娜 · …」（`.env` 无需改动）。当前默认配置已设为 `xtts` +「芙宁娜 · 西语（微调模型跨语种）」，可在「设置」或「音色库」对话框中切换/删除。
- **实测**（RTX 3060 Laptop 6GB）：微调模型加载约 15 秒；英文 6.0 秒音频合成约 3.1 秒、西语 6.0 秒音频约 3.1 秒（Qwen3-ASR 首次加载约 5 秒）；生成音频经 Qwen3-ASR 回识：英文与西语句子均逐字还原（微调模型英文 6.0 秒 → `Hello, I am Furina, the star of the stage. How are you today?`；西语 6.0 秒 → `Hola, soy Furina, la estrella del escenario. ¿Cómo estás hoy?`）。训练在 6GB 显存上约 14 分钟（含保存 checkpoint）。
- **复现/重新训练**：
  ```powershell
  # 语料已放在 voice/corpora/furina-en（metadata.csv 为 stem|text），直接启动训练：
  voice\.venv\Scripts\python.exe voice\train_xtts.py --corpus D:\_APP\_program-LingoPal\voice\corpora\furina-en --out D:\_APP\_program-LingoPal\data\voices\furina-trained-model --epochs 2 --batch-size 1 --grad-accum 8
  ```
  也可在「音色库」里登记语料目录后点训练（后端会调用同一个脚本）。训练依赖：`coqui-tts`、`torchaudio`（+cu128）、`torchcodec`、`voice/ffmpeg/bin` 的 FFmpeg 8.1 DLL、`voice/msvcrt` 的 MSVC 14.51 运行库（`voice/native_dlls.py` 在启动时统一预加载）。
- **语料筛选规则**：转写非空、无括号/省略号/歌词符号、5–32 词、3.5–11.5 秒、有效语音占比 >55%、首尾静音 <0.8 秒、字符速率 7–26 字符/秒、RMS>0.02；从 630 条候选里挑最接近 6.5 秒且响度较高的 90 条 + 3 条参考片段。

---

## 2. 怎么用

1. 在首页选择（配置极简，只有两项 + 可选文档）：
   - **练习语言**：English / Español（切换后自动套用固定默认：英语 → IELTS 6.0 · en-US；西班牙语 → DELE A2 · es-ES）
   - **音色**：语音合成引擎（`kokoro` / `edge` / `xtts`）+ 本地音色；「音色库」可克隆/训练音色并试听
   - 可选：从「巩固文档」选择已就绪的文档作为本次练习的知识点范围（或上传新文档）
   - 其余配置（口音变体、评价体系、我的水平、教学模式、场景、单次时长、语速、对话模型、静音判定、流式模式、自动打断）已移除，后端按语言强制默认：场景自由对话、沉浸模式、单次 15 分钟、语速 1.0。
2. 点「开始练习」：允许麦克风后 AI 先开口打招呼，然后自由对话；**直接开口说话**即可，AI 检测到你说话会自动停止并回应。静音按钮会真正切换音轨 `track.enabled`（断麦）。
3. 每轮结束右侧出现「教练反馈」卡片（≤2 条纠错 + 中文翻译 + 新词 + 下一句提示）；口语里 AI 会把你的错误**自然重述**进它的回答，不打断你。
4. 随时可打字：底部输入框输入目标语言或中文/任意文字后回车（作为"你的一句话"参与对话）。
5. 点「结束」（或时长/预算耗尽自动结束）：显示本次**水平评估**（按该语言默认体系/水平的评分维度 + 是否达到 + 优势/下一步）与**文档知识点覆盖度**，并写入历史；预算耗尽结束时面板会提示预算原因。

### 评价体系与水平契约

> v0.9.0 起界面不再选择体系/等级：英语固定 **IELTS 6.0**，西班牙语固定 **DELE A2**，其余约定由后端内部映射；下表为模型内部保留的评价基准目录（共 **5 套体系、29 个级别**），均为本地**模拟评估，非官方成绩**：

| 语言 | 体系 | 级别代码 / 范围 | 评分维度与通过参考 |
|---|---|---|---|
| 英语 | IELTS | `ielts-4.5` ~ `ielts-8.0`（4.5/5.0/5.5/6.0/6.5/7.0/7.5/8.0，共 8 级） | 0–9（0.5 步进），6.5 为教学通过参考；流利与连贯、词汇资源、语法多样性与准确性、发音（由转写推断，注明局限） |
| 英语 | Cambridge | `cambridge-a2` / `b1` / `b2` / `c1` / `c2`（5 级） | 0–5（0.5 步进，3 分为本级通过）：语法与词汇、话语组织、发音、互动交流 |
| 英语 | TOEFL iBT | `toefl-14` / `17` / `20` / `24` / `27`（5 级） | 0–30（1 分步进），20 分为常见目标参考线（示意）；话题展开、表达/流利、语言运用 |
| 西班牙语 | DELE | `dele-a1` ~ `dele-c2`（6 级） | 0–3（0.25 步进，2 分为本级达标；整体 40% + 分析 60%）：连贯、流利、正确性、语言广度 |
| 西班牙语 | SIELE | `siele-a1` ~ `siele-c1`（5 级） | 0–250（1 分步进），125 分仅为教学参考线（官方无及格线）；连贯、流利、正确性、语言广度 |

**水平质量如何保证（六层）**：

1. **水平契约注入系统提示**：每次会话把所选等级的官方"能做什么/不能做什么"（CEFR + 该体系该级别的任务复杂度、句法、词汇、语速、错误容忍度）写进实时模型指令，并明确"若学习者明显低于该级别，把语言收在本级边界内但保持自然；若高于则跟上其水平"。
2. **轮末自查信号**：文字教练每轮返回 `level_signal`（on / above / below），低于本级时侧栏提示"下一轮可适当降低难度"。
3. **会话结束正式评估**：用 `ASSESS_MODEL` 依据该体系官方评分维度对全部对话打分、给出 `estimated_level` 与是否通过所选等级（写入历史，可对比趋势）。
4. **定级自测**：用目标语言说一段自我介绍，AI 按目标体系推荐等级（需真实 Key）。
5. **跨语言 CEFR 映射**：切换学习语言/评价体系时，按 CEFR 等级映射到目标体系最接近的级别（`normalizeLevelCode` / `mapCefrLike`），不信任前端传入的原始等级代码。
6. **质量评测脚本**：`npm run eval-levels` 用同一段考生答案分别按多个级别评估，校验"低水平答案不会在高级别通过、高水平答案不会在低级别被低估"，验证评分区分度（成本几分钱）。当前内置 IELTS / Cambridge / DELE 三套样例，其余体系复用同一评分/解析链路。

> 模型无法物理约束，以上是工程上能做的"硬约束 + 可审计"闭环：提示契约 → 逐轮信号 → 终局评分 → 定级 → 评测脚本。

### 学习文档巩固

- 支持上传 **PDF / DOCX / EPUB / PPTX / TXT / MD / SRT / VTT** 以及音频 **WAV / MP3 / M4A / OGG / FLAC**（单文件 ≤10MB，≤30 万字；音频经 `POST /api/docs` 上传后走本地语音 sidecar `POST /asr_file` 转写，sidecar 自身上限 25MB，需 sidecar 可用）。后端抽取文本并切成片段，用 `EXTRACT_MODEL` 抽取**知识点**（vocab / grammar / phrase，含中文释义、例句、笔记），每份文档最终合并上限 **80 条**；抽取失败会重试，未配 Key 时文档标记为"抽取失败"并给出原因。
- **全局串行抽取队列**：知识点抽取按文档全局排队（并发 = 1），排队中文档状态为 `queued`（界面标签"等待中"）；`GET /api/docs` 返回 `{docs, queue}`，`GET /api/meta` 返回 `docsQueue`。单份文档内部按块并发（2）抽取，但文档之间串行，避免多个大文件同时占用模型配额。
- **知识点窗口与语义检索**：会话开始时由 `rankFocusKps(docId, {limit: 7, recentText})` 混合 **BM25 词法相关性 + 掌握度权重**（未掌握/未接触优先，其次学习中，已掌握降权）选出最多 **7 条**知识点注入实时模型指令，并在连接建立时与每轮 `kp_used` 落库后异步刷新。配置 `EMBED_MODEL` 且文字层 API 支持 `/embeddings` 时叠加 embedding 余弦相似度，结果缓存于 `kp_embeddings`；接口失败自动回退纯词法。每轮教练返回 `kp_used` 后更新掌握度（**答对 2 次且跨 2 个会话**才算掌握，否则 1–2 天后复习），文档就绪前开始的会话会自动接入。
- 会话中侧栏显示文档覆盖度徽标（掌握 / 总数），结束时显示本次评估 + 覆盖度（已巩固 / 学习中 / 未涉及）。

---

## 3. 架构

```
浏览器 (web/)                      本机后端 (server/, Node + TypeScript 直跑)
┌───────────────────────┐        ┌──────────────────────────────────────────────┐
│ index.html / styles.css│        │ index.ts  HTTP API + 静态文件 + WS 升级       │
│ app.js  入口（1 行）    │ HTTP   │ db.ts     SQLite（node:sqlite，schema v2）     │
│ js/*.js ES Modules     │──────▶│ hub.ts    每连接会话状态机：草稿/落库/教练/评估  │
│ pcm-worklet.js 采 PCM  │  WS    │ adapters/ openai.ts | local.ts | textchat.ts | mock.ts │
│ AudioContext 24k 播放  │        │ coach.ts / assess.ts  教练与评估（Responses API）│
└───────────────────────┘        │ docs.ts   文档解析（多格式）/ 队列 / 知识点抽取 │
                                 │ retrieval.ts 知识点 BM25 + 可选 embedding     │
                                 │ prompt.ts 语言/体系/级别目录（en/es）+ 指令构建 │
                                 │ budget.ts / logger.ts 预算硬限制与脱敏日志     │
                                 │ config.ts 配置、价格表、费用估算               │
                                 └───────────────────┬──────────────────────────┘
                                                     │ WSS
                                     OpenAI Realtime API（gpt-realtime-2.1-mini）
                                     OpenAI Responses API（教练 / 评估 / 抽取 / 对话 / embeddings）
                                                     │ HTTP
                                     voice/voice_server.py（本机 127.0.0.1:8178，可自动拉起）
                                     Qwen3-ASR 识别 · Kokoro / Edge / XTTS 合成
```

- **前端模块**：`web/app.js` 只有一行入口 `import "./js/main.js"`；其余拆分到 `web/js/`：`core.js`（状态/API/工具/用量）、`audio.js`（采集/播放/打断）、`tts.js`（朗读/TTS/音色）、`recognition.js`（浏览器识别）、`chat.js`（对话渲染/输入）、`docs.js`（文档/进度）、`history.js`（历史搜索分页 + 备份导入导出）、`session.js`（会话生命周期/结束面板）、`setup.js`（设置/体系/等级）、`main.js`（初始化与事件绑定）。

- **音频**：浏览器麦克风采集 24kHz 16-bit PCM 单声道 → 以**二进制 WS 帧**发送（`ArrayBuffer`）→ 后端转发给 Realtime 或本地适配器；AI 输出 24kHz PCM 同样以二进制帧回传（`response_started` 记 `currentAudioResponseId` 关联），前端用 `AudioBufferSourceNode` 排程无缝播放；字幕通过文本 delta 实时显示。静音功能通过切换 `track.enabled` 真正断麦。
- **本地打断**：前端按已播放时长估算 `audioEndMs`，检测到用户开口（RMS 阈值）立即停止播放并向 Realtime 发 `response.cancel` + `conversation.item.truncate`（`content_index:0`，`audio_end_ms` 为已播放毫秒数），后端把被打断的轮次标记为 `interrupted`。
- **API Key 只在后端**：浏览器只连本机 WS/HTTP，不接触 Key；静态文件目录已做路径穿越防护；Host/Origin 校验防 DNS 重绑定。
- **轮次落库**：Realtime 不提供历史 → 每轮结束后端用草稿对象组装 `{userText, assistantText}` 写入 SQLite；用户语音转写与 AI 输出转写均来自 Realtime 事件（服务端转写，前端只显示）。
- **日志与退出**：`LOG_LEVEL` 控制 `data/logs/app-YYYY-MM-DD.log`；`LINGOPAL_LOG_DIR` 可覆盖目录。SIGINT/SIGTERM 触发异步关闭（等待活跃会话落库与 pending 评估，10 秒保底），`uncaughtException`/`unhandledRejection` 记日志。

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
| `focus` | `kps[], coverage` | 知识点窗口刷新 |
| `doc_progress` | `doc` | 文档抽取进度 |
| `usage` | `costUsd, todayMinutes, todayCostUsd, dailyBudgetUsd, dailyMinutes, budgetExceeded` | 用量与预算 |
| `budget_exceeded` | `dailyBudgetUsd, todayCostUsd` | 今日预算超限：会话自动结束（随后 `session_ended`，`reason:"budget"`） |
| `time_up` | — | 到达单次时长（随后自动结束并评估） |
| `assessment` | `data, system, level, doc_coverage` | 水平评估结果 |
| `assessment_skipped` / `assessment_error` | `reason` / `message` | 评估跳过（模拟模式等）/ 失败 |
| `session_ended` | `reason, doc_coverage` | 会话结束（`reason` 如 `stop` / `budget` / `time_up`；随后服务端关闭连接） |
| `upstream_closed` / `error` | `message` / `message, code` | 上游断开 / 错误 |

### HTTP API（仅 127.0.0.1）

| 方法 & 路径 | 说明 |
|---|---|
| `GET /api/health` | `{ok, version, provider, hasKey}` |
| `GET /api/meta` | 前端启动数据：版本、引擎、模型、音色、语言（仅 en/es，含变体、体系与等级目录供内部/测试使用）、设置、今日用量（含预算是否超限）、文档列表、文档队列 `docsQueue`、本地语音引擎/语言、已抽取知识点 |
| `GET /api/settings` · `PUT /api/settings` | 读取 / 校验并保存设置（仅接受语言、音色与文档；其余隐藏项强制为默认值） |
| `POST /api/sessions` | 保存设置并创建会话（body: settings 字段 + `voice`；若 `docId` 就绪则绑定）→ `{session, provider, mock}`；今日预算已达上限返回 **HTTP 402** `{error, code:"budget_exceeded"}` |
| `POST /api/sessions/:id/end` | 结束指定活跃会话（触发评估落库）→ `{ok:true}` |
| `GET /api/sessions?limit=30&offset=0&q=` | 历史分页/搜索（`limit` 1..200，默认 30；`q` 匹配语言/等级/场景/模型/首句）→ `{sessions, total, limit, offset, hasMore}`；每条含轮数、平均分、评估概要 |
| `GET /api/sessions/:id` | 会话详情（扁平 SessionRow + `turns[]`（含 coach）+ `assessment` + `doc_coverage`） |
| `GET /api/docs` | 文档列表与抽取队列：`{docs, queue}`（`queue: {running, queued}`；排队文档状态 `queued`） |
| `POST /api/docs?name=&title=` | 上传原始字节（body 为文件内容，`Content-Type` 任意；≤10MB、≤30 万字）→ `{doc, chunk_count}`；支持 PDF/DOCX/EPUB/PPTX/TXT/MD/SRT/VTT 与音频 WAV/MP3/M4A/OGG/FLAC（音频经本地 sidecar `POST /asr_file` 转写）；文本立即抽取，其余入全局串行队列（并发 1），排队状态 `queued` |
| `GET /api/docs/:id` | 文档详情（含 `coverage`, `chunk_count`, `kps`） |
| `DELETE /api/docs/:id` | 删除文档及其知识点 |
| `POST /api/docs/:id/retry` | 重试抽取 |
| `POST /api/tts` | 文本转语音（返回 `audio/pcm`，使用当前引擎/音色） |
| `GET /api/voice-profiles` · `POST /api/voice-profiles` · `DELETE /api/voice-profiles/:id` · `POST /api/voice-profiles/:id/train` | XTTS 克隆/训练音色档案管理与训练任务 |
| `GET /api/vocab` | 词汇本 |
| `GET /api/export` | 导出全部数据 JSON（`export_version: 2`、`schema_version: 2`，含 settings、sessions、turns、coaches、vocab、docs、doc_chunks、kp、kp_state、assessments、placements、voice_profiles 等；向量缓存 `kp_embeddings` 不导出） |
| `POST /api/import` | 导入备份（JSON body ≤50MB）：校验后先用 SQLite `VACUUM INTO` 把当前 DB 备份为一致性快照 `data/backups/app-<时间戳>.db`（含 WAL 中刚提交的数据），再在事务中合并导入 → `{ok, imported, backup}`；导入后若 `activeDocId` 指向不存在的文档会清空；有活跃会话/文档任务时 409 |
| `POST /api/data/clear` | `{scope:"sessions"}` 清会话与评估（保留词汇/文档）；`{scope:"all"}` 清空全部（含文档与知识点） |
| `GET /ws/voice?sessionId=` | WebSocket 升级（`Sec-WebSocket-Protocol: lingopal` 可选） |

### 数据表（SQLite，`data/app.db`）

- 版本化迁移：`PRAGMA user_version`，当前 `SCHEMA_VERSION = 2`；旧库（v0/未版本化）自动升级且幂等（v1 建表 + `ALTER TABLE ... ADD COLUMN`；v2 建 `kp_embeddings` 向量缓存）。
- `settings(key, value_json)` · `sessions(id, target_lang, variant, level, scenario, mode, provider, model, voice, speed, started_at, ended_at, cost_usd, status, summary, eval_system, doc_id)` · `turns(id, session_id, idx, role, text, interrupted, audio_ms, ts)` · `coaches(id, session_id, turn_id, original, corrections_json, translation_zh, new_vocab_json, next_hint_zh, created_at)` · `vocab(id, term, lang, pos, meaning_zh, example, first_seen)`
- `docs(id, title, filename, mime, size_bytes, char_count, lang, status, progress_done, progress_total, kp_count, cost_usd, error, created_at, updated_at)` · `doc_chunks(id, doc_id, idx, text, char_count)` · `kp(id, doc_id, seq, kind, term, meaning_zh, example, note, level_hint, source_chunk_idx, source_quote)` · `kp_state(kp_id, doc_id, status, exposures, attempts, productions, last_seen, last_ok, sessions_seen, next_review)` · `kp_embeddings(kp_id, doc_id, model, dim, vec, updated_at)`（embedding 向量缓存）
- `assessments(id, session_id, system, level_code, payload_json, overall_score, estimated_level, created_at)` · `placements(id, session_id, system, estimated_level, recommended_level, payload_json, created_at)` · `voice_profiles(id, name, kind, ref_wav, corpus_dir, model_dir, status, error, created_at, updated_at)`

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
>
> **预算硬限制（v0.7）**：今日估算花费（会话 + 文档抽取）达到 `dailyBudgetUsd` 后，新会话返回 HTTP 402 `budget_exceeded`；进行中会话自动结束；`dailyBudgetUsd<=0` 表示不限。

---

## 5. 测试

```powershell
npm test                  # node:test：单元 + 数据库 + 文档 + 检索 + 评估配置 + 运维/日志 + 恢复 + 端到端（mock 模式，不花 API 费用）
npm run test:browser      # Playwright 冒烟（mock 模式端到端跑通页面；使用 playwright-core + 系统 Edge channel:"msedge"，无需下载浏览器）
npm run eval-levels       # 真实 API 的评估质量自检（需 Key，约几分钱；验证不同级别区分度）
node scripts/latency-bench.mjs --base http://127.0.0.1:8787 --trials 100   # 100 次真实对话延迟验收（真实 ASR+本地LLM+Piper，无 mock；结果写 latency-bench-result.json）
node scripts/ptt-browser-check.mjs --base http://127.0.0.1:8787 --trials 3   # 真实浏览器 PTT + 接话词 + 首帧延迟实测（Edge headless + 假麦克风）
```

- `npm test`（node:test，全部通过）：当前 54 个用例（以实际运行输出为准，后续可能增加），测试文件：
  - `tests/unit.test.js`：提示构建（水平契约、西语/英语变体、脚手架）、目录完整性、费用估算（含缓存音频 token）、provider 解析（含 OpenCode Go → 本地语音）、Go 请求头、教练价格/报告解析、设置校验。
  - `tests/db.test.js`：设置校验与跨体系等级映射、文档/知识点/掌握度规则/覆盖度、会话/评估/定级/导出/清空、SQLite 版本化迁移（user_version=2、旧库幂等升级）、导入导出/回滚、历史分页搜索、`kp_embeddings` 读写、v0.6 语音设置与音色档案。
  - `tests/docs.test.js`：等级归一化、评价体系元数据（含 IELTS 各级别通过线）、指令含水平契约与知识点、教练载荷与解析、评估解析与模拟评估（全体系）、文档类型识别（PDF/DOCX/EPUB/PPTX/TXT/MD/SRT/VTT/音频）、EPUB/PPTX 解析、切块、知识点抽取合并、全局串行抽取队列与 `queued` 状态、音频 `/asr_file` 转写。
  - `tests/retrieval.test.js`：分词（拉丁字母/重音/CJK）、BM25 词法排序 + 掌握度优先 + 去重/限制、未配置 embedding 时的词法回退。
  - `tests/eval.test.js`：语言（仅 en/es）与变体完整性、5 套评价体系目录/量表/级别、`LEVEL_PROFILES` 一致性、`normalizeLevelCode`/`mapCefrLike` 跨语言 CEFR 映射。
  - `tests/ops.test.js`：敏感信息脱敏、日志文件写入/级别过滤/脱敏且不抛错、`loadConfig` 新字段（`logLevel` / `embedModel` / `sidecarAutostart`）。
  - `tests/recovery.test.js`：WAL 下 `backupTo` 生成含刚提交数据的快照；`recoverStaleExtractions` 重跑中断文档并让无分块文档明确失败。
  - `tests/e2e.test.js`：预算判定纯函数、起真实 HTTP 服务（mock 引擎）跑完设置 → 上传文档 → 建会话 → WS 对话（问候、两轮文字对话、教练、ping）→ 结束（评估 + session_ended + 连接关闭）→ 详情/列表/导出 → 定级 400 → 清空；另有每日预算硬限制（402 + `dailyBudgetUsd=0` 不限）端到端用例。
  - `tests/browser.smoke.mjs`（由 `npm run test:browser` 运行）：Playwright（`playwright-core` + 系统 Edge `channel:"msedge"`）在 mock 模式跑通页面端到端。
- 说明：`npm test` 统计以运行输出为准（当前 `tests/` 下 8 个 `*.test.js` 文件共 54 个 `node:test` 用例）；`tests/browser.smoke.mjs` 需系统安装 Edge，无需 `npx playwright install`。

---

## 6. 与 PROPOSAL 的差异

| 方案 | 实现情况 |
|---|---|
| 实时语音引擎（OpenAI Realtime） | 已实现（`gpt-realtime-2.1-mini`，可切 `gpt-realtime-2.1`）；未实现 Gemini/Qwen/豆包/本地模型（`VoiceAdapter` 接口已预留） |
| 文字教练层（轮末 ≤2 条纠错 + 口头 recast） | 已实现；`level_signal` / `kp_used` 扩展已实现 |
| 评价体系 + 水平契约 + 评估 + 定级 + 评测脚本 | 已实现 5 套体系（IELTS / Cambridge / TOEFL iBT / DELE / SIELE）、29 个级别；跨语言 CEFR 映射；v0.9.0 起界面仅保留 en/es 与默认体系（IELTS 6.0 / DELE A2） |
| 文档上传与知识点巩固 | 已实现（PDF/DOCX/EPUB/PPTX/TXT/MD/SRT/VTT/音频，≤10MB，全局串行抽取队列，最终最多 80 知识点；知识点窗口 + BM25/可选 embedding 检索 + 掌握度 + 覆盖度） |
| 前端 | 零构建原生 HTML/CSS/ES Modules，`web/app.js` 单行入口 + `web/js/*` 10 个模块（方案曾写 Vite+React，为降低本地运行门槛改为零构建） |
| 多用户 / 登录 / 云同步 | 未实现（本地方案，单用户） |
| 自定义语料库（自由文本粘贴） | 已由文档上传覆盖（纯文本文件即可） |
| SQLite / 导出 JSON / 每日预算 | 已实现（`node:sqlite` 内置 + 版本化迁移 v2；导出/备份导入；每日预算硬限制 402 / WS `budget_exceeded`） |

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
| 文档抽取失败 | 详情里看 `error`（如"未配置 OPENAI_API_KEY"、音频未启动 sidecar）；修复后点"重试"；扫描版 PDF 无法提取文字；多个文档会全局串行排队（状态 `queued`/界面"等待中"） |
| 评估/定级失败 | 看服务器窗口日志与界面提示（如模型无权访问 `ASSESS_MODEL`，可改成 `gpt-4o-mini` 或 `gpt-5.4-mini`） |
| 控制台报 `response_cancel_not_active` 等 | 上游可忽略事件，后端已过滤，不影响使用 |
| 想重置数据 | 删除 `data/app.db`（或设置页"清空会话/全部数据"）；导入前的自动备份在 `data/backups/app-*.db` |
| 想确认服务在跑 | 浏览器访问 `http://127.0.0.1:8787/api/health` 应返回 `{"ok":true,...}` |
| 本地语音 sidecar 启动报 `WinError 1114` / `c10.dll` / `onnxruntime` 加载失败 | 系统 `msvcp140.dll` 太旧（14.0.x）。`voice/msvcrt/` 已自带新版运行库（`voice_server.py` 启动时自动预加载），确保该目录存在；或安装微软最新 VC++ 2015–2022 运行库 |
| 本地语音识别慢/没反应 | 看 `data/logs/voice-YYYY-MM-DD.log`（或 `voice\start_voice.cmd` 窗口）；首次加载 Qwen3-ASR 约需 20–60 秒；`/health` 中 `asr_ready` 为 true 后再说话 |
| 创建会话提示预算已用完（HTTP 402 `budget_exceeded`） | 今日估算花费已达到 `dailyBudgetUsd`；在设置页提高预算或设为 `<=0` 不限，或次日再试 |
| 对话被自动结束并提示预算 | 进行中会话收到 `budget_exceeded` 后自动结束（`session_ended`，`reason:"budget"`）；结束面板与顶栏 `#usagePill.warn` 会提示 |
| 找不到日志 / 需要排查错误 | 主服务：`data/logs/app-YYYY-MM-DD.log`（`LOG_LEVEL` 调为 `debug`；`LINGOPAL_LOG_DIR` 可改目录）；sidecar：`data/logs/voice-YYYY-MM-DD.log` |
| 本地语音 sidecar 未自动拉起 / 自检失败 | 确认 `VOICE_AUTOSTART` 未设为 `0`、provider 为 `local`；手动运行 `voice\.venv\Scripts\python.exe voice\selftest_voice.py` 应输出 `SELFTEST OK`；手动启动可用 `voice\start_voice.cmd --quiet` |
| 导入备份失败（409 / 400 / 500） | 409：有进行中会话或文档抽取任务，结束后再导入；400：备份 JSON 无效；500：当前 DB 自动备份失败（已取消导入，不丢数据） |

---

## 8. 目录结构

```
D:\_APP\_program-LingoPal\
├─ server/
│  ├─ index.ts         HTTP 服务、静态文件、API 路由、WS 升级、sidecar 自动拉起、优雅退出
│  ├─ hub.ts           单会话状态机（草稿、落库、教练、评估、预算检查、知识点窗口）
│  ├─ adapters/
│  │  ├─ types.ts      VoiceAdapter / AdapterEvent 类型
│  │  ├─ openai.ts     OpenAI Realtime（WebSocket）适配器
│  │  ├─ local.ts      本地语音适配器（Qwen3-ASR + 本地 TTS + 任意文字模型 SSE）
│  │  ├─ textchat.ts   文字模型 + 浏览器朗读/识别适配器
│  │  └─ mock.ts       离线模拟适配器（无 Key 演示）
│  ├─ prompt.ts        语言/体系/等级/场景目录（en/es/fr/ja、7 套体系）、指令构建、JSON Schema
│  ├─ coach.ts         文字教练（Responses API，json_schema 输出）与报告解析
│  ├─ assess.ts        水平评估 / 定级（Responses API）
│  ├─ docs.ts          文档解析（PDF/DOCX/EPUB/PPTX/TXT/MD/SRT/VTT/音频）、切块、全局串行抽取队列、知识点抽取
│  ├─ retrieval.ts     知识点检索（BM25 + 掌握度 + 可选 EMBED_MODEL embedding + kp_embeddings 缓存）
│  ├─ tts.ts           本地语音 sidecar 客户端（/health /tts /asr /asr_file /voices /train）
│  ├─ db.ts            SQLite 封装与版本化迁移（SCHEMA_VERSION=2，含 kp_embeddings / voice_profiles）
│  ├─ budget.ts        每日预算判定与提示文案
│  ├─ logger.ts        日志分级（LOG_LEVEL）、文件落盘（data/logs/）与敏感信息脱敏
│  └─ config.ts        .env 读取、配置、价格表、费用估算
├─ web/
│  ├─ index.html       单页结构（含 #usagePill / #histSearch / #histMore / #btnExport / #btnImport / #fileImport）
│  ├─ styles.css       样式
│  ├─ pcm-worklet.js   麦克风 PCM 采集 AudioWorklet
│  ├─ app.js           入口（仅 `import "./js/main.js"` 一行）
│  └─ js/
│     ├─ core.js       全局状态、API 请求、工具与用量/预算 UI
│     ├─ audio.js      麦克风采集、PCM 播放与打断
│     ├─ tts.js        朗读/TTS 与音色档案管理
│     ├─ recognition.js 浏览器语音识别
│     ├─ chat.js       对话渲染、教练卡片与输入
│     ├─ docs.js       学习文档、上传、进度与队列状态
│     ├─ history.js    历史列表、搜索/分页、备份导出导入
│     ├─ session.js    会话生命周期、WS 消息、结束面板
│     ├─ setup.js      语言切换、音色/文档渲染
│     └─ main.js       初始化与事件绑定
├─ voice/              本地语音 sidecar（Python）
│  ├─ msvcrt/          新版 MSVC 运行库（修复旧系统 torch/onnxruntime 加载失败）
│  ├─ voice_server.py  HTTP 服务：/health /voices /asr /asr_file /tts /train
│  ├─ selftest_voice.py  sidecar 自检脚本（输出 SELFTEST OK）
│  ├─ download_models.py  下载 Qwen3-ASR / Kokoro / XTTS 模型
│  ├─ train_xtts.py    XTTS 语料微调脚本（实验性）
│  ├─ install_voice.cmd / start_voice.cmd（支持 --quiet）/ stop_voice.cmd
│  └─ models/          模型文件（已 gitignore）
├─ scripts/
│  └─ eval-levels.mjs  评估质量自检（真实 API；IELTS/Cambridge/DELE 样例）
├─ tests/              unit / db / docs / retrieval / eval / ops / recovery / e2e（node:test）+ browser.smoke.mjs（Playwright）
├─ data/               SQLite 数据库、logs/（app-*.log、voice-*.log）、backups/（app-*.db）、voices/（自动创建，已 gitignore）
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
- 长期学习报告（周/月趋势、知识点复习提醒）、更多语言/评价体系扩展接口、口音/发音专项评分（需额外 ASR 音素级能力）。
- 语义检索：支持本地 embedding 模型与向量索引；导出 Anki 词卡、文档上传后自动生成练习题、多设备同步。

## 10. 健壮性与安全加固（v0.7.0）

**v0.7 新增**
- **预算硬限制**：`POST /api/sessions` 超预算返回 HTTP 402 `{error, code:"budget_exceeded"}`；WS 会话中收到 `budget_exceeded` 后自动结束（`session_ended`，`reason:"budget"`）；`dailyBudgetUsd<=0` 表示不限；前端顶栏 `#usagePill.warn` 与结束面板同步提示。
- **文档处理**：格式扩展至 PDF/DOCX/EPUB/PPTX/TXT/MD/SRT/VTT 与音频 WAV/MP3/M4A/OGG/FLAC；全局串行抽取队列（并发=1，状态 `queued`），每份文档最终合并上限 80 个知识点；音频走 sidecar `POST /asr_file`（≤25MB）。
- **日志与错误上报**：`LOG_LEVEL`（默认 `info`）、`data/logs/app-YYYY-MM-DD.log`，敏感信息（API Key、Bearer、`x-opencode-session` 等）脱敏；关键路径（HTTP 错误、coach/assess 失败、预算触发、导入导出、启动/关闭）均落日志；`LINGOPAL_LOG_DIR` 可覆盖目录。
- **优雅退出**：SIGINT/SIGTERM 异步关闭，等待活跃会话落库与 pending 评估（`closeAllVoiceSessionsGracefully` / `waitForPendingSessions`），10 秒保底；`uncaughtException` / `unhandledRejection` 记日志。
- **数据备份/恢复**：`GET /api/export`（`export_version: 2`、`schema_version: 2`）；`POST /api/import` 先校验、用 `VACUUM INTO` 生成一致性快照到 `data/backups/app-<时间戳>.db`，再事务合并导入，响应 `{ok, imported, backup}`；失败回滚且保留备份；导入后会清理失效的 `activeDocId`。
- **重启恢复**：启动时 `recoverStaleExtractions` 自动重新排队因服务重启中断的 `extracting/queued/pending` 文档（无分块者直接标记失败并提示重新上传）。
- **SQLite 版本化迁移**：`PRAGMA user_version` + `SCHEMA_VERSION = 2`，新表 `kp_embeddings`（向量缓存），旧库自动升级且幂等。
- **sidecar 自动拉起与自检**：`VOICE_AUTOSTART`（默认 1）在 `provider=local` 且 health 失败时启动并轮询 health 50 秒；`voice/start_voice.cmd --quiet`；`voice/selftest_voice.py` 自检；sidecar 日志写 `data/logs/voice-YYYY-MM-DD.log`（`VOICE_LOG_TO_FILE=0` 关闭）并脱敏。
- **静音与前端**：静音真实切换 `track.enabled`；前端拆分为 `web/app.js` 入口 + `web/js/*` 10 个 ES Modules；历史搜索（防抖 250ms）+ 加载更多 + 备份导入导出。

**v0.6.1 已有**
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
- 全部关键路径有 `node --check` + `python -m py_compile` + `npm test`（node:test，当前 53 个用例）+ `npm run test:browser`（Playwright + 系统 Edge）覆盖。

## 11. 更新日志

### v0.10.2（直接音频识别：去掉 WAV 封装）
- **不再经过 WAV 封装**：本地适配器把语音识别的原始 PCM（16 位 24kHz 单声道）直接通过 `POST /asr_pcm?lang=..&sr=24000` 发给本机语音服务，Qwen3-ASR 原生音频输入直接输出文本（sidecar 内部 `np.frombuffer(int16)` → 重采样 16k → `transcribe(audio=(arr,16000))`），省掉 `pcmToWav` 打包与 soundfile 解析；旧 `/asr`（WAV）与 `/asr_file`（文档音频）保留兼容。
- **测试**：54 个用例全部通过（新增 `sidecarAsrPcm` 直发 PCM 用例）。

### v0.10.1（音色选择修复 + 前端配置合理化）
- **修复无法选中芙宁娜音色 / 音色变成 Piper 男声**：音色设置重置后默认了 `piper + en_US-ryan-high`，且旧界面里「音色」只列当前引擎的音色，XTTS 档案（furina-en / furina-es）被藏在引擎切换之后；现在**音色下拉合并显示所有可用音色**（XTTS 克隆/训练档案排在最前），切换语言时自动匹配对应语言的芙宁娜档案（furina-es / furina-en），当前默认恢复为 `xtts + furina-es`。
- **修复 XTTS 合成失败**：`voice/voice_server.py` 为 TTS 注入 soundfile 参考音频加载器（`_patch_tts_audio_loader`），不再依赖 torchcodec / FFmpeg DLL；`furina-es` 通过 `/api/tts` 实测可合成（冷启动含加载 34s，热态 2.1s 音频 ~4.2s）。
- **前端清理**：移除废弃的「说完了」按钮、重复的导出入口、OpenAI 音色/引擎下拉等控件；新手引导文案按当前能力重写；隐藏本地模式下的 0 费用与配置项展示（会话标题只显示语言、历史/详情去掉变体/体系/等级/场景/模式标签、费用为 0 时隐藏）；教练评估文案从「所选水平」改为「目标水平」；音色库语料训练收进高级折叠区。
- **审计（前端配置）**：保留的配置仅：练习语言、音色（含音色库/试听）、巩固文档；其余均按语言固定默认（en→IELTS 6.0、es→DELE A2），后端不再暴露对应开关。
- **全面审计修复**：本地 sidecar 不可用回退文字模式时前端按 `ready.effectiveProvider` 自动切换为浏览器语音识别+朗读（不再显示按住说话/丢弃语音）；打断后丢弃同回复晚到音频；结束评估等待上限 25s→90s；预算提示文案与极简设置一致；设置保存加序号防并发回写；PTT 支持键盘 Space/Enter 并补 aria 属性；sidecar Origin 严格解析（拒绝 `127.0.0.1.evil.com` 之类绕过）；未解析完成的文档不可选；XTTS 缺少/无效音色档案时 API 返回 400 明确错误并在前端自动回退 Piper；清理历史遗留死代码与 `ready` 旧字段。

### v0.9.0（配置极简）
- **界面只保留两项配置**：练习语言（English / Español）与音色（语音合成引擎 + 本地音色 + 音色库 + 试听 + 巩固文档选择）。移除：口音/变体、评价体系、我的水平、教学模式、场景、单次时长、语速、对话模型、静音判定、语音输出模式、自动打断。
- **后端强制默认**：`en → en-US / ielts / ielts-6.0`，`es → es-ES / dele / dele-a2`；`variant/evalSystem/level` 由语言固定；`scenario=free_talk`、`mode=immersion`、`sessionMinutes=15`、`speed=1`、`voice=marin`、`llmModel=""`（用 `.env` `LLM_MODEL`）、`vadSilenceMs=350`、`ttsMode=whole`、`bargeIn=off`。
- **语言精简**：`LANGS` 仅 en / es；删除法语、日语 prompt/TTS/测试支持；`EVAL_SYSTEMS` 删除 DELF/DALF 与 JLPT（保留内部 5 套）；`LEVEL_PROFILES` 29 个。
- **文档**：功能保持（PDF/DOCX/EPUB/PPTX/TXT/MD/SRT/VTT 与音频转写）；上传入口保留。
- **测试**：`npm test` 53 个用例全部通过；`tests/browser.smoke.mjs` 更新为验证「仅剩余语言按钮 2 个 + 引擎/音色选择，旧控件全部消失」。

### v0.8.1（稳定性修复 P+Q：防卡顿 / 防假打断 / sidecar 单实例）
- **sidecar 单实例**：`VoiceHTTPServer` 关闭 `allow_reuse_address`，Windows 下 `SO_EXCLUSIVEADDRUSE` 独占绑定 8178；重复启动直接退出（码 0）并提示 `another sidecar instance is already running`。修复此前双实例同时加载模型（显存 5.9/6.1GB）导致的语音卡顿/失败。
- **整段预合成模式（默认 `ttsMode:"whole"`）**：本地/文字朗读模式下，回复一次性非流式合成并整块回传（单个二进制帧），播放端天然连续无欠载；设置页可切「流式首包」（`stream`）。`/tts` 流式接口保留。
- **播放调度（`web/js/audio.js`）**：首包预缓冲（<120ms 先合并再起播，最多等 90ms）、小碎块合并为单个 AudioBuffer、晚到块重锚 +45ms 缓冲垫、新回复到达先停掉上一段残留；`flushPlayback` 同时清理缓冲队列。
- **打断语义（默认 `bargeIn:"off"` 半双工）**：AI 说话/播放期间（含已发送音频的播放尾巴）忽略麦克风起讲判定、只保留 300ms 预卷，避免扬声器回声/噪声被当作抢话而截断 AI 语音；前端本地打断兜底默认关闭，`auto` 时需持续 0.3s 且更响才触发；本地模式下 `speech_started` 仅 `bargeIn=auto`（或 realtime/浏览器朗读）才发送 `interrupt`。
- **设置**：新增 `ttsMode`（whole/stream，默认 whole）、`bargeIn`（off/auto，默认 off），`PUT /api/settings` 校验；设置页新增「语音输出模式」「自动打断 AI（本地语音）」下拉。
- **实测（warm sidecar，Kokoro，deepseek-v4.1-flash-fast）**：整段模式每轮 1 个音频帧（无碎帧间隙），首响 1.9s（ttft 0.77s）；`/tts` 整段合成：Kokoro 1.8s（5.5s 音频）、Edge 2.5s（9.1s 音频）、Furina 克隆 XTTS warm 4.9s（9.4s 音频）。Furina 克隆整段首响约 5.5–6.5s，更在意首响可切 `stream`。
- **测试**：53 个用例全部通过（新增 `ttsMode/bargeIn` 校验）。

### v0.8.0（低延迟 A+B）
- **对话默认快模型**：本地语音模式默认 `deepseek-v4.1-flash-fast`（`LLM_MODEL` 可改，设置页可切）；`gpt-5.*`/`gpt-6.*` 对话请求自动带 `reasoning:{effort:"none"}`。
- **端点静音 350ms**：`vadSilenceMs` 设置（150–1500，默认 350），前端设置页 `selVad` 可选 300/350/500/640ms。
- **首句短句**：提示词要求第一句 6–8 词完整句；本地适配器 `takeFirstChunk` 在 ≥4 词子句标点（, ; : — 、）或 6–7 词边界切首个短块先送 TTS。
- **TTS 流式**：sidecar `/tts` 支持 `stream:true`（Kokoro/XTTS 分块回传，XTTS 缓存说话人 latents）；后端 `sidecarTtsStream`；本地适配器边收边发 `audio_delta`。
- **二进制音频帧**：上下行 PCM 音频改用二进制 WS 帧（上行为 `ArrayBuffer`，下行 `audio_delta` 发 PCM Buffer）；前端 `ws.binaryType="arraybuffer"`、`playPcmBytes`；`response_started` 记录 `currentAudioResponseId`。
- **预热**：sidecar 启动后台线程预热 Kokoro/XTTS/ASR；Furina 微调档案无 `ref_wav` 时从 `corpus_dir` 自动取首个 wav 作参考。
- **说完了按钮**：会话控制栏 `btnDoneUtterance` 发送 `{type:"end_utterance"}` 立即结束当前语音。
- **延迟胶囊**：后端 `timing` 事件 `{asrMs, ttftMs, firstChunkMs, firstAudioMs, totalMs}`，前端 `#latencyPill` 显示 `⏱ 首响 x.xs`（悬停看明细）。
- **测试**：52 个用例全部通过（新增 `takeFirstChunk` 切分与 `vadSilenceMs` 校验）。

### v0.7.0
- **预算硬限制**：`POST /api/sessions` 超预算返回 HTTP 402 `{error, code:"budget_exceeded"}`；WS 收到 `{type:"budget_exceeded", dailyBudgetUsd, todayCostUsd}` 自动结束（`session_ended` reason="budget"）；`dailyBudgetUsd<=0` 不限；前端 `#usagePill.warn`、结束面板提示。
- **文档处理**：支持 PDF/DOCX/EPUB/PPTX/TXT/MD/SRT/VTT 与音频 WAV/MP3/M4A/OGG/FLAC（音频需本地 sidecar，走 `POST /asr_file`，≤25MB）；`GET /api/docs` 返回 `{docs, queue}`，`GET /api/meta` 返回 `docsQueue`；知识点抽取改为全局串行队列（并发=1），排队状态 `queued`（界面"等待中"）；每份文档最终合并上限 80 个知识点。
- **静音**：真正切换 `track.enabled` 断麦；文档状态标签含"等待中"。
- **本地语音 sidecar**：`VOICE_AUTOSTART`（默认 1，设 0 关闭）在 provider=local 且 health 失败时启动 `voice/start_voice.cmd`（Windows）或 `python3 voice/voice_server.py`，轮询 health 50s；`start_voice.cmd --quiet`；`/health` 新增 `pid/asr_ready/tts_ready/models_loaded`；`voice/selftest_voice.py`（输出 `SELFTEST OK`）；fr/ja TTS 与 `/asr_file` 任意常见音频格式；sidecar 日志写 `data/logs/voice-YYYY-MM-DD.log`（`VOICE_LOG_TO_FILE=0` 关闭）并脱敏。
- **优雅退出**：SIGINT/SIGTERM 异步关闭，等待活跃会话落库与 pending 评估（10s 保底）；`uncaughtException`/`unhandledRejection` 记日志。
- **Playwright 冒烟**：`npm run test:browser`（`tests/browser.smoke.mjs`，`playwright-core` + 系统 Edge `channel:"msedge"`，无需下载浏览器；mock 模式跑通页面端到端）。
- **数据备份/恢复**：`GET /api/export`（`export_version: 2`、`schema_version: 2`）；`POST /api/import`（JSON body ≤50MB）校验并自动备份当前 DB 到 `data/backups/app-<时间戳>.db` 后事务合并，响应 `{ok, imported, backup}`；前端历史对话框底部搜索 `#histSearch`、导出 `#btnExport`、导入 `#btnImport`/`#fileImport`。
- **SQLite 迁移版本化**：`PRAGMA user_version`，`SCHEMA_VERSION = 2`，新表 `kp_embeddings`（向量缓存），旧库自动升级。
- **历史分页/搜索**：`GET /api/sessions?limit=30&offset=0&q=<关键字>` → `{sessions, total, limit, offset, hasMore}`（limit 1..200；q 匹配语言/等级/场景/模型/首句）；前端搜索防抖 250ms + 加载更多 `#histMore`。
- **前端 ES Modules**：`web/app.js` 仅 1 行入口，模块位于 `web/js/`（core/audio/tts/recognition/chat/docs/history/session/setup/main）。
- **多语言与评测体系**：新增 Français（fr-FR）与 日本語（ja-JP）；新增 TOEFL iBT（toefl，0–30）、SIELE（siele，0–250）、DELF/DALF（delf，0–25）、JLPT 口语准备度（jlpt，0–5，模拟，官方无口语考试）；共 7 套体系 40 个级别；跨语言通过 CEFR 映射；均为模拟评估、非官方成绩。
- **语义检索知识点**：`rankFocusKps(docId, {limit, recentText})` 混合 BM25 词法 + 掌握度权重；配置 `EMBED_MODEL` 且 API 可用时叠加 embedding 余弦相似度（失败自动回退词法）；向量缓存于 `kp_embeddings`；hub 在连接建立与每轮 finalize 后异步刷新 focus。
- **日志与错误上报**：`LOG_LEVEL`（默认 info）、文件 `data/logs/app-YYYY-MM-DD.log`、敏感信息脱敏、关键路径落日志、`LINGOPAL_LOG_DIR` 可覆盖目录。
- **环境变量**：新增 `LOG_LEVEL`、`EMBED_MODEL`、`VOICE_AUTOSTART`。

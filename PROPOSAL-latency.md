# LingoPal 对话响应及时性优化方案（PROPOSAL-latency）

> 日期：2026-12-27 ｜ 基于现有 v0.7.1（本地语音管线：Qwen3-ASR + Go 文字模型 + 本地 TTS）
> 目标：让「用户说完 → AI 开始出声」尽量短（及时响应），同时尽量保留现有 Go 套餐 + 本地音色（Furina）。
> 本轮只做测量与方案，未改动任何代码。

## 1. 现状：一次本地语音回合的时间都花在哪

链路：浏览器 PCM(20ms/帧) → 服务器端点判定 → sidecar 整段 ASR → Go `/responses`(SSE) → 整句 TTS → 浏览器播放。

| 环节 | 现状实现 | 实测耗时 | 备注 |
|---|---|---|---|
| ① 说话结束判定 | `SILENCE_FRAMES=32`（640ms 静音）+ 起始 2 帧 | **≈640ms（固定）** | 服务器侧 VAD，`server/adapters/local.ts` |
| ② 语音识别 | 整段 WAV POST `sidecar /asr`（Qwen3-ASR 0.6B） | **≈0.7–1.3s**（3–6 秒语音） | 必须等整段识别完才发给 LLM，没有实时字幕/流式 |
| ③ LLM 首个 token | Go `/responses` stream，当前 `gpt-5.6-luna` | **1.37–1.45s**（本次实测 TTFT） | 换成 fast 模型或关 thinking 可到 **0.69–0.75s** |
| ④ 首个完整句生成 | 只在 `. ! ? … 。！？\n` 完整句后才送 TTS | **≈0.3–0.7s** | 半句/逗号处不会提前合成 |
| ⑤ TTS 合成 | `sidecar /tts` 整句合成，返回完整 PCM | XTTS(Furina)：**≈2.5s/2.3s 音频**；Kokoro：**≈1.0s/1.3s**；Edge：**≈2.3s/2.3s** | 要等整句合成完才回传，浏览器才开始播 |
| ⑥ 传输/播放缓冲 | base64 JSON WS + 20ms 调度 | ≈50ms | 非瓶颈 |
| **合计（首声）** | | **≈3.5–6.5s（Furina XTTS 常见 4.5–6.5s）** | |

补充实测数据（2026-12-27，本机 RTX 3060 Laptop 6GB，sidecar 预热后）：

- Go 模型 TTFT（短提示、stream、40 max tokens）：
  `deepseek-v4.1-flash-fast` 0.69–0.75s ｜ `gpt-6-luna` 0.75–0.86s ｜ `glm-5.3-fast` 0.79s ｜ `gpt-5.6-luna (reasoning=none)` 0.75–0.84s（默认 **1.37–1.45s**）｜ `minimax-m3.1-flash` 0.94s ｜ `glm-5.3-flash` 1.13–1.43s ｜ `kimi-k3.2-flash` 1.21s ｜ `grok-4.7` 1.67–1.87s ｜ `qwen3.8-flash` 1.57–1.89s ｜ `gemini-4-argon` 3.22s。
- TTS（预热后，2.2–2.5s 音频短句）：Kokoro ≈1.0–1.1s；Edge ≈2.3s；XTTS Furina ≈2.5s。**首次加载**：Kokoro 首次 5.0s，XTTS 首次 22.6s（克隆基座加载），sidecar 冷启动到 `/health` 就绪 **71s**（ASR 加载）。
- 另一个小缺陷（非延迟）：`sidecar /tts` 的 XTTS 即使给了 `model_dir` 也强制要求 `ref_wav`（`"ref_wav required for XTTS"`），走 XTTS 训练模型时需要一并传参考音频。

**结论**：当前首声延迟的两大块是 ①端点静音 0.64s + ②ASR 0.7–1.3s，以及 ⑤TTS 整句等待 1–2.5s；③模型选择也多出 ~0.65s。这四块都是可优化点。

## 2. 优化方案包（供选择）

### 方案 A｜低风险精调（0.5–1 天，effort 低，保留 Furina 音色）
改 4 处小点，不改架构：
1. 端点静音 640ms → **320–380ms**（可配置），静音阈值微调；加一个「说完即发」入口（回车/按钮立即结束当前回合，可选）。
2. 对话模型默认换成实测最快：`deepseek-v4.1-flash-fast` 或 `gpt-6-luna`（设置里仍可任选）；对支持 reasoning 的模型（如 `gpt-5.6-luna`）注入 `reasoning: { effort: "none" }`。
3. 提示词要求 **首句 ≤ 6–8 词且完整**（之后可展开），首句更快送入 TTS。
4. 端到端计时埋点：服务端各阶段耗时 + 浏览器「首声播放」时间，读写到日志与面板，改前后可量化。
- **预计首声 ≈3.0–4.3s**（省 ≈1.2–2.2s）。
- 风险：低；只改常量、模型默认与提示词。代价：静音判定过短可能截断思考中的长停顿（可调回）。

### 方案 B｜推荐：句子级流水线（2–3 天，effort 中，保留 Furina 音色可选）
A 的全部 + 结构改造：
1. **子句级首包**：首句在逗号/分号/破折号或 4–6 词处先切一片送 TTS，后面片段边生成边排队；不等整句。
2. **TTS 流式 PCM**：`voice_server /tts` 增加流式输出（分块 NDJSON/二进制），`local.ts` 收到首块就 `audio_delta` 推送，浏览器边收边播；不再等整句合成。
3. **二进制音频帧**：WS 音频改二进制帧（替代 base64 JSON），减少拷贝与 33% 体积。
4. **TTS 引擎自适应/可选**：对话默认低延迟引擎（Kokoro/Edge），Furina XTTS 保留为音色选项；两者都可逐句工作（XTTS 走子句分片首片 ≈0.7–1.2s）。同时修 `model_dir` 需强制 `ref_wav` 的小缺陷。
5. **预热**：sidecar 启动即预加载 ASR+TTS（减少冷启动 71s 到可用），ASR 分离加载不阻塞 TTS；`keep-alive` 不空闲退出。
- **预计首声 ≈1.8–3.0s**（Kokoro/Edge 默认约 1.5–2.2s；XTTS Furina 约 2.0–3.0s）。**推荐**。
- 风险：中；改动集中在 `local.ts`、`voice_server.py`、浏览器播放器；现有 50 项测试回归覆盖。

### 方案 C｜流式 ASR + 极致低延迟（4–6 天，effort 高，需下载小模型）
B 的全部 +：
1. **说话时增量识别**：说话过程中按 ~600–800ms 滚动送 ASR，算实时字幕；端点确认后只补最后一段。实现方式二选一：
   - 换更快的流式 ASR（faster-whisper small int8 或 sherpa-onnx streaming zipformer，延迟 0.2–0.4s；Qwen3-ASR 保留为高精度/复核选项）；或
   - 保留 Qwen3-ASR 做分段（滑窗重复识别），最后一段增量。
2. **更聪明的端点**：静音 250–300ms + 语音能量/音高下落启发式，减少误截断。
3. **LLM 输入瘦身**：历史窗口 12→6–8 轮，压缩系统提示；token 级流水线（子句分片送 TTS）。
- **预计首声 ≈1.2–2.0s**。
- 风险：中高；新 ASR 对学习者口音准确率要评估，显存 6GB 下 ASR/TTS 需错峰加载。

### 方案 D｜换实时语音 API（0.5 天，付费，音色非 Furina）
- 现成 `openai.ts` 适配器已实现 OpenAI Realtime 全双工（服务端 VAD/打断/转写/语音输出一次到位）；只需在 `.env` 填 `REALTIME_API_KEY`（官方 key）。
- **预计首声 0.5–1.0s**；`gpt-realtime-2.1-mini` 约 $0.009–0.01/分钟（30 分钟/天 ≈ $0.3/天）。
- 备选：OpenCode Zen 余额 + `gpt-live-1`（$0.05/min 音频输入，需少量协议适配）。
- 风险：低；代价：需付费 key，音色为 OpenAI 预置 10 音色（无 Furina）。

### 各单项增益速查（可自由拼）
| 措施 | 预计节省首声 | 说明 |
|---|---|---|
| 端点静音 640→350ms | −0.3s | 可配置 |
| 换 fast 模型 + reasoning none | −0.6–0.7s | 设置可切回 |
| 首句 ≤8 词 | −0.3–0.6s | 提示词 |
| 子句级首包 | −0.5–1.0s | 方案 B |
| TTS 流式首块 | −0.5–1.0s | 方案 B |
| 对话默认 Kokoro/Edge | −1.0–1.5s | 音色不再是 Furina |
| 预热/常驻 | 消除首次 20–70s 冷启动 | 方案 B |
| 流式/小 ASR | −0.6–1.0s | 方案 C |

## 3. 建议与选择

- **预算/时间最少想马上变快**：选 **A**。
- **推荐组合**：**A + B**（保留 Go 套餐、可选 Furina 音色，首声约 2–3s）。
- **追求极致（仍想用 Go 套餐）**：**A + B + C**（约 1.2–2s）。
- **不在乎费用、要最自然实时感**：**D**（可与本地模式并存，`.env` 的 `VOICE_PROVIDER` 切换；`auto` 下填了 REALTIME_API_KEY 会优先走 openai）。

请回复选择的方案（如 `A`、`A+B`、`A+B+C`、`D`），或单独挑选上面「各单项」中的几条；我按选择实施并跑回归测试（当前 50 项测试）后汇报。

## 4. 已确认的可改文件（实施时用）

- `D:/_APP/_program-LingoPal/server/adapters/local.ts`：`SILENCE_FRAMES`/`FRAME`/`PREROLL_FRAMES`/`MIN_SPEECH_FRAMES`、`takeSentences`/`ABBREV`、`runTtsLoop`/`drainTts`、`generate`（`reasoning` 注入点）、`sidecarTts`。
- `D:/_APP/_program-LingoPal/voice/voice_server.py`：`/tts`（流式输出、XTTS `model_dir` 免 `ref_wav`）、`/health`、模型加载顺序（ASR/TTS 分离预热）。
- `D:/_APP/_program-LingoPal/server/db.ts` / `server/config.ts`：新设置项（端点静音、默认模型、reasoning、TTS 引擎默认）与校验。
- `D:/_APP/_program-LingoPal/web/js/audio.js` + `web/js/session.js`：二进制音频、首声计时埋点。
- `D:/_APP/_program-LingoPal/server/adapters/openai.ts`、`.env`：方案 D 只需 `REALTIME_API_KEY`。
- 测试：`tests/unit.test.js`、`tests/e2e.test.js`、`tests/docs.test.js`、`tests/db.test.js`（当前 50 项全部通过）。

# 语音方案优化建议（PROPOSAL-voice）

> 目标：让 AI 直接"拟合"语音对话，且适合本机配置。
> 日期：2026-12-25 · 供审阅

## 0. 本机配置

| 项目 | 配置 | 对语音方案的意义 |
|---|---|---|
| CPU | Intel i7-12700H（14 核 20 线程） | CPU 跑小模型 TTS（Kokoro 82M）足够快 |
| 内存 | 16 GB | 够用 |
| GPU | NVIDIA RTX 3060 Laptop，6 GB 显存（驱动 621.47） | 可跑 Whisper large-v3-turbo（0.81B）GPU 转写 |
| 系统 | Windows 11 家庭中文版 | 预编译 Windows 二进制即可 |
| 已有 | Node 26、Python 3.13、OpenCode Go Key（文字模型 `gpt-5.6-luna`） | 对话大脑不用再买 |

## 1. 现状与瓶颈（v0.5 text 模式）

当前：浏览器 Web Speech 识别（你说话 → 文字）+ `speechSynthesis` 朗读 AI 回复 + Go 文字模型生成对话。

| 瓶颈 | 说明 |
|---|---|
| 识别依赖云端 | Chrome 的语音识别走 Google 服务器，国内网络可能不可用/不稳定；Edge 走微软服务 |
| 朗读音色机械 | 依赖系统语音包，西班牙语常缺失或很机械 |
| 不能真正双工 | 只能"说完 → 识别 → 生成 → 朗读"轮转，无法自然插话 |
| 浏览器限制 | Firefox 不支持 Web Speech 识别 |

## 2. 候选方案对比

| 方案 | 语音质量 | 延迟（首音） | 费用 | 离线 | 接入难度 | 适配本机 |
|---|---|---|---|---|---|---|
| **A. 本地语音管线**（Whisper 系 STT + Kokoro/Edge TTS + Go 文字模型） | 良（Whisper 准确；Kokoro 自然，Edge 更自然） | 约 1.7–2.5 s | **$0**（仅 Go 文字费） | 语音部分可离线 | 中（半天） | ★★★★★ |
| **B. 阿里云百炼 Qwen3.8-Omni-Flash-Realtime** | 优（原生语音到语音，全双工，可打断） | 约 0.6–1.2 s | 新用户免费额度，之后按量计费 | 否（国内直连） | 中（1 天） | ★★★★ |
| C. Gemini Live 免费层（gemini-live-1 / gemini-4-live） | 优 | 约 0.6–1.2 s | 免费层有限；付费 $0.005/分输入 + $0.018/分输出 | 否（国内需代理） | 中（1 天） | ★★★ |
| D. OpenCode Zen `gpt-live-1` | 优 | 约 0.6–1.2 s | 约 $0.05/分钟音频输入，需 Zen 余额 | 否 | 中（需写 GPT-Live 协议适配器） | ★★ |
| E. 本地 omni 模型（MiniCPM-o 4.5 9B / Qwen3-Omni） | 中 | 2 s+ | $0 | 是 | 高 | ★（6 GB 显存紧张；MiniCPM-o 仅中英） |

## 3. 推荐：A 为默认，B 为可选升级

- **默认做 A**：免费、隐私、语音不依赖浏览器/网络，最贴合本机 6 GB 显存；对话质量继续由 Go `gpt-5.6-luna` 保证。
- **想要"真人级"全双工再上 B**：需要你注册阿里云百炼（实名）拿 API Key + 业务空间 ID；先用新用户免费额度实测西班牙语效果，满意再继续用。

## 4. 方案 A 详细设计

### 4.1 组件

| 层 | 选型 | 体积 / 资源 | 说明 |
|---|---|---|---|
| STT（语音→文字） | `whisper.cpp` 预编译 CUDA 版 + `ggml-large-v3-turbo-q5_0.bin` | 约 1.6 GB 磁盘；约 1.5–2.5 GB 显存 | 自带 `whisper-server`，提供 OpenAI 兼容 `/v1/audio/transcriptions`，无需 Python |
| STT 备选 | faster-whisper（Python，int8_float16）或 Qwen3-ASR-1.7B | 2–3 GB 显存 | Qwen3-ASR 西班牙语 FLEURS WER 2.5%，更准但依赖 Python |
| TTS（文字→语音） | `sherpa-onnx-node`（npm 原生插件，无需 Python）+ `kokoro-multi-lang-v1_0` int8 | 约 130 MB 磁盘；CPU 运行 | 54 个音色，含英语 af/am/bf/bm、西班牙语 ef/em、中文 zf/zm 等 |
| TTS 备选 | `edge-tts`（微软神经网络音色，如 `es-ES-ElviraNeural` / `es-ES-AlvaroNeural`） | 需联网 | 音质最好、免费，但非官方接口（偶发 403） |
| 对话大脑 | OpenCode Go `gpt-5.6-luna`（沿用） | — | 不新增费用 |

### 4.2 数据流

```
浏览器麦克风 (AudioWorklet 24k PCM)
  → 本地 WS 发给 Node 服务端
  → 重采样 16k → 静音检测断句（静音 600–800 ms 提交）
  → whisper-server 转写（~0.3–0.8 s / 5 s 语音）
  → TextChatAdapter 流式调用 Go 文字模型
  → 按句切分 → Kokoro/Edge 合成 PCM（首包 ~0.15–0.3 s）
  → 以现有 audio.delta（PCM16 base64）回传浏览器播放
  → 用户开口即打断（复用现有 interrupt 逻辑）
```

- 复用现有 `hub.ts`、教练、评估、知识点、文档全部逻辑；只新增一个 `LocalVoiceAdapter`（实现 `VoiceAdapter` 接口：`sendAudio / begin / sendUserText / interrupt / close`）。
- 前端复用现有 24k PCM 采集与播放代码，加"自动断句 + 能量 VAD"，并保留"点击麦克风开启/停止"。
- 降级链：`local`（本地管线）→ `browser`（v0.5 Web Speech）→ `mock`；任一层失败自动回落并提示。
- 配置：`.env` 增加 `VOICE_PROVIDER=local`、`STT_URL=http://127.0.0.1:8178`、`STT_MODEL=large-v3-turbo`、`TTS_ENGINE=kokoro|edge|browser`、`TTS_VOICE=`。
- 启动脚本 `LingoPal.cmd` 增加：先启动 whisper-server（后台）→ 再启动 Node；检测到未下载模型时提示一键下载命令。

### 4.3 延迟与资源预算

| 环节 | 估计 |
|---|---|
| 断句静音等待 | 0.6–0.8 s（可调 0.4–1.2 s） |
| STT（RTX 3060，turbo q5） | 0.3–0.8 s |
| LLM 首 token（Go） | 0.5–1.2 s |
| TTS 首包（Kokoro CPU） | 0.15–0.3 s |
| **合计首音** | **约 1.7–2.5 s**（之后句子连续播放） |
| 磁盘 | 约 1.8 GB |
| 显存 | 1.5–2.5 GB（STT GPU）；TTS 纯 CPU |

## 5. 方案 B 详细设计（可选）

- 模型：`qwen3.8-omni-flash-realtime`（北京/新加坡），原生全双工，支持 `semantic_vad` 语义断句、113 种语言识别 / 36 种语言语音生成，默认音色 Tina（还有 Ethan、龙安灵心等）。
- 协议：WebSocket，事件与 OpenAI Realtime 高度相似：`session.update`（modalities、voice、audio 16k 输入 / 24k 输出、turn_detection）、`input_audio_buffer.append`、`response.audio.delta`、`response.audio_transcript.delta`、`response.done`、`conversation.item.input_audio_transcription.delta`。
- 接入：需阿里云百炼 API Key + 业务空间 ID，地址形如 `wss://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime`。
- 免费额度：国际站（新加坡）新账号 100 万输入 + 100 万输出 tokens，90 天有效；北京站以百炼控制台新用户额度为准；超出后按控制台价格计费。
- 适配器：新增 `QwenOmniRealtimeAdapter`（事件映射到现有 `AdapterEvent`，约 1 天）；前端无需改播放链路（输出同为 24k PCM）。
- 风险：西班牙语语音生成质量/口音需实测；音色偏中英可能影响西语自然度；免费额度有期限；需实名账号。

## 6. 实施顺序与工作量

1. **阶段 1（半天）**：方案 A 本地语音管线
   - 下载 whisper.cpp CUDA 二进制 + turbo 模型；`npm i sherpa-onnx-node` + Kokoro 模型（脚本 `scripts/setup-local-voice.mjs` 一键下载，带进度/断点续传）
   - 新增 `server/adapters/local.ts`（含 STT 客户端、TTS 引擎、按句切分、VAD 状态机）
   - 前端加自动断句/自动监听，复用现有播放与打断
   - `.env`、README、启动脚本、单元测试 + 真实冒烟
2. **阶段 2（可选，1 天）**：方案 B 适配器（等你有百炼账号后）

## 7. 验收标准

- 西班牙语/英语对话：说话结束后 ≤ 3 秒听到 AI 语音首音；连续多轮无卡死
- 识别准确：5 句带口音的测试句至少 4 句正确（西班牙语、英语各测）
- 打断：AI 说话时你开口，0.5 秒内停止播放
- 关闭外部网络后语音链路仍工作（仅 LLM 需网络）；无 Key 时自动回落到 `mock`
- 现有 22 项测试全部通过，新增本地管线单元测试；`npm test` 通过
- 启动失败有清晰中文提示（模型未下载/端口占用/显存不足）

## 8. 需要你审计/决定的问题

1. 默认方案是否采用 **A（本地管线）**？还是直接上 **B（百炼全双工）**？
2. 若选 A：STT 用 **whisper.cpp CUDA（免 Python，推荐）** 还是 **Qwen3-ASR（更准，需 Python）**？
3. TTS 默认用 **Kokoro 本地（离线、够自然）** 还是 **Edge TTS（音质最好、需联网）**？可两者都装、设置里切换。
4. 自动断句静音时长默认 **700 ms** 是否合适（可调）？
5. 是否接受下载约 **1.8 GB** 模型文件到项目目录（或 `C:\Users\23652\AppData\Local\Temp\pi-temp` 之外的自定义缓存目录）？
6. 若之后上 B，你是否有阿里云百炼账号（需实名）可提供 API Key + 业务空间 ID？

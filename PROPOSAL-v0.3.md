# PROPOSAL v0.3 — 评价体系（IELTS / Cambridge / DELE）与文档知识点巩固

> 状态：**待审阅，未实现**。基线为 v0.2（已完成并推送 https://github.com/Zzz210s/lingopal）。
> 本版只做两件事：① 英语/西语的"水平"改为考试评价体系 + 让 AI 真按该水平说话和评估；② 上传文档，AI 帮你在对话中巩固文档里的**所有**知识点。

---

## 0. 需求 → 能力 → 诚实边界

| 你的要求 | 本方案怎么做 | 明确做不到 / 不承诺的 |
|---|---|---|
| 英语可选雅思 / 剑桥，西语 DELE | `evalSystem` + 各体系水平代码，水平契约与评估口径均按官方评分维度建模 | 不做"官方认证"，一切评分标注为**模拟评估** |
| 选定水平后 AI 真实保证水平质量 | 5 层机制：水平契约注入 → 逐轮水平信号 → 会话结束官方口径评估 → 可选定级校准 → 回归测试集 | LLM 无法 100% 保证不超纲；用"会话审计 + 评估器报告"让偏差**可见、可量化**；文本评估**不独立给发音打分** |
| 上传文档，巩固文档范围内所有知识点 | 解析 → 知识点抽取 → 知识库 → 会话动态聚焦窗口 → 逐轮打标 → 覆盖状态机 + 排程，直到全部覆盖 | 扫描版 PDF（无文字层）不支持；单文档上限 400 个知识点 / 300k 字符 |

---

## 1. 评价体系与水平档案

### 1.1 体系与水平选项

| 语言 | 体系 | 水平选项（settings.level） | 官方口径依据 |
|---|---|---|---|
| en | `ielts` | `ielts-4.5, 5.0, 5.5, 6.0, 6.5, 7.0, 7.5, 8.0` | 口语 4 项标准：Fluency & Coherence / Lexical Resource / Grammatical Range & Accuracy / Pronunciation，各 1–9 分（0.5 步长），总分 = 四项均值四舍五入到 0.5 |
| en | `cambridge` | `cambridge-a2`（A2 Key）, `cambridge-b1`（B1 Preliminary）, `cambridge-b2`（B2 First）, `cambridge-c1`（C1 Advanced）, `cambridge-c2`（C2 Proficiency） | 4 项标准：Grammar & Vocabulary / Discourse Management / Pronunciation / Interactive Communication，各 0–5 档（**3 = 达到该级别**），另有 Global Achievement |
| es | `dele`（固定） | `dele-a1 … dele-c2`（6 档） | 口语分析量表 4 项：Coherencia 连贯 / Fluidez 流利 / Corrección 正确性 / Alcance 语言广度，各 0–3 分（**2 = 达到该级别**）；官方总分为整体印象 40% + 分析 60%，本工具用分析项均值近似 |

CEFR 对照（仅用于展示与旧数据迁移）：IELTS 4.5–5.0≈B1，5.5–6.5≈B2，7.0–7.5≈C1，8.0≈C2；Cambridge A2 Key→A2 … C2 Proficiency→C2；DELE A1–C2 与 CEFR 一一对应。

settings 变更：新增 `evalSystem: "ielts" | "cambridge" | "dele"`，`level` 改为上述代码；`targetLang=en` 默认 `ielts` + `ielts-5.0`，`targetLang=es` 固定 `dele` + `dele-a2`。迁移规则（旧数据）：es 的 `A2` → `dele-a2`；en 的 `A2` → `cambridge-a2`，`A1` → `cambridge-a2`，其余 `X` → `cambridge-x`。切换 targetLang 时自动纠正 evalSystem 与 level。

### 1.2 水平档案 LevelProfile（`server/prompt.ts`）

每个 level 代码对应一份档案：

```ts
interface LevelProfile {
  code: string; system: "ielts"|"cambridge"|"dele"; cefr: "A1".."C2";
  label: string;            // "IELTS 6.5" / "Cambridge B2 First" / "DELE B2"
  labelZh: string;          // "IELTS 6.5（B2+）"
  targetZh: string;         // 该级"能做什么"（中文一句话）
  tutorContract: {          // 陪练输出硬约束（写进 instructions）
    sentenceWords: [number, number];
    grammarCeiling: string[];   // 允许的最高结构（例：B2 允许虚拟式现在时、条件句；C1 允许虚拟式过去时、倒装）
    grammarTargets: string[];   // 本轮要诱导学习者产出的结构
    vocabBand: string;          // 词频带/词汇量
    pace: string;               // 语速与停顿
    questionStyle: string;      // 问题复杂度（是/否 → 开放 → 抽象论证）
    idiomUse: string;           // 习语使用程度
  };
  rubric: { key: string; labelZh: string; descriptorZh: string }[]; // 该级官方描述摘要
  nextUp: string;           // 晋级建议
}
```

示例（节选）：

| level | 契约要点 | 评估口径 |
|---|---|---|
| `ielts-6.5` | 8–18 词/句；允许并偶发使用关系从句、条件句、虚拟式、被动；常见词 + 部分话题词；自然语速；开放+观点类问题；少用习语 | F&C 6–7、LR 6–7、GRA 6–7、P 未评；总分 ≥6.5 视为达标 |
| `cambridge-b2` | 8–18 词；复杂句 + 连接词；话题词汇；清晰语速；观点/假设类问题 | GV/DM/IC 0–5 档（3=达标） |
| `dele-b2` | 8–18 词；虚拟式现在时、条件句、连接词；日常+社会话题词汇；中等语速 | 4 项 0–3（2=达标） |

`buildInstructions()` 新增 "Level contract" 段：目标语水平描述 + 硬性上限 + 自查句（"Before replying, verify: sentence length ≤ N words; no structures above ceiling; one step above learner's current output at most"）。`coach.ts` 的提示词与 schema 同步注入对应 rubric 与 level_signal。

### 1.3 水平质量保障（5 层）

- **L1 会话内契约**：上述 instructions 在 `ready` 时生效；文档聚焦更新时一并刷新（见 §2.5）。
- **L2 逐轮轻量信号**：coach JSON 新增 `level_signal: "on" | "above" | "below"`（学习者这句话相对目标水平）；hub 统计，结束面板显示"水平匹配 x/y 句（偏高 a / 偏低 b）"，偏高连续 ≥3 句则 tutor 被要求降半步（instructions 更新）。
- **L3 会话结束评估**（新 `server/assess.ts`）：模型 `ASSESS_MODEL=gpt-5.4-mini`（失败/404 回落 `COACH_MODEL`），输入 = 完整对话 + 目标体系/级别 rubric；输出严格 JSON：

```json
{
  "criteria": [{"key":"fluency_coherence","labelZh":"流利与连贯","score":6.5,"evidence":["原文引用"],"comment_zh":"…"}],
  "overall": {"score":6.5,"label":"IELTS 6.5（达标）","pass":true},
  "estimated_level": "ielts-6.0",
  "tutor_compliance": {"score":4,"max":5,"violations":["使用了超过上限的虚拟式过去时"],"comment_zh":"…"},
  "strengths_zh": ["…"], "next_steps_zh": ["…"],
  "confidence": "low|medium|high",
  "note_zh": "模拟评估，非官方考试成绩；发音未独立评分"
}
```

  - 分数刻度按体系：IELTS 0.5–9、Cambridge 0–5、DELE 0–3；`pass` 阈值 = IELTS 均值≥目标 band、Cambridge 均值≥3、DELE 均值≥2。
  - **发音**：文本评估无法独立评发音 → criteria 中 `score: null, comment_zh: "未独立评估（依赖会话内自动重述提示）"`；Phase 2 可选扩展：本地保存每轮学习者 PCM→WAV，评估时用音频模型补评（估 ~$0.02–0.03/分钟音频，15 分钟 ≈ $0.3–0.5）。
  - 触发：`stop` 或 `time_up` → 先 finalize 未完成轮 → 评估（≤25s，2 次尝试）→ 写 `assessments` → WS 下发 `assessment` → `session_ended`。失败不阻塞结束，界面显示"评估暂不可用"。
- **L4 定级校准（placement，可选）**：练习页按钮"水平校准（约 2 分钟）"：固定阶梯问题（每级 3 个递进问题 + 1 个开放题），结束后评估器给 `estimated_level` 与建议；若与当前选择差 ≥1 档，设置页提示。存 `placements` 表。
- **L5 工程验证**：`tests/fixtures/level-samples.json`（3 体系 × 2 级 × 2 段模拟学习者文本）+ `npm run eval:levels` 脚本：同一段文本跑 3 次评估器，断言分数落点与方差；单测断言每个 LevelProfile 字段完整、instructions 含上限句、coach/assess JSON schema 合法。

---

## 2. 文档知识点巩固

### 2.1 流程

```
上传 → 解析文本 → 分块 → LLM 抽取知识点 → 合并去重 → 知识库
  → 会话内"聚焦窗口"(6–8 个) 注入 instructions
  → 每轮 coach 标记 kp_used → 更新掌握状态 → 重算下一窗口（updateInstructions）
  → 直到 status=4（已掌握）覆盖全部知识点
```

### 2.2 文件支持与解析

| 格式 | 方案 | 依赖 |
|---|---|---|
| PDF | `unpdf` 提取文字层（MIT） | `unpdf@3.1.0` |
| DOCX | `fflate` 解包 `word/document.xml` 去标签（MIT） | `fflate@0.8.4` |
| TXT / MD | 直接读取 UTF-8 | — |

限制：单文件 ≤ 10 MB、≤ 300k 字符；文本 < 200 字或疑似扫描版 → 报错"请上传带文字层的 PDF 或 Word/文本文件"。原文不落盘，只存抽取后的 `doc_chunks`（来源引用）与知识点；上传的文本块会发送给 OpenAI 抽取（README 注明）。

### 2.3 抽取（新 `server/docs.ts`）

- 分块 ~3000 字符、重叠 200；每块 ≤ 25 个点。
- 抽取模型 `EXTRACT_MODEL=gpt-5.4-mini`（回落 `COACH_MODEL`），严格 JSON schema：

```json
{"language":"en|es|other","knowledge_points":[
  {"kind":"vocab|phrase|grammar|pattern|topic","term":"…","meaning_zh":"…","example":"原文例句","note":"用法/搭配","level_hint":"A1..C2"}
]}
```

- 合并去重：`kind + term.toLowerCase().trim()`；保留首个 example、合并 note；上限 400 点/文档（超出按 `grammar/pattern > phrase > vocab/topic` 截断并提示）。
- 进度：`status: pending → extracting (progress done/total) → ready | failed(error)`；UI 1s 轮询。
- 成本：约 $0.005/1 万字符（gpt-5.4-mini），10 万字符 ≈ $0.05；记入 `docs.cost_usd` 并计入今日费用/预算。

### 2.4 数据模型（SQLite，`initDb` 用 PRAGMA table_info 做增量迁移）

```sql
docs(id TEXT PK, title, filename, mime, size_bytes, char_count, lang, status, progress_done, progress_total,
     kp_count, cost_usd, error, created_at, updated_at)
doc_chunks(id INTEGER PK, doc_id, idx, text, char_count)
kp(id INTEGER PK, doc_id, seq, kind, term, meaning_zh, example, note, level_hint, source_chunk_idx, source_quote)
kp_state(kp_id INTEGER PK, doc_id, status INTEGER DEFAULT 0,  -- 0未涉及 1已引入 2跟练过 3正确使用 4已掌握
         exposures INTEGER DEFAULT 0, attempts INTEGER DEFAULT 0, productions INTEGER DEFAULT 0,
         last_seen TEXT, last_ok INTEGER, sessions_seen TEXT, next_review TEXT)
assessments(id INTEGER PK, session_id, system, level_code, payload_json, overall_score, estimated_level, created_at)
placements(id INTEGER PK, session_id, system, estimated_level, recommended_level, payload_json, created_at)
-- sessions 新增列：eval_system TEXT, doc_id TEXT（level 存代码如 dele-b2）
-- settings 新增 key：evalSystem, activeDocId
```

### 2.5 会话内聚焦与打标

- 载入当前巩固文档（`settings.activeDocId`，且 `status=ready`）。**聚焦窗口** = 6–8 个点，排序：`status ASC, COALESCE(last_seen,'') ASC, seq ASC`；排除 `status=4`（除非 `next_review ≤ now`）。
- instructions 增加 "Document focus" 段：`[kp id] term — meaning_zh — example (kind)`，要求：自然融入对话、用问题诱导学习者产出、不要列表/不要考问式刷题、不要求学习者背定义。窗口变化时 `adapter.updateInstructions(newInstructions)`（`openai.ts` 保存完整 `sessionConfig` 后重发 `session.update`；mock 忽略）。
- 会话开始：窗口内点 `status: 0 → 1`（已引入）。
- coach 输入增加 `focus_kps: [{id, term, kind}]`，schema 增加 `kp_used: [{id, ok}]`（只列学习者本轮实际说出的；`ok=false` 表示尝试但有错）。
- hub 每轮 finalize 后更新 `kp_state`：
  - `ok=false` → `attempts+1`, `status=max(status,2)`, `last_seen=now`
  - `ok=true` → `productions+1`, `status=3`, `last_ok=1`, `last_seen=now`；若 `productions≥2` 且最近一次 ok 且出现在 ≥2 个会话 → `status=4`, `next_review=now + 2^min(productions-2,5) 天`
  - 每轮结束重算下一窗口；有变化则刷新 instructions（每轮最多一次）。
- 覆盖统计（`GET /api/docs` 返回）：`mastered`（status=4）/ `learning`（1–3）/ `unseen`（0）；界面显示"已巩固 12/40（30%）· 预计再练约 N 次全覆盖"（N 按剩余未掌握点数 / 每轮平均新产出点估算）。

### 2.6 API 与 UI

| API | 说明 |
|---|---|
| `POST /api/docs?name=…`（raw body，Content-Type 按扩展名/头） | 202 `{doc}`，后台抽取 |
| `GET /api/docs` | 列表 + 每篇覆盖统计 |
| `GET /api/docs/:id` | 详情：chunks 数、progress、知识点列表（含 state） |
| `DELETE /api/docs/:id` | 级联删除 chunk/kp/state；若为 activeDocId 则清空 |
| `PUT /api/settings` 增加 `activeDocId`、`evalSystem`、新 `level` 校验 | 返回 settings |
| `GET /api/sessions/:id` | 详情附带 `assessment`、`doc_coverage` |
| `GET /api/meta` | 增加 `systems: {en:["ielts","cambridge"], es:["dele"]}`、`levelProfiles`、`activeDoc` 摘要 |

UI：新增 **"文档"** 视图（拖拽上传、进度条、知识点表 + 状态筛选、设为当前巩固文档、删除）；设置页"评价体系 / 目标水平"联动 + 水平说明卡；练习页顶部徽章 `IELTS 6.5` / `DELE B2` + `📄 文档：xxx 12/40`；结束面板新增"水平评估"卡（分项分数 + 原文证据 + 达标/未达 + tutor 合规分 + 下一步建议 + "模拟评估"标注）与"本轮文档覆盖"；历史详情展示评估与覆盖。

---

## 3. 成本估算（增量）

| 项目 | 模型 | 单次成本 |
|---|---|---|
| 逐轮 coach（多 level_signal + kp_used 约 +60 输出 token） | gpt-4o-mini | +~$0.0002/轮 |
| 会话结束评估（3–5k 输入 + ~1k 输出） | gpt-5.4-mini | ~$0.008–0.012/次 |
| 定级校准（同评估） | gpt-5.4-mini | ~$0.01/次 |
| 文档抽取 | gpt-5.4-mini | ~$0.05/10 万字符（30 块） |
| 音频补评发音（Phase 2 可选） | 音频模型 | ~$0.02–0.03/分钟音频 |

全部计入现有 `addCost` / 今日费用与预算。

## 4. 代码改动清单

| 文件 | 改动 |
|---|---|
| `server/prompt.ts` | 新增 `EVAL_SYSTEMS`、`LEVEL_PROFILES`（3 体系全部级别 + tutorContract + rubric）、`resolveLevelProfile()`、`buildInstructions` 加 Level contract / Document focus 段、`COACH_SCHEMA` 加 `level_signal` / `kp_used`、新增 `ASSESS_SCHEMA`、`PLACEMENT_SCHEMA` |
| `server/config.ts` | `ASSESS_MODEL`（默认 `gpt-5.4-mini`）、`EXTRACT_MODEL`（默认 `gpt-5.4-mini`）、文档上限常量、模型价格补充 |
| `server/db.ts` | 迁移（新表 + sessions 新列 + settings 新键 + 旧 level 迁移）、docs/kp/assessments/placements CRUD、覆盖统计、export 新表、clear 新表 |
| `server/docs.ts`（新） | 解析（unpdf/fflate）、分块、抽取、去重、进度、成本 |
| `server/assess.ts`（新） | 会话评估、定级校准、模型回落、成本 |
| `server/coach.ts` | 输入 `focus_kps`、解析 `level_signal`/`kp_used` |
| `server/hub.ts` | 聚焦窗口、kp 状态更新、instructions 刷新、`stop`/`time_up` 流程改为 finalize→assess→`assessment`→`session_ended`、评估成本 |
| `server/index.ts` | meta 扩展、docs 路由、settings 校验（evalSystem/level 联动、activeDocId）、export 扩展 |
| `server/adapters/types.ts` / `openai.ts` / `mock.ts` | `updateInstructions(instructions)` |
| `web/app.js` / `index.html` / `styles.css` | 设置联动、文档视图、徽章、结束面板评估与覆盖、历史详情 |
| `tests/*` | 更新旧用例（LEVELS→levelProfiles）、新增 docs.test.js、assess 单测、e2e 加文档+评估流程；`scripts/eval-levels.mjs` |
| `README.md` | 新功能、限制、成本、隐私说明 |

## 5. 里程碑与验收

- **M1 评价体系与水平保障**：settings 迁移 + 三体系水平档案 + instructions 契约 + coach `level_signal` + `assess.ts` + 结束评估 UI + 历史详情；验收：`npm test` 全绿；mock 模式结束会话能看到评估卡（mock 给固定示例评估）；单测覆盖 profile/schema。
- **M2 文档巩固**：上传/解析/抽取/知识库/聚焦窗口/打标/覆盖 UI；验收：上传一段中英对照文档 → 抽取成功 → 会话中 tutor 使用窗口词汇 → coach 标 kp_used → 覆盖进度增长 → 再开一次会话窗口自动换到未覆盖点。
- **M3 校准 + 验证 + 文档**：placement 模式、`eval:levels` 回归、README/PROPOSAL 更新、推送 GitHub。
- 总体验收：14 个旧测试 + 新增测试全过；mock e2e 覆盖"上传文档→会话→评估→session_ended"；真实 API 冒烟（需你填 key 后手动验证）。

## 6. 风险与诚实边界

1. 评估是 LLM 模拟评分，与真实考官存在偏差；通过证据引用 + 多次运行方差测试 + 明确标注降低误导。
2. 发音在 v1 不独立评分（文本评估），仅保留会话内重述提示；Phase 2 可存音频补评（隐私/体积/成本需确认）。
3. 水平契约靠提示词约束，不能 100% 防超纲；`tutor_compliance` 审计把偏差显式报告。
4. 文档抽取依赖文档质量：扫描版 PDF、公式/图片表格会丢失；抽取点上限 400，超长文档需拆分。
5. 上传文本块会发给 OpenAI 用于抽取（与对话相同的数据流向），README 明确说明。

## 7. 待审计问题

1. 水平选项的粒度与默认值是否合适（IELTS 0.5 步长 4.5–8.0；Cambridge A2–C2；DELE A1–C2；默认 en=ielts-5.0 / es=dele-a2）？是否需要 A1 剑桥（Young Learners）？
2. 会话结束评估自动跑（每次 stop 都花 ~$0.01）还是可选开关？默认自动 + 设置可关？
3. 发音项 v1 标"未评估"是否可接受？还是直接做 Phase 2 音频补评（本地存 WAV）？
4. 文档巩固的"全覆盖"策略：每轮 6–8 个窗口、mastered 需 ≥2 次正确跨 ≥2 会话是否合理？覆盖统计用"已掌握"还是"已涉及"作为进度？
5. 文档解析依赖 `unpdf` + `fflate`（MIT）是否可接受？扫描版 PDF 直接拒绝、不支持图片/表格抽取是否可接受？
6. 文档原文不落盘（只存 chunk 文本 + 知识点）是否满足需求？还是希望保留原文件以便重抽取？
7. 评估/抽取模型默认 `gpt-5.4-mini`（失败回落 `gpt-4o-mini`）是否可接受？成本（评估 ~$0.01/次、抽取 ~$0.05/10 万字符）是否可接受？
8. 旧数据迁移规则（旧 CEFR `A2` → en `cambridge-a2` / es `dele-a2`）是否接受？

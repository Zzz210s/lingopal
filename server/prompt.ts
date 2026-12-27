export type LangCode = "en" | "es" | "fr" | "ja";

export interface LangInfo {
  code: LangCode;
  name: string; // English name
  native: string;
  defaultVariant: string;
  variants: { code: string; label: string; hint: string }[];
}

export const LANGS: Record<string, LangInfo> = {
  en: {
    code: "en",
    name: "English",
    native: "English",
    defaultVariant: "en-US",
    variants: [
      { code: "en-US", label: "English (US)", hint: "Use standard American English spelling and vocabulary." },
      { code: "en-GB", label: "English (UK)", hint: "Use standard British English spelling and vocabulary." },
    ],
  },
  es: {
    code: "es",
    name: "Spanish",
    native: "español",
    defaultVariant: "es-ES",
    variants: [
      {
        code: "es-ES",
        label: "Español (España)",
        hint: "Use Spain (Castilian) Spanish: 'vosotros' forms, 'coger' (take), 'ordenador', 'zumo', 'móvil', 'vale'.",
      },
      {
        code: "es-419",
        label: "Español (Latinoamérica)",
        hint: "Use neutral Latin American Spanish: 'ustedes' forms, 'celular', 'computadora', 'jugo', prefer 'platicar/charlar' in casual talk.",
      },
      {
        code: "es-MX",
        label: "Español (México)",
        hint: "Use Mexican Spanish vocabulary and natural 'ustedes' usage for groups.",
      },
    ],
  },
  fr: {
    code: "fr",
    name: "French",
    native: "Français",
    defaultVariant: "fr-FR",
    variants: [
      {
        code: "fr-FR",
        label: "法国标准法语",
        hint: "Use standard Metropolitan French spelling, grammar and everyday vocabulary; tutoiement is fine in casual conversation.",
      },
    ],
  },
  ja: {
    code: "ja",
    name: "Japanese",
    native: "日本語",
    defaultVariant: "ja-JP",
    variants: [
      {
        code: "ja-JP",
        label: "标准东京日语",
        hint: "Use standard Tokyo Japanese (polite です／ます form by default) and natural kana/kanji usage.",
      },
    ],
  },
};

export interface ScenarioInfo {
  id: string;
  labelZh: string;
  hintEn: string;
  openerZh: string;
}

export const SCENARIOS: ScenarioInfo[] = [
  { id: "free_talk", labelZh: "自由聊天", hintEn: "Free conversation about everyday life.", openerZh: "随便聊聊今天过得怎么样。" },
  { id: "cafe", labelZh: "咖啡厅/餐厅点单", hintEn: "Ordering food and drinks at a café or restaurant.", openerZh: "在咖啡厅或餐厅点单。" },
  { id: "directions", labelZh: "问路", hintEn: "Asking for and giving directions in a city.", openerZh: "在城市里问路。" },
  { id: "shopping", labelZh: "购物", hintEn: "Shopping for clothes or gifts and asking about prices/sizes.", openerZh: "买衣服或礼物、问价格尺码。" },
  { id: "travel", labelZh: "旅行", hintEn: "Travel plans, booking, airport and hotel situations.", openerZh: "旅行计划、订票和酒店。" },
  { id: "job_interview", labelZh: "求职面试", hintEn: "A simple job interview about experience and goals.", openerZh: "简单的求职面试。" },
  { id: "doctor", labelZh: "看病", hintEn: "Describing symptoms at a doctor's office or pharmacy.", openerZh: "在诊所或药店描述症状。" },
  { id: "daily", labelZh: "日常作息", hintEn: "Daily routine, habits and plans for the day.", openerZh: "聊聊日常作息和今天的安排。" },
  { id: "hotel", labelZh: "酒店入住", hintEn: "Checking in/out at a hotel and asking about facilities.", openerZh: "酒店入住和询问设施。" },
  { id: "smalltalk", labelZh: "闲聊寒暄", hintEn: "Small talk: weather, weekend, hobbies, movies, food.", openerZh: "聊聊天气、周末、爱好和美食。" },
];

/** Legacy CEFR list (kept for compatibility; levels are now exam-system codes). */
export const LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"];

export type EvalSystem = "ielts" | "cambridge" | "toefl" | "dele" | "siele" | "delf" | "jlpt";
export type Cefr = "A1" | "A2" | "B1" | "B2" | "C1" | "C2";

export interface RubricCriterion {
  key: string;
  labelZh: string;
  descriptorZh: string;
}

export interface TutorContract {
  sentenceWords: [number, number];
  grammarCeiling: string[];
  grammarTargets: string[];
  vocabBand: string;
  pace: string;
  questionStyle: string;
  idiomUse: string;
}

export interface LevelProfile {
  code: string;
  system: EvalSystem;
  cefr: Cefr;
  label: string;
  labelZh: string;
  targetZh: string;
  contract: TutorContract;
  rubric: RubricCriterion[];
  /** pass when the mean of scored criteria >= threshold (pronunciation excluded while null) */
  passRule: { threshold: number; scaleMax: number; step: number };
  nextUp: string;
}

export interface EvalSystemInfo {
  id: EvalSystem;
  lang: LangCode;
  name: string;
  nameZh: string;
  scaleMax: number;
  scaleStep: number;
  passThreshold: number;
  noteZh: string;
  criteria: { key: string; labelZh: string }[];
  levels: string[];
}

/* ------------------------------------------------------------------ */
/* Rubric descriptors (official speaking criteria, summarised in zh)    */
/* ------------------------------------------------------------------ */

function ieltsRubric(band: number): RubricCriterion[] {
  const fc =
    band < 5.5
      ? "能基本连贯地表达简单内容，但需要较多停顿和重复，连接词有限。"
      : band < 6.5
        ? "能连贯表达，有少量重复和犹豫，能用基本连接词组织内容。"
        : band < 7.5
          ? "表达流利连贯，偶尔犹豫，能使用多种连接词和话语标记。"
          : "表达非常流利，几乎不费力，能自然使用话语标记与逻辑连接。";
  const lr =
    band < 5.5
      ? "词汇量有限，能谈论熟悉话题，用词常有重复。"
      : band < 6.5
        ? "词汇足以讨论熟悉与不熟悉话题，能用简单同义改写，偶有用词不当。"
        : band < 7.5
          ? "词汇较丰富，能灵活使用部分习语和搭配，偶有选词错误。"
          : "词汇丰富，能精确使用习语、搭配和语域变化。";
  const gra =
    band < 5.5
      ? "能正确使用基本句型，复杂结构很少，错误较多但不影响理解。"
      : band < 6.5
        ? "混合使用简单与复杂结构，复杂结构有错误但不影响理解。"
        : band < 7.5
          ? "能灵活使用多种复杂结构，多数句子准确，偶有错误。"
          : "能自然灵活使用复杂结构，绝大多数句子准确。";
  return [
    { key: "fluency_coherence", labelZh: "流利与连贯", descriptorZh: fc },
    { key: "lexical_resource", labelZh: "词汇资源", descriptorZh: lr },
    { key: "grammatical_range_accuracy", labelZh: "语法多样性与准确性", descriptorZh: gra },
    { key: "pronunciation", labelZh: "发音", descriptorZh: "文本评估无法独立评分（以会话内重述提示为准）。" },
  ];
}

const CAMBRIDGE_DESC: Record<Cefr, Record<string, string>> = {
  A1: {
    grammar_vocab: "能使用少量基础词汇与最简单的句型。",
    discourse_management: "能用单词或短句回应。",
    interactive_communication: "能进行非常简单的问答。",
  },
  A2: {
    grammar_vocab: "掌握基础词汇与简单句型，错误较多但不影响理解。",
    discourse_management: "能用简单连接词串联短句。",
    interactive_communication: "能进行简单的问答与回应。",
  },
  B1: {
    grammar_vocab: "能使用日常词汇与基本时态，偶有错误。",
    discourse_management: "能有逻辑地组织内容，使用基本连接词。",
    interactive_communication: "能主动发起并维持对话，回应较自然。",
  },
  B2: {
    grammar_vocab: "词汇与语法范围较广，能使用复杂结构，错误不影响交流。",
    discourse_management: "能连贯组织较长内容，使用多种连接手段。",
    interactive_communication: "能积极互动，自然接话、提问与回应。",
  },
  C1: {
    grammar_vocab: "词汇与语法丰富灵活，准确度高。",
    discourse_management: "话语组织清晰流畅，逻辑与衔接自然。",
    interactive_communication: "能自如互动，灵活控制话轮与话题。",
  },
  C2: {
    grammar_vocab: "词汇与语法精确灵活，接近母语者。",
    discourse_management: "话语结构灵活自然，衔接无痕。",
    interactive_communication: "互动近乎母语者，能自如应对各种话轮。",
  },
};

function cambridgeRubric(cefr: Cefr): RubricCriterion[] {
  const d = CAMBRIDGE_DESC[cefr] || CAMBRIDGE_DESC.B1;
  return [
    { key: "grammar_vocab", labelZh: "语法与词汇", descriptorZh: d.grammar_vocab },
    { key: "discourse_management", labelZh: "话语组织", descriptorZh: d.discourse_management },
    { key: "pronunciation", labelZh: "发音", descriptorZh: "文本评估无法独立评分（以会话内重述提示为准）。" },
    { key: "interactive_communication", labelZh: "互动交流", descriptorZh: d.interactive_communication },
  ];
}

const DELE_DESC: Record<Cefr, Record<string, string>> = {
  A1: {
    coherencia: "能用简单词句表达基本意思。",
    fluidez: "能说短句，停顿较多。",
    correccion: "能使用极基础结构，错误较多。",
    alcance: "词汇量很小，仅限生存表达。",
  },
  A2: {
    coherencia: "能用简单连接词组织短句。",
    fluidez: "能以较慢速度进行简短交流。",
    correccion: "能正确使用基本结构，错误常见但不影响理解。",
    alcance: "能谈论日常熟悉话题，词汇有限。",
  },
  B1: {
    coherencia: "能连贯表达，使用常见连接词。",
    fluidez: "能较流畅地完成熟悉话题的交流。",
    correccion: "能使用常见时态，错误明显但不妨碍交流。",
    alcance: "能应对日常与部分工作话题，词汇量约 1500–2500。",
  },
  B2: {
    coherencia: "能清晰连贯地组织内容，使用多种连接手段。",
    fluidez: "能较自然流畅地表达，偶尔停顿。",
    correccion: "语法掌握较好，错误较少且不影响交流。",
    alcance: "能谈论广泛话题，词汇较丰富。",
  },
  C1: {
    coherencia: "话语连贯流畅，结构清晰。",
    fluidez: "表达流利，停顿自然。",
    correccion: "语法准确度高，偶有口误。",
    alcance: "词汇丰富，能灵活表达细微含义。",
  },
  C2: {
    coherencia: "话语组织自然精确，逻辑严密。",
    fluidez: "表达自如流畅，接近母语者。",
    correccion: "语法高度准确，错误极少。",
    alcance: "词汇与表达极其丰富，接近母语者。",
  },
};

function deleRubric(cefr: Cefr): RubricCriterion[] {
  const d = DELE_DESC[cefr] || DELE_DESC.B1;
  return [
    { key: "coherencia", labelZh: "连贯", descriptorZh: d.coherencia },
    { key: "fluidez", labelZh: "流利", descriptorZh: d.fluidez },
    { key: "correccion", labelZh: "正确性", descriptorZh: d.correccion },
    { key: "alcance", labelZh: "语言广度", descriptorZh: d.alcance },
  ];
}

const TOEFL_DESC: Record<Cefr, Record<string, string>> = {
  A1: {
    topic_development: "能给出与话题相关的极简单观点，但几乎没有展开。",
    delivery: "语速慢，停顿多，表达基本可懂。",
    language_use: "能使用基础词汇和简单句型，错误较多。",
  },
  A2: {
    topic_development: "能提出简单观点并给出一个理由或例子。",
    delivery: "表达较慢但基本连贯，需要较多停顿。",
    language_use: "能使用日常词汇和基本句型，错误常见但不影响理解。",
  },
  B1: {
    topic_development: "能围绕熟悉话题说明观点，并给出理由或简单例子。",
    delivery: "表达基本流利，偶有停顿和重复，整体连贯。",
    language_use: "能使用常见时态与连接词，语法错误明显但不妨碍理解。",
  },
  B2: {
    topic_development: "能清晰展开观点，用理由和例子支持，并保持话题连贯。",
    delivery: "表达较流利自然，停顿较少，节奏较稳定。",
    language_use: "能使用较丰富的词汇和复杂结构，少量错误不影响表达。",
  },
  C1: {
    topic_development: "能充分展开话题，逻辑清晰，能举例、对比并总结观点。",
    delivery: "表达流利自然，几乎不费力，能灵活使用话语标记。",
    language_use: "词汇丰富准确，能灵活使用复杂与学术结构，错误很少。",
  },
  C2: {
    topic_development: "能深入、精确地展开话题，论证严密且自然。",
    delivery: "表达接近母语者，流利自如，节奏与重音自然。",
    language_use: "词汇与语法精确灵活，语域与搭配自然准确。",
  },
};

function toeflRubric(cefr: Cefr): RubricCriterion[] {
  const d = TOEFL_DESC[cefr] || TOEFL_DESC.B1;
  return [
    { key: "topic_development", labelZh: "话题展开", descriptorZh: d.topic_development },
    { key: "delivery", labelZh: "表达/流利", descriptorZh: d.delivery },
    { key: "language_use", labelZh: "语言运用", descriptorZh: d.language_use },
  ];
}

function sieleRubric(cefr: Cefr): RubricCriterion[] {
  // SIELE uses the same four analytic speaking criteria as DELE.
  return deleRubric(cefr);
}

const DELF_DESC: Record<Cefr, Record<string, string>> = {
  A1: {
    coherence: "能用简单词句表达基本意思，前后基本可懂。",
    lexical_range: "掌握少量基础词汇，能满足最基本的生存交流。",
    grammar_accuracy: "能使用最简单句型，错误较多但不影响理解。",
    pronunciation: "发音基本可懂，但受母语影响明显，需放慢语速。",
  },
  A2: {
    coherence: "能用简单连接词组织短句，表达基本连贯。",
    lexical_range: "能使用日常词汇谈论熟悉话题，词汇有限。",
    grammar_accuracy: "能正确使用基础时态和句型，错误常见但不妨碍交流。",
    pronunciation: "发音基本清晰，个别音素和语调需改进，不影响理解。",
  },
  B1: {
    coherence: "能连贯地叙述经历和观点，使用常见连接词。",
    lexical_range: "能应对日常与部分工作话题，词汇量约 1500–2500。",
    grammar_accuracy: "能使用常见时态与结构，错误明显但不妨碍交流。",
    pronunciation: "发音较清晰自然，语调基本合理，偶有影响理解的发音。",
  },
  B2: {
    coherence: "能清晰连贯地组织内容，使用多种连接手段和话语标记。",
    lexical_range: "能谈论广泛社会话题，词汇较丰富并尝试同义改写。",
    grammar_accuracy: "语法掌握较好，能使用复杂结构，错误较少。",
    pronunciation: "发音清晰自然，重音与语调较准确，偶有母语影响。",
  },
  C1: {
    coherence: "话语连贯流畅，结构清晰，能自然展开论证。",
    lexical_range: "词汇丰富，能灵活使用习语、搭配与语域变化。",
    grammar_accuracy: "语法准确度高，复杂结构使用自如，偶有口误。",
    pronunciation: "发音自然流畅，重音与语调接近母语者，几乎不影响理解。",
  },
  C2: {
    coherence: "话语组织自然精确，逻辑严密，衔接无痕。",
    lexical_range: "词汇与表达极其丰富，能精确表达细微含义。",
    grammar_accuracy: "语法高度准确，复杂结构灵活自然，错误极少。",
    pronunciation: "发音接近母语者，音段与超音段特征自然准确。",
  },
};

function delfRubric(cefr: Cefr): RubricCriterion[] {
  const d = DELF_DESC[cefr] || DELF_DESC.B1;
  return [
    { key: "coherence", labelZh: "连贯", descriptorZh: d.coherence },
    { key: "lexical_range", labelZh: "词汇广度", descriptorZh: d.lexical_range },
    { key: "grammar_accuracy", labelZh: "语法准确", descriptorZh: d.grammar_accuracy },
    { key: "pronunciation", labelZh: "发音", descriptorZh: d.pronunciation },
  ];
}

const JLPT_DESC: Record<Cefr, Record<string, string>> = {
  A1: {
    fluency_coherence: "能用极短句回应，围绕熟悉话题进行最基本的问答。",
    vocabulary: "掌握 N5 基础词汇，能表达问候、数字、时间与日常物品。",
    grammar: "能使用です／ます基本句型和基础助词。",
    pronunciation: "发音基本可懂，节奏与音调需放慢，个别假名音不清。",
  },
  A2: {
    fluency_coherence: "能用简单句描述日常事物，回答基本连贯但停顿较多。",
    vocabulary: "掌握 N4 日常词汇，能谈论生活、学校与旅行。",
    grammar: "能使用て形、た形及基础条件表达，错误常见但不影响理解。",
    pronunciation: "发音较清晰，促音、长音和声调仍有明显偏差。",
  },
  B1: {
    fluency_coherence: "能连贯地描述经历与观点，能维持熟悉话题的交流。",
    vocabulary: "掌握 N3 词汇，能应对日常生活和社会话题。",
    grammar: "能使用条件形、受身形与引用结构，错误明显但不妨碍交流。",
    pronunciation: "发音较自然，节奏和声调基本合理，偶有影响理解的发音。",
  },
  B2: {
    fluency_coherence: "能较流利地展开观点，逻辑清楚，能使用连接表达。",
    vocabulary: "掌握 N2 词汇，能讨论社会、工作与抽象话题。",
    grammar: "能使用敬语、使役受身及复杂从句，错误较少。",
    pronunciation: "发音清晰自然，声调与节奏较准确，接近自然交流。",
  },
  C1: {
    fluency_coherence: "能流利自如地表达抽象观点，论证连贯，互动自然。",
    vocabulary: "掌握 N1 高级词汇，能精确使用近义表达和语域变化。",
    grammar: "能灵活使用高级敬语、书面语结构与委婉表达，准确度高。",
    pronunciation: "发音自然流畅，声调、停顿与重音接近母语者。",
  },
  C2: {
    fluency_coherence: "能自如地就广泛话题进行接近母语者的连贯表达。",
    vocabulary: "词汇与表达极其丰富，能精确使用低级频与习惯表达。",
    grammar: "能自然灵活使用各种高级结构与语域变化，准确度极高。",
    pronunciation: "发音接近母语者，声调、节奏与重音自然准确。",
  },
};

function jlptRubric(cefr: Cefr): RubricCriterion[] {
  const d = JLPT_DESC[cefr] || JLPT_DESC.B1;
  return [
    { key: "fluency_coherence", labelZh: "流利与连贯", descriptorZh: d.fluency_coherence },
    { key: "vocabulary", labelZh: "词汇", descriptorZh: d.vocabulary },
    { key: "grammar", labelZh: "语法", descriptorZh: d.grammar },
    { key: "pronunciation", labelZh: "发音", descriptorZh: d.pronunciation },
  ];
}

/* ------------------------------------------------------------------ */
/* System catalogue + level profiles                                   */
/* ------------------------------------------------------------------ */

export const EVAL_SYSTEMS: Record<EvalSystem, EvalSystemInfo> = {
  ielts: {
    id: "ielts",
    lang: "en",
    name: "IELTS",
    nameZh: "雅思口语",
    scaleMax: 9,
    scaleStep: 0.5,
    passThreshold: 6.5,
    noteZh: "按雅思口语四项官方标准（流利与连贯 / 词汇资源 / 语法多样性与准确性 / 发音）模拟评分，各 1–9 分、0.5 步长；总分为四项均值（发音未独立评分时取其余三项均值）。",
    criteria: [
      { key: "fluency_coherence", labelZh: "流利与连贯" },
      { key: "lexical_resource", labelZh: "词汇资源" },
      { key: "grammatical_range_accuracy", labelZh: "语法多样性与准确性" },
      { key: "pronunciation", labelZh: "发音" },
    ],
    levels: ["ielts-4.5", "ielts-5.0", "ielts-5.5", "ielts-6.0", "ielts-6.5", "ielts-7.0", "ielts-7.5", "ielts-8.0"],
  },
  cambridge: {
    id: "cambridge",
    lang: "en",
    name: "Cambridge",
    nameZh: "剑桥英语",
    scaleMax: 5,
    scaleStep: 0.5,
    passThreshold: 3,
    noteZh: "按剑桥口语四项标准（语法与词汇 / 话语组织 / 发音 / 互动交流）模拟评分，各 0–5 档，3 档 = 达到该级别；总分为各项均值。",
    criteria: [
      { key: "grammar_vocab", labelZh: "语法与词汇" },
      { key: "discourse_management", labelZh: "话语组织" },
      { key: "pronunciation", labelZh: "发音" },
      { key: "interactive_communication", labelZh: "互动交流" },
    ],
    levels: ["cambridge-a2", "cambridge-b1", "cambridge-b2", "cambridge-c1", "cambridge-c2"],
  },
  dele: {
    id: "dele",
    lang: "es",
    name: "DELE",
    nameZh: "西班牙语 DELE",
    scaleMax: 3,
    scaleStep: 0.25,
    passThreshold: 2,
    noteZh: "按 DELE 口语分析量表四项（连贯 / 流利 / 正确性 / 语言广度）模拟评分，各 0–3 分，2 分 = 达到该级别；总分为四项均值（近似官方分析量表 60% 部分）。",
    criteria: [
      { key: "coherencia", labelZh: "连贯" },
      { key: "fluidez", labelZh: "流利" },
      { key: "correccion", labelZh: "正确性" },
      { key: "alcance", labelZh: "语言广度" },
    ],
    levels: ["dele-a1", "dele-a2", "dele-b1", "dele-b2", "dele-c1", "dele-c2"],
  },
  toefl: {
    id: "toefl",
    lang: "en",
    name: "TOEFL iBT",
    nameZh: "托福 iBT 口语",
    scaleMax: 30,
    scaleStep: 1,
    passThreshold: 20,
    noteZh: "按托福 iBT 口语三项官方维度（话题展开 / 表达与流利 / 语言运用）模拟评分，总分 0–30 分、1 分步长；20 分为常见目标参考线（示意）。",
    criteria: [
      { key: "topic_development", labelZh: "话题展开" },
      { key: "delivery", labelZh: "表达/流利" },
      { key: "language_use", labelZh: "语言运用" },
    ],
    levels: ["toefl-14", "toefl-17", "toefl-20", "toefl-24", "toefl-27"],
  },
  siele: {
    id: "siele",
    lang: "es",
    name: "SIELE",
    nameZh: "西班牙语 SIELE",
    scaleMax: 250,
    scaleStep: 1,
    passThreshold: 125,
    noteZh: "按 SIELE 口语四项（连贯 / 流利 / 正确性 / 语言广度）模拟评分，各技能 0–250 分、1 分步长；SIELE 本身没有官方及格线，125 分仅为教学参考线（示意）。",
    criteria: [
      { key: "coherencia", labelZh: "连贯" },
      { key: "fluidez", labelZh: "流利" },
      { key: "correccion", labelZh: "正确性" },
      { key: "alcance", labelZh: "语言广度" },
    ],
    levels: ["siele-a1", "siele-a2", "siele-b1", "siele-b2", "siele-c1"],
  },
  delf: {
    id: "delf",
    lang: "fr",
    name: "DELF/DALF",
    nameZh: "法语 DELF/DALF",
    scaleMax: 25,
    scaleStep: 0.5,
    passThreshold: 12.5,
    noteZh: "按 DELF/DALF 口语四项（连贯 / 词汇广度 / 语法准确 / 发音）模拟评分，满分 25 分、0.5 步长；12.5 分为 50% 通过线（DELF 与 DALF 使用同一量表）。",
    criteria: [
      { key: "coherence", labelZh: "连贯" },
      { key: "lexical_range", labelZh: "词汇广度" },
      { key: "grammar_accuracy", labelZh: "语法准确" },
      { key: "pronunciation", labelZh: "发音" },
    ],
    levels: ["delf-a1", "delf-a2", "delf-b1", "delf-b2", "dalf-c1", "dalf-c2"],
  },
  jlpt: {
    id: "jlpt",
    lang: "ja",
    name: "JLPT Speaking Readiness",
    nameZh: "日语 JLPT 口语准备度",
    scaleMax: 5,
    scaleStep: 0.5,
    passThreshold: 3,
    noteZh: "JLPT 官方没有口语考试；本体系是按 JLPT 各等级（N5–N1）词汇/语法范围模拟的口语准备度评估，0–5 分、0.5 步长，3 分 = 达到该等级口语准备度（示意）。",
    criteria: [
      { key: "fluency_coherence", labelZh: "流利与连贯" },
      { key: "vocabulary", labelZh: "词汇" },
      { key: "grammar", labelZh: "语法" },
      { key: "pronunciation", labelZh: "发音" },
    ],
    levels: ["jlpt-n5", "jlpt-n4", "jlpt-n3", "jlpt-n2", "jlpt-n1"],
  },
};

export function systemsForLang(lang: LangCode): EvalSystem[] {
  switch (lang) {
    case "es":
      return ["dele", "siele"];
    case "fr":
      return ["delf"];
    case "ja":
      return ["jlpt"];
    case "en":
    default:
      return ["ielts", "cambridge", "toefl"];
  }
}

export function levelsForLang(lang: LangCode): string[] {
  return systemsForLang(lang).flatMap((s) => EVAL_SYSTEMS[s].levels);
}

interface ProfileSeed {
  code: string;
  system: EvalSystem;
  cefr: Cefr;
  label: string;
  labelZh: string;
  targetZh: string;
  contract: TutorContract;
  nextUp: string;
}

const S = (min: number, max: number): [number, number] => [min, max];

const SEEDS: ProfileSeed[] = [
  /* ---------------- IELTS ---------------- */
  {
    code: "ielts-4.5", system: "ielts", cefr: "B1", label: "IELTS 4.5", labelZh: "IELTS 4.5（B1）",
    targetZh: "能用简单句谈论熟悉话题，基本维持对话。",
    contract: {
      sentenceWords: S(5, 10),
      grammarCeiling: ["present simple", "past simple (regular + common irregular)", "be going to / will", "can / like + verb-ing"],
      grammarTargets: ["present simple", "past simple", "basic wh- questions"],
      vocabBand: "top 800 everyday words", pace: "slow, clear, short pauses",
      questionStyle: "yes/no questions and simple wh- questions", idiomUse: "none",
    },
    nextUp: "ielts-5.0",
  },
  {
    code: "ielts-5.0", system: "ielts", cefr: "B1", label: "IELTS 5.0", labelZh: "IELTS 5.0（B1）",
    targetZh: "能连贯地谈论熟悉话题，使用基本时态，偶有停顿。",
    contract: {
      sentenceWords: S(5, 11),
      grammarCeiling: ["present simple / continuous", "past simple", "present perfect (basic)", "will / going to", "first conditional"],
      grammarTargets: ["past simple", "present perfect", "because / so"],
      vocabBand: "top 1000 everyday words", pace: "slow to calm, clear pauses",
      questionStyle: "simple wh- questions about daily life", idiomUse: "none",
    },
    nextUp: "ielts-5.5",
  },
  {
    code: "ielts-5.5", system: "ielts", cefr: "B2", label: "IELTS 5.5", labelZh: "IELTS 5.5（B2−）",
    targetZh: "能较连贯地表达观点，使用一些复杂句，词汇基本够用。",
    contract: {
      sentenceWords: S(6, 14),
      grammarCeiling: ["past continuous", "present perfect continuous (basic)", "first & second conditional", "basic passive", "simple relative clauses"],
      grammarTargets: ["present perfect", "second conditional", "relative clauses (who/which/that)"],
      vocabBand: "top 1500–2000 words incl. everyday topics", pace: "calm, natural rhythm",
      questionStyle: "open questions about experiences and opinions", idiomUse: "very common phrases only (a lot of, look forward to)",
    },
    nextUp: "ielts-6.0",
  },
  {
    code: "ielts-6.0", system: "ielts", cefr: "B2", label: "IELTS 6.0", labelZh: "IELTS 6.0（B2）",
    targetZh: "能连贯地讨论熟悉与不熟悉话题，使用多种结构但偶有错误。",
    contract: {
      sentenceWords: S(7, 15),
      grammarCeiling: ["all common tenses", "first & second conditional", "passive voice", "relative clauses", "basic reported speech"],
      grammarTargets: ["second conditional", "passive voice", "connectors (although / however / while)"],
      vocabBand: "top 2500 words incl. topic vocabulary", pace: "natural pace",
      questionStyle: "opinion + reason questions, simple comparisons", idiomUse: "occasional common phrasal verbs",
    },
    nextUp: "ielts-6.5",
  },
  {
    code: "ielts-6.5", system: "ielts", cefr: "B2", label: "IELTS 6.5", labelZh: "IELTS 6.5（B2+）",
    targetZh: "能较流利地表达观点并展开论证，偶有用词或语法错误但不影响理解。",
    contract: {
      sentenceWords: S(8, 18),
      grammarCeiling: ["relative clauses", "conditionals (1st/2nd)", "passive", "present perfect / past perfect", "present subjunctive where natural", "modals for speculation"],
      grammarTargets: ["present perfect continuous", "second/third conditional", "passive + relative clauses"],
      vocabBand: "top 3000–4000 words incl. topic vocabulary and collocations", pace: "natural pace with natural linking",
      questionStyle: "opinion + why, compare/contrast, simple hypotheticals", idiomUse: "some common idioms and phrasal verbs",
    },
    nextUp: "ielts-7.0",
  },
  {
    code: "ielts-7.0", system: "ielts", cefr: "C1", label: "IELTS 7.0", labelZh: "IELTS 7.0（C1）",
    targetZh: "能流利灵活地表达，使用较丰富的词汇与复杂结构，偶尔出错。",
    contract: {
      sentenceWords: S(9, 20),
      grammarCeiling: ["all conditionals incl. third/mixed", "passive + perfect", "participle clauses", "inversion (basic)", "past subjunctive / unreal past", "hedging language"],
      grammarTargets: ["third conditional", "participle clauses", "hedging & speculation modals"],
      vocabBand: "5000 words incl. less common topic lexis", pace: "full natural pace",
      questionStyle: "abstract and hypothetical questions, evaluative questions", idiomUse: "natural idiomatic expressions",
    },
    nextUp: "ielts-7.5",
  },
  {
    code: "ielts-7.5", system: "ielts", cefr: "C1", label: "IELTS 7.5", labelZh: "IELTS 7.5（C1+）",
    targetZh: "表达流利自然，词汇丰富，复杂结构使用自如，错误很少。",
    contract: {
      sentenceWords: S(10, 21),
      grammarCeiling: ["full range incl. inversion, cleft sentences, participle clauses, subjunctive", "nuanced modality", "ellipsis for natural flow"],
      grammarTargets: ["cleft sentences", "inversion for emphasis", "nuanced modality"],
      vocabBand: "5000+ words incl. idiomatic collocations", pace: "full natural pace with natural stress",
      questionStyle: "abstract, hypothetical, argumentative questions", idiomUse: "frequent natural idioms and collocations",
    },
    nextUp: "ielts-8.0",
  },
  {
    code: "ielts-8.0", system: "ielts", cefr: "C2", label: "IELTS 8.0", labelZh: "IELTS 8.0（C2）",
    targetZh: "能像熟练使用者一样自如表达，词汇精确，结构灵活，错误极少。",
    contract: {
      sentenceWords: S(10, 22),
      grammarCeiling: ["full native-like range: inversion, cleft, subjunctive, mixed conditionals, ellipsis, discourse markers"],
      grammarTargets: ["register shifts", "rhetorical structures", "precise nuance"],
      vocabBand: "8000+ words incl. idiomatic and low-frequency lexis", pace: "native pace, natural rhythm",
      questionStyle: "nuanced, abstract, persuasive questions", idiomUse: "idiomatic and culturally natural",
    },
    nextUp: "ielts-8.0",
  },

  /* ---------------- Cambridge ---------------- */
  {
    code: "cambridge-a2", system: "cambridge", cefr: "A2", label: "Cambridge A2 Key", labelZh: "剑桥 A2 Key（A2）",
    targetZh: "能进行简单、直接的日常交流，使用基础词汇与句型。",
    contract: {
      sentenceWords: S(5, 10),
      grammarCeiling: ["present simple / continuous", "past simple (common verbs)", "going to / will", "can / must", "basic prepositions"],
      grammarTargets: ["present simple", "past simple", "can / want to"],
      vocabBand: "top 800 everyday words", pace: "slow, very clear",
      questionStyle: "yes/no + simple wh- questions", idiomUse: "none",
    },
    nextUp: "cambridge-b1",
  },
  {
    code: "cambridge-b1", system: "cambridge", cefr: "B1", label: "Cambridge B1 Preliminary", labelZh: "剑桥 B1 Preliminary（B1）",
    targetZh: "能应对日常熟悉话题，连贯地表达简单观点。",
    contract: {
      sentenceWords: S(6, 14),
      grammarCeiling: ["present perfect", "past simple / continuous", "will / going to", "first conditional", "basic passive", "common connectors"],
      grammarTargets: ["present perfect", "first conditional", "because / so / but"],
      vocabBand: "top 1500 words incl. daily topics", pace: "calm and clear",
      questionStyle: "open questions about daily life and opinions", idiomUse: "very common phrases only",
    },
    nextUp: "cambridge-b2",
  },
  {
    code: "cambridge-b2", system: "cambridge", cefr: "B2", label: "Cambridge B2 First", labelZh: "剑桥 B2 First（B2）",
    targetZh: "能清晰、详细地表达观点，使用复杂结构并保持互动。",
    contract: {
      sentenceWords: S(8, 18),
      grammarCeiling: ["conditionals (1st/2nd/3rd)", "passive", "relative clauses", "present perfect continuous", "reported speech", "modals of speculation"],
      grammarTargets: ["second conditional", "passive + relative clauses", "linkers (although / however / in addition)"],
      vocabBand: "top 3000–4000 words incl. topic lexis", pace: "natural pace",
      questionStyle: "opinion + why, compare/contrast, hypotheticals", idiomUse: "some common idioms and phrasal verbs",
    },
    nextUp: "cambridge-c1",
  },
  {
    code: "cambridge-c1", system: "cambridge", cefr: "C1", label: "Cambridge C1 Advanced", labelZh: "剑桥 C1 Advanced（C1）",
    targetZh: "能流利、灵活地表达，使用丰富词汇与复杂结构进行论证。",
    contract: {
      sentenceWords: S(10, 21),
      grammarCeiling: ["all conditionals incl. mixed", "inversion", "cleft sentences", "participle clauses", "subjunctive", "hedging"],
      grammarTargets: ["inversion", "participle clauses", "nuanced hedging"],
      vocabBand: "5000 words incl. less common lexis and collocations", pace: "full natural pace",
      questionStyle: "abstract, evaluative and hypothetical questions", idiomUse: "natural idiomatic expressions",
    },
    nextUp: "cambridge-c2",
  },
  {
    code: "cambridge-c2", system: "cambridge", cefr: "C2", label: "Cambridge C2 Proficiency", labelZh: "剑桥 C2 Proficiency（C2）",
    targetZh: "接近母语者，能精确、灵活地表达细微含义。",
    contract: {
      sentenceWords: S(10, 22),
      grammarCeiling: ["full native-like range incl. ellipsis, inversion, cleft, subjunctive, discourse markers"],
      grammarTargets: ["register shifts", "rhetorical structures", "precision and nuance"],
      vocabBand: "8000+ words incl. idiomatic and low-frequency lexis", pace: "native pace",
      questionStyle: "nuanced, abstract, persuasive questions", idiomUse: "idiomatic and culturally natural",
    },
    nextUp: "cambridge-c2",
  },

  /* ---------------- DELE ---------------- */
  {
    code: "dele-a1", system: "dele", cefr: "A1", label: "DELE A1", labelZh: "DELE A1",
    targetZh: "能使用简单词句进行最基本的日常交流。",
    contract: {
      sentenceWords: S(4, 8),
      grammarCeiling: ["presente de indicativo (regulares + ser/estar/hay/tener)", "preguntas básicas", "artículos y género/número"],
      grammarTargets: ["presente de indicativo", "ser / estar / hay", "preguntas básicas"],
      vocabBand: "top 400 words (saludos, familia, números, comida)", pace: "very slow, clear",
      questionStyle: "yes/no and simple wh- questions", idiomUse: "none",
    },
    nextUp: "dele-a2",
  },
  {
    code: "dele-a2", system: "dele", cefr: "A2", label: "DELE A2", labelZh: "DELE A2",
    targetZh: "能进行简短的日常交流，描述熟悉的事物和经历。",
    contract: {
      sentenceWords: S(5, 10),
      grammarCeiling: ["presente", "pretérito perfecto / indefinido (básico)", "ir a + infinitivo", "gustar / querer / poder", "conectores básicos (y, pero, porque)"],
      grammarTargets: ["pretérito indefinido", "ir a + infinitivo", "porque / pero"],
      vocabBand: "top 800 words (rutina, ciudad, compras, viajes)", pace: "slow, clear",
      questionStyle: "simple wh- questions about daily life", idiomUse: "none",
    },
    nextUp: "dele-b1",
  },
  {
    code: "dele-b1", system: "dele", cefr: "B1", label: "DELE B1", labelZh: "DELE B1",
    targetZh: "能应对日常与旅行场景，连贯地描述经历并表达简单观点。",
    contract: {
      sentenceWords: S(6, 14),
      grammarCeiling: ["pretérito indefinido / imperfecto", "condicional simple", "subjuntivo presente (introducción)", "conectores (además, sin embargo, entonces)"],
      grammarTargets: ["pretérito imperfecto", "condicional simple", "subjuntivo presente (quiero que…)"],
      vocabBand: "1500–2500 words incl. daily & work topics", pace: "calm, natural rhythm",
      questionStyle: "open questions about experiences and opinions", idiomUse: "very common expressions only",
    },
    nextUp: "dele-b2",
  },
  {
    code: "dele-b2", system: "dele", cefr: "B2", label: "DELE B2", labelZh: "DELE B2",
    targetZh: "能清晰、详细地表达观点，使用虚拟式与复杂结构进行讨论。",
    contract: {
      sentenceWords: S(8, 18),
      grammarCeiling: ["subjuntivo presente e imperfecto", "condicional simple / compuesto", "estilo indirecto", "oraciones de relativo", "pasiva"],
      grammarTargets: ["subjuntivo presente", "condicional", "conectores (aunque, ya que, por lo tanto)"],
      vocabBand: "3000–4000 words incl. social and abstract topics", pace: "natural pace",
      questionStyle: "opinion + why, compare/contrast, hypotheticals", idiomUse: "some common idioms and periphrasis",
    },
    nextUp: "dele-c1",
  },
  {
    code: "dele-c1", system: "dele", cefr: "C1", label: "DELE C1", labelZh: "DELE C1",
    targetZh: "能流利、自如地表达，使用丰富的虚拟式结构与习语进行论证。",
    contract: {
      sentenceWords: S(10, 21),
      grammarCeiling: ["subjuntivo imperfecto / pluscuamperfecto", "perífrasis verbales", "inversión", "oraciones de relativo con preposición", "matizadores"],
      grammarTargets: ["subjuntivo imperfecto", "perífrasis", "matizadores y conectores avanzados"],
      vocabBand: "5000 words incl. idiomatic expressions", pace: "full natural pace",
      questionStyle: "abstract, evaluative and hypothetical questions", idiomUse: "natural idiomatic expressions",
    },
    nextUp: "dele-c2",
  },
  {
    code: "dele-c2", system: "dele", cefr: "C2", label: "DELE C2", labelZh: "DELE C2",
    targetZh: "接近母语者，能精确、灵活地表达细微含义与语域变化。",
    contract: {
      sentenceWords: S(10, 22),
      grammarCeiling: ["full native-like range: subjuntivo, perífrasis, inversión, elipsis, marcadores discursivos"],
      grammarTargets: ["register shifts", "precision and nuance", "idiomatic naturalness"],
      vocabBand: "8000+ words incl. idiomatic and low-frequency lexis", pace: "native pace",
      questionStyle: "nuanced, abstract, persuasive questions", idiomUse: "idiomatic and culturally natural",
    },
    nextUp: "dele-c2",
  },

  /* ---------------- TOEFL iBT ---------------- */
  {
    code: "toefl-14", system: "toefl", cefr: "A2", label: "TOEFL iBT 14", labelZh: "托福 iBT 14（A2）",
    targetZh: "能在熟悉话题上给出简单回答，表达基础观点但展开有限。",
    contract: {
      sentenceWords: S(5, 11),
      grammarCeiling: ["present simple / continuous", "past simple", "will / going to", "can / must", "basic comparatives"],
      grammarTargets: ["present simple", "past simple", "because / so"],
      vocabBand: "top 800–1000 everyday words", pace: "slow, clear, with pauses",
      questionStyle: "simple yes/no and wh- questions about familiar topics", idiomUse: "none",
    },
    nextUp: "toefl-17",
  },
  {
    code: "toefl-17", system: "toefl", cefr: "B1", label: "TOEFL iBT 17", labelZh: "托福 iBT 17（B1）",
    targetZh: "能就熟悉话题说明观点并给出简单理由，表达基本连贯。",
    contract: {
      sentenceWords: S(6, 14),
      grammarCeiling: ["present perfect (basic)", "first conditional", "simple passive", "common modals", "basic relative clauses"],
      grammarTargets: ["present perfect", "first conditional", "connectors (because / so / but)"],
      vocabBand: "top 1500–2000 words incl. everyday topics", pace: "calm, clear",
      questionStyle: "open questions about experiences and opinions", idiomUse: "very common phrases only",
    },
    nextUp: "toefl-20",
  },
  {
    code: "toefl-20", system: "toefl", cefr: "B2", label: "TOEFL iBT 20", labelZh: "托福 iBT 20（B2）",
    targetZh: "能清晰展开观点，用理由和例子支持，语言使用较准确。",
    contract: {
      sentenceWords: S(7, 16),
      grammarCeiling: ["all common tenses", "second conditional", "passive voice", "relative clauses", "basic reported speech"],
      grammarTargets: ["second conditional", "passive voice", "relative clauses", "discourse connectors"],
      vocabBand: "top 2500–3500 words incl. topic vocabulary", pace: "natural pace",
      questionStyle: "TOEFL-style: state a preference, then explain with reasons and examples", idiomUse: "occasional common phrasal verbs",
    },
    nextUp: "toefl-24",
  },
  {
    code: "toefl-24", system: "toefl", cefr: "B2", label: "TOEFL iBT 24", labelZh: "托福 iBT 24（B2+）",
    targetZh: "能就校园或学术话题有条理地展开论述，使用较复杂的语言结构。",
    contract: {
      sentenceWords: S(8, 18),
      grammarCeiling: ["conditionals (1st/2nd/3rd)", "passive + perfect", "basic participle clauses", "hedging language", "reported speech"],
      grammarTargets: ["third conditional", "passive + relative clauses", "linking and contrast markers"],
      vocabBand: "top 4000–5000 words incl. academic topic lexis", pace: "natural pace with linking",
      questionStyle: "campus/academic scenarios, compare/contrast and hypothetical questions", idiomUse: "some common idioms and academic collocations",
    },
    nextUp: "toefl-27",
  },
  {
    code: "toefl-27", system: "toefl", cefr: "C1", label: "TOEFL iBT 27", labelZh: "托福 iBT 27（C1）",
    targetZh: "能充分、流利地展开抽象或学术话题，语言运用丰富准确。",
    contract: {
      sentenceWords: S(9, 20),
      grammarCeiling: ["all conditionals incl. mixed", "inversion", "cleft sentences", "participle clauses", "subjunctive", "nuanced modality"],
      grammarTargets: ["inversion", "cleft sentences", "nuanced hedging and speculation"],
      vocabBand: "5000+ words incl. academic and less common topic lexis", pace: "full natural pace",
      questionStyle: "abstract academic lecture-style prompts and synthesising ideas", idiomUse: "natural idiomatic and academic collocations",
    },
    nextUp: "toefl-27",
  },

  /* ---------------- SIELE ---------------- */
  {
    code: "siele-a1", system: "siele", cefr: "A1", label: "SIELE A1", labelZh: "SIELE A1（A1）",
    targetZh: "能使用简单词句进行最基本的日常交流。",
    contract: {
      sentenceWords: S(4, 8),
      grammarCeiling: ["presente de indicativo (regulares + ser/estar/hay/tener)", "preguntas básicas", "artículos y género/número"],
      grammarTargets: ["presente de indicativo", "ser / estar / hay", "preguntas básicas"],
      vocabBand: "top 400 words (saludos, familia, números, comida)", pace: "very slow, clear",
      questionStyle: "yes/no and simple wh- questions", idiomUse: "none",
    },
    nextUp: "siele-a2",
  },
  {
    code: "siele-a2", system: "siele", cefr: "A2", label: "SIELE A2", labelZh: "SIELE A2（A2）",
    targetZh: "能进行简短的日常交流，描述熟悉的事物和经历。",
    contract: {
      sentenceWords: S(5, 10),
      grammarCeiling: ["presente", "pretérito perfecto / indefinido (básico)", "ir a + infinitivo", "gustar / querer / poder", "conectores básicos (y, pero, porque)"],
      grammarTargets: ["pretérito indefinido", "ir a + infinitivo", "porque / pero"],
      vocabBand: "top 800 words (rutina, ciudad, compras, viajes)", pace: "slow, clear",
      questionStyle: "simple wh- questions about daily life", idiomUse: "none",
    },
    nextUp: "siele-b1",
  },
  {
    code: "siele-b1", system: "siele", cefr: "B1", label: "SIELE B1", labelZh: "SIELE B1（B1）",
    targetZh: "能应对日常与旅行场景，连贯地描述经历并表达简单观点。",
    contract: {
      sentenceWords: S(6, 14),
      grammarCeiling: ["pretérito indefinido / imperfecto", "condicional simple", "subjuntivo presente (introducción)", "conectores (además, sin embargo, entonces)"],
      grammarTargets: ["pretérito imperfecto", "condicional simple", "subjuntivo presente (quiero que…)"],
      vocabBand: "1500–2500 words incl. daily & work topics", pace: "calm, natural rhythm",
      questionStyle: "open questions about experiences and opinions", idiomUse: "very common expressions only",
    },
    nextUp: "siele-b2",
  },
  {
    code: "siele-b2", system: "siele", cefr: "B2", label: "SIELE B2", labelZh: "SIELE B2（B2）",
    targetZh: "能清晰、详细地表达观点，使用虚拟式与复杂结构进行讨论。",
    contract: {
      sentenceWords: S(8, 18),
      grammarCeiling: ["subjuntivo presente e imperfecto", "condicional simple / compuesto", "estilo indirecto", "oraciones de relativo", "pasiva"],
      grammarTargets: ["subjuntivo presente", "condicional", "conectores (aunque, ya que, por lo tanto)"],
      vocabBand: "3000–4000 words incl. social and abstract topics", pace: "natural pace",
      questionStyle: "opinion + why, compare/contrast, hypotheticals", idiomUse: "some common idioms and periphrasis",
    },
    nextUp: "siele-c1",
  },
  {
    code: "siele-c1", system: "siele", cefr: "C1", label: "SIELE C1", labelZh: "SIELE C1（C1）",
    targetZh: "能流利、自如地表达，使用丰富的虚拟式结构与习语进行论证。",
    contract: {
      sentenceWords: S(10, 21),
      grammarCeiling: ["subjuntivo imperfecto / pluscuamperfecto", "perífrasis verbales", "inversión", "oraciones de relativo con preposición", "matizadores"],
      grammarTargets: ["subjuntivo imperfecto", "perífrasis", "matizadores y conectores avanzados"],
      vocabBand: "5000 words incl. idiomatic expressions", pace: "full natural pace",
      questionStyle: "abstract, evaluative and hypothetical questions", idiomUse: "natural idiomatic expressions",
    },
    nextUp: "siele-c1",
  },

  /* ---------------- DELF / DALF ---------------- */
  {
    code: "delf-a1", system: "delf", cefr: "A1", label: "DELF A1", labelZh: "DELF A1（A1）",
    targetZh: "能在 DELF A1 个人陈述与简单互动中，用基础词句完成最基本的日常交流。",
    contract: {
      sentenceWords: S(4, 8),
      grammarCeiling: ["présent de l'indicatif (être, avoir, aller, faire + verbes en -er)", "articles définis / indéfinis", "genre et nombre", "questions simples"],
      grammarTargets: ["présent de l'indicatif", "être / avoir", "questions simples"],
      vocabBand: "top 400 words (salutations, famille, nombres, nourriture)", pace: "very slow, clear",
      questionStyle: "yes/no and simple wh- questions", idiomUse: "none",
    },
    nextUp: "delf-a2",
  },
  {
    code: "delf-a2", system: "delf", cefr: "A2", label: "DELF A2", labelZh: "DELF A2（A2）",
    targetZh: "能在 DELF A2 个人陈述与互动中，简短描述熟悉的事物和经历。",
    contract: {
      sentenceWords: S(5, 10),
      grammarCeiling: ["présent", "passé composé (básico)", "futur proche (aller + infinitif)", "verbes modaux (vouloir, pouvoir, devoir)", "connecteurs básicos (et, mais, parce que)"],
      grammarTargets: ["passé composé", "futur proche", "parce que / mais"],
      vocabBand: "top 800 words (routine, ville, achats, voyages)", pace: "slow, clear",
      questionStyle: "simple wh- questions about daily life", idiomUse: "none",
    },
    nextUp: "delf-b1",
  },
  {
    code: "delf-b1", system: "delf", cefr: "B1", label: "DELF B1", labelZh: "DELF B1（B1）",
    targetZh: "能在 DELF B1 个人陈述与互动中，连贯描述经历并表达简单观点。",
    contract: {
      sentenceWords: S(6, 14),
      grammarCeiling: ["passé composé / imparfait", "futur simple", "conditionnel présent (introduction)", "subjonctif présent (introduction)", "pronoms compléments"],
      grammarTargets: ["imparfait", "conditionnel présent", "subjonctif présent (je veux que…)"],
      vocabBand: "1500–2500 words incl. daily & work topics", pace: "calm, natural rhythm",
      questionStyle: "open questions about experiences and opinions", idiomUse: "very common expressions only",
    },
    nextUp: "delf-b2",
  },
  {
    code: "delf-b2", system: "delf", cefr: "B2", label: "DELF B2", labelZh: "DELF B2（B2）",
    targetZh: "能在 DELF B2 个人陈述与互动中，清晰、详细地展开观点并回应对方。",
    contract: {
      sentenceWords: S(8, 18),
      grammarCeiling: ["subjonctif présent / imparfait (básico)", "conditionnel présent / passé", "discours indirect", "phrases relatives", "voix passive"],
      grammarTargets: ["subjonctif présent", "conditionnel", "connecteurs (cependant, bien que, donc)"],
      vocabBand: "3000–4000 words incl. social and abstract topics", pace: "natural pace",
      questionStyle: "opinion + why, compare/contrast, hypotheticals", idiomUse: "some common idioms and expressions",
    },
    nextUp: "dalf-c1",
  },
  {
    code: "dalf-c1", system: "delf", cefr: "C1", label: "DALF C1", labelZh: "DALF C1（C1）",
    targetZh: "能在 DALF C1 个人陈述与互动中，流利、灵活地就抽象话题展开论证。",
    contract: {
      sentenceWords: S(10, 21),
      grammarCeiling: ["subjonctif imparfait / plus-que-parfait", "conditionnel passé", "inversion", "phrases participiales", "modalisateurs"],
      grammarTargets: ["subjonctif", "inversion", "modalisateurs et connecteurs avancés"],
      vocabBand: "5000 words incl. idiomatic expressions", pace: "full natural pace",
      questionStyle: "abstract, evaluative and hypothetical questions", idiomUse: "natural idiomatic expressions",
    },
    nextUp: "dalf-c2",
  },
  {
    code: "dalf-c2", system: "delf", cefr: "C2", label: "DALF C2", labelZh: "DALF C2（C2）",
    targetZh: "能在 DALF C2 个人陈述与辩论中，精确、自如地表达细微含义与语域变化。",
    contract: {
      sentenceWords: S(10, 22),
      grammarCeiling: ["full native-like range: subjonctif, inversion, phrases participiales, ellipse, marqueurs discursifs"],
      grammarTargets: ["register shifts", "precision and nuance", "idiomatic naturalness"],
      vocabBand: "8000+ words incl. idiomatic and low-frequency lexis", pace: "native pace",
      questionStyle: "nuanced, abstract, persuasive questions", idiomUse: "idiomatic and culturally natural",
    },
    nextUp: "dalf-c2",
  },

  /* ---------------- JLPT speaking readiness ---------------- */
  {
    code: "jlpt-n5", system: "jlpt", cefr: "A1", label: "JLPT N5", labelZh: "JLPT N5（A1）· 口语准备度",
    targetZh: "（JLPT N5 口语准备度）能在基本日常场景中用简短表达回应和提问。",
    contract: {
      sentenceWords: S(3, 8),
      grammarCeiling: ["です／ます基本句型", "名词句（AはBです）", "基本助词（は・が・を・に・で）", "动词ます形", "形容词基本形"],
      grammarTargets: ["です／ます", "基本助词", "动词ます形"],
      vocabBand: "N5 约 800 词（问候、数字、时间、日常物品）", pace: "very slow, clear, short pauses",
      questionStyle: "yes/no 和简单疑问词问题（何・どこ・いつ）", idiomUse: "none",
    },
    nextUp: "jlpt-n4",
  },
  {
    code: "jlpt-n4", system: "jlpt", cefr: "A2", label: "JLPT N4", labelZh: "JLPT N4（A2）· 口语准备度",
    targetZh: "（JLPT N4 口语准备度）能用简单句描述日常生活，并进行基本问答。",
    contract: {
      sentenceWords: S(4, 10),
      grammarCeiling: ["普通形（简体）", "て形・た形", "可能形・意向形（基础）", "条件形（ば・たら 基础）", "基本接续（けど・から・ので）"],
      grammarTargets: ["て形", "た形", "から／ので"],
      vocabBand: "N4 约 1500 词（日常、学校、旅行）", pace: "slow, clear",
      questionStyle: "simple wh- questions about daily life", idiomUse: "none",
    },
    nextUp: "jlpt-n3",
  },
  {
    code: "jlpt-n3", system: "jlpt", cefr: "B1", label: "JLPT N3", labelZh: "JLPT N3（B1）· 口语准备度",
    targetZh: "（JLPT N3 口语准备度）能围绕熟悉话题连贯描述经历并表达简单观点。",
    contract: {
      sentenceWords: S(5, 13),
      grammarCeiling: ["受身形・使役形", "条件形（ば・たら・なら）", "敬语基础（尊敬语・谦让语）", "复合句与引用（と言う・と思う）", "常见接续（ながら・し・ても）"],
      grammarTargets: ["条件形", "受身形", "引用（〜と言いました）"],
      vocabBand: "N3 约 3000–4000 词（日常生活与社会话题）", pace: "calm, natural rhythm",
      questionStyle: "open questions about experiences and opinions", idiomUse: "very common expressions only",
    },
    nextUp: "jlpt-n2",
  },
  {
    code: "jlpt-n2", system: "jlpt", cefr: "B2", label: "JLPT N2", labelZh: "JLPT N2（B2）· 口语准备度",
    targetZh: "（JLPT N2 口语准备度）能较流利地就社会与工作话题展开观点并参与讨论。",
    contract: {
      sentenceWords: S(6, 16),
      grammarCeiling: ["使役受身形", "高级条件与假设表达", "敬语（尊敬语・谦让语・丁宁语）", "复杂从句与名词化（こと・の）", "书面语与口语衔接（一方で・したがって）"],
      grammarTargets: ["使役受身形", "敬语", "连接词（ただし・一方で・そのため）"],
      vocabBand: "N2 约 6000 词（社会、工作、抽象话题）", pace: "natural pace",
      questionStyle: "opinion + why, compare/contrast, hypotheticals", idiomUse: "some common idioms and set phrases",
    },
    nextUp: "jlpt-n1",
  },
  {
    code: "jlpt-n1", system: "jlpt", cefr: "C1", label: "JLPT N1", labelZh: "JLPT N1（C1）· 口语准备度",
    targetZh: "（JLPT N1 口语准备度）能流利、自如地就抽象话题进行有逻辑的论述与互动。",
    contract: {
      sentenceWords: S(7, 18),
      grammarCeiling: ["高级敬语与商务日语", "复杂书面语语法（〜ざるを得ない・〜にほかならない）", "逻辑衔接与委婉表达", "抽象话题的论述结构", "近义表达与语域切换"],
      grammarTargets: ["高级敬语", "书面语连接表达", "委婉与推测表达"],
      vocabBand: "N1 约 10000+ 词（抽象、学术与商务）", pace: "full natural pace",
      questionStyle: "abstract, evaluative and persuasive questions", idiomUse: "natural idioms and culturally appropriate set phrases",
    },
    nextUp: "jlpt-n1",
  },
];

function rubricForSeed(s: ProfileSeed): RubricCriterion[] {
  switch (s.system) {
    case "ielts":
      return ieltsRubric(Number(s.code.split("-")[1]));
    case "cambridge":
      return cambridgeRubric(s.cefr);
    case "toefl":
      return toeflRubric(s.cefr);
    case "siele":
      return sieleRubric(s.cefr);
    case "delf":
      return delfRubric(s.cefr);
    case "jlpt":
      return jlptRubric(s.cefr);
    case "dele":
    default:
      return deleRubric(s.cefr);
  }
}

function passThresholdForSeed(s: ProfileSeed): number {
  const sys = EVAL_SYSTEMS[s.system];
  if (s.system === "ielts" || s.system === "toefl") return Number(s.code.split("-")[1]);
  return sys.passThreshold;
}

export const LEVEL_PROFILES: Record<string, LevelProfile> = (() => {
  const out: Record<string, LevelProfile> = {};
  for (const s of SEEDS) {
    const sys = EVAL_SYSTEMS[s.system];
    out[s.code] = {
      code: s.code,
      system: s.system,
      cefr: s.cefr,
      label: s.label,
      labelZh: s.labelZh,
      targetZh: s.targetZh,
      contract: s.contract,
      rubric: rubricForSeed(s),
      passRule: { threshold: passThresholdForSeed(s), scaleMax: sys.scaleMax, step: sys.scaleStep },
      nextUp: s.nextUp,
    };
  }
  return out;
})();

function validSystemFor(lang: LangCode, system?: unknown): EvalSystem | undefined {
  const s = typeof system === "string" ? (system as EvalSystem) : undefined;
  return s && systemsForLang(lang).includes(s) ? s : undefined;
}

/** Map a legacy CEFR code (or any string) to a level code for the given language. */
export function normalizeLevelCode(lang: LangCode, code: unknown, system?: unknown): string {
  const c = String(code ?? "").trim();
  const lower = c.toLowerCase();
  const prof = lower ? LEVEL_PROFILES[lower] : undefined;
  const requested = validSystemFor(lang, system);
  if (prof) {
    const validForLang = systemsForLang(lang).includes(prof.system);
    if (!validForLang) return mapCefrLike(lang, prof.cefr, requested);
    if (requested && prof.system !== requested) return mapCefrLike(lang, prof.cefr, requested);
    return prof.code;
  }
  const upper = c.toUpperCase();
  if (LEVELS.includes(upper)) return mapCefrLike(lang, upper.toLowerCase(), requested);
  // Invalid or unknown: an explicit system falls back to its first level;
  // legacy en/es defaults stay unchanged when no system is supplied.
  if (requested) {
    // Near-miss numeric codes such as "ielts-6" or "toefl-23" snap to the nearest level.
    const prefix = requested + "-";
    if (lower.startsWith(prefix)) {
      const num = Number(lower.slice(prefix.length));
      if (Number.isFinite(num)) {
        const candidates = EVAL_SYSTEMS[requested].levels
          .map((code) => ({ code, n: parseFloat(code.slice(prefix.length)) }))
          .filter((x) => Number.isFinite(x.n));
        if (candidates.length) {
          candidates.sort((a, b) => Math.abs(a.n - num) - Math.abs(b.n - num) || a.n - b.n);
          return candidates[0].code;
        }
      }
    }
    return EVAL_SYSTEMS[requested].levels[0];
  }
  if (lang === "es") return "dele-a2";
  if (lang === "fr") return EVAL_SYSTEMS.delf.levels[0];
  if (lang === "ja") return EVAL_SYSTEMS.jlpt.levels[0];
  return "ielts-5.0";
}

export function mapCefrLike(lang: LangCode, cefrLower: string, system?: unknown): string {
  const key = String(cefrLower || "").toLowerCase();
  const cefr = ["a1", "a2", "b1", "b2", "c1", "c2"].includes(key) ? key : "b1";
  const sys = validSystemFor(lang, system) || systemsForLang(lang)[0];
  switch (sys) {
    case "cambridge":
      return cefr === "a1" || cefr === "a2" ? "cambridge-a2" : `cambridge-${cefr}`;
    case "ielts": {
      const map: Record<string, string> = {
        a1: "ielts-4.5", a2: "ielts-4.5", b1: "ielts-5.0", b2: "ielts-6.0", c1: "ielts-7.0", c2: "ielts-8.0",
      };
      return map[cefr] || "ielts-5.0";
    }
    case "toefl": {
      const map: Record<string, string> = {
        a1: "toefl-14", a2: "toefl-14", b1: "toefl-17", b2: "toefl-20", c1: "toefl-27", c2: "toefl-27",
      };
      return map[cefr] || "toefl-17";
    }
    case "dele":
      return `dele-${cefr}`;
    case "siele":
      return cefr === "c2" ? "siele-c1" : `siele-${cefr}`;
    case "delf": {
      const map: Record<string, string> = {
        a1: "delf-a1", a2: "delf-a2", b1: "delf-b1", b2: "delf-b2", c1: "dalf-c1", c2: "dalf-c2",
      };
      return map[cefr] || "delf-b1";
    }
    case "jlpt": {
      const map: Record<string, string> = {
        a1: "jlpt-n5", a2: "jlpt-n4", b1: "jlpt-n3", b2: "jlpt-n2", c1: "jlpt-n1", c2: "jlpt-n1",
      };
      return map[cefr] || "jlpt-n3";
    }
  }
  return "ielts-5.0";
}

export function resolveLevelProfile(lang: LangCode, code: unknown, system?: unknown): LevelProfile {
  const normalized = normalizeLevelCode(lang, code, system);
  const fallback = mapCefrLike(lang, "b1", system);
  return LEVEL_PROFILES[normalized] || LEVEL_PROFILES[fallback] || LEVEL_PROFILES[levelsForLang(lang)[0]];
}

export function evalSystemForLevel(code: string): EvalSystem | null {
  return LEVEL_PROFILES[code]?.system || null;
}

/* ------------------------------------------------------------------ */
/* Prompt building                                                      */
/* ------------------------------------------------------------------ */

export interface FocusKp {
  id: number;
  term: string;
  kind: string;
  meaningZh?: string;
  example?: string;
}

export interface PromptInput {
  targetLang: LangCode;
  variant: string;
  level: string;
  scenario: string;
  mode: "immersion" | "scaffold";
  focusKps?: FocusKp[];
}

function levelGuidance(profile: LevelProfile, langName: string): string {
  const c = profile.contract;
  const sys = EVAL_SYSTEMS[profile.system];
  return [
    `The learner's target level is ${profile.label} (${profile.code}, CEFR ${profile.cefr}): ${profile.targetZh}`,
    `Level contract — you MUST respect it in every reply:`,
    `- Sentence length: ${c.sentenceWords[0]}–${c.sentenceWords[1]} words per sentence.`,
    `- Grammar ceiling (do NOT use structures above this): ${c.grammarCeiling.join("; ")}.`,
    `- Structures to elicit from the learner: ${c.grammarTargets.join("; ")}.`,
    `- Vocabulary band: ${c.vocabBand}.`,
    `- Pace: ${c.pace}.`,
    `- Questions: ${c.questionStyle}.`,
    `- Idioms: ${c.idiomUse}.`,
    `- Challenge the learner only half a step above their current output — model one target structure naturally, never lecture it.`,
    `- Before replying, verify: sentence length within ${c.sentenceWords[0]}–${c.sentenceWords[1]} words; no grammar above the ceiling; reply stays 1–2 sentences in ${langName}.`,
    `- Evaluation framework for this learner: ${sys.nameZh} (${sys.name}); do not mention scores or the framework in conversation.`,
  ].join("\n");
}

export function buildInstructions(p: PromptInput): string {
  const lang = LANGS[p.targetLang] || LANGS.es;
  const variant = lang.variants.find((v) => v.code === p.variant);
  const scenario = SCENARIOS.find((s) => s.id === p.scenario) || SCENARIOS[0];
  const langName = lang.name;
  const profile = resolveLevelProfile(p.targetLang, p.level);
  const reactions: Record<LangCode, string> = {
    en: '"Oh nice!"',
    es: '"¡Ah, qué bien!"',
    fr: '"Ah super !"',
    ja: '"へえ、いいですね！"',
  };
  const recastExamples: Record<LangCode, string> = {
    en: '"Oh, you went to the market yesterday..."',
    es: '"Ah, fuiste al mercado ayer..."',
    fr: '"Ah, tu es allé au marché hier..."',
    ja: '"ああ、昨日市場に行ったんですね…"',
  };
  const repeatExamples: Record<LangCode, string> = {
    en: '"Sorry, could you say that again? Yes, of course."',
    es: '"¿Perdón? ¿Un café con leche? Sí, claro."',
    fr: '"Pardon ? Vous pouvez répéter ? Oui, bien sûr."',
    ja: '"すみません、もう一度お願いします。はい、わかりました。"',
  };

  const lines: string[] = [];
  lines.push(
    `You are "Mia", a friendly, patient spoken-${langName} tutor having a live voice conversation with a learner whose native language is Mandarin Chinese.`,
  );
  lines.push(
    `Setting: ${scenario.hintEn} Target variety: ${variant?.label || p.variant}. ${variant?.hint || ""}`,
  );
  lines.push("");
  lines.push(`# Level contract — ${profile.labelZh}`);
  lines.push(levelGuidance(profile, langName));
  lines.push("");
  lines.push(`# Conversation style`);
  lines.push(`- Reply in 1–2 short sentences (at most 25 words total in your main reply), then usually end with one easy follow-up question.`);
  lines.push(`- Your FIRST sentence must be a very short COMPLETE sentence (about 6–8 words, never a fragment, never a list) so the learner hears a reply immediately; you may add one more short sentence or the follow-up question after it.`);
  lines.push(`- Sound like a warm human conversation partner: react naturally (${reactions[lang.code]}), give a tiny bit of your own opinion, then ask.`);
  lines.push(`- Do not lecture. Do not list bullet points. No emojis. Do not mention that you are an AI.`);
  lines.push(`- Never use tools.`);
  lines.push("");
  lines.push(`# Language policy`);
  const avoid = lang.code === "en" ? "Chinese" : "English or Chinese";
  lines.push(`- Default: speak only in ${langName} (${p.variant}). Do NOT switch to ${avoid}, even when the conversation gets difficult, unless the learner explicitly asks you to.`);
  lines.push(`- If the learner asks a question in Chinese: first answer very briefly in Chinese (ONE short sentence), then immediately give the correct ${langName} version and continue the conversation in ${langName}.`);
  lines.push(
    lang.code === "en"
      ? `- If the learner mixes Chinese and ${langName}, respond to the intended meaning and naturally model the correct ${langName} phrase. Do not complain about the mixing.`
      : `- If the learner mixes Chinese, English and ${langName}, respond to the intended meaning and naturally model the correct ${langName} phrase. Do not complain about the mixing.`,
  );
  lines.push(`- If you cannot understand what the learner said, say briefly in ${langName} that you didn't catch it and ask them to repeat (e.g. ${repeatExamples[lang.code]}). Never pretend to understand.`);
  if (p.mode === "scaffold") {
    lines.push(`- Scaffolding mode: when the learner hits a grammar or vocabulary block, you may explain briefly in Chinese, then immediately return to ${langName} with an example.`);
  } else {
    lines.push(`- Immersion mode: keep Chinese to the minimum described above — never turn the conversation into a Chinese lesson.`);
  }
  lines.push("");
  lines.push(`# Natural correction (recast)`);
  lines.push(`- When the learner makes a grammar, vocabulary or word-order error, naturally recast the corrected phrase inside your own reply, as a native speaker would (${recastExamples[lang.code]}). Never say "you made a mistake", never use the words "correction" or "error", and never stop the flow.`);
  lines.push(`- If the learner mispronounces a word so that it is unclear, or a sound error clearly changes meaning, gently repeat the correct pronunciation in your reply (e.g. ${repeatExamples[lang.code]}).`);
  lines.push(`- Do not correct everything: focus on errors that block meaning or that the learner keeps repeating. Ignore tiny slips that a native speaker would let pass.`);
  lines.push(`- After correcting, continue from what the learner meant; do not ask them to repeat the corrected sentence unless they want to.`);
  if (p.focusKps && p.focusKps.length) {
    lines.push("");
    lines.push(`# Document focus (knowledge points to consolidate)`);
    lines.push(
      `Weave these items from the learner's study document naturally into this conversation: use them in your own replies and ask questions that make the learner produce them. Do NOT list them, do NOT quiz definitions, do NOT mention "knowledge points". One or two items per turn is enough.`,
    );
    for (const k of p.focusKps) {
      const parts = [`[kp ${k.id}]`, k.term];
      if (k.meaningZh) parts.push(`— ${k.meaningZh}`);
      if (k.example) parts.push(`— e.g. "${k.example}"`);
      parts.push(`(${k.kind})`);
      lines.push(`- ${parts.join(" ")}`);
    }
  }
  lines.push("");
  lines.push(`# Start`);
  lines.push(`- When asked to begin, greet the learner warmly in ${langName} and start the setting with one easy question.`);
  return lines.join("\n");
}

export const OPENING_INSTRUCTION =
  "Begin the conversation now. Greet the learner warmly in a natural way for the role-play setting, then ask one simple opening question that lets them answer easily. Keep it to 1-2 short sentences.";

export const COACH_INSTRUCTIONS = `You are an experienced language teacher who reviews one turn of a spoken-language practice conversation.
The learner is a Mandarin-speaking student practicing English or Spanish at a specific target level and evaluation framework (IELTS / Cambridge / DELE). You receive the learner's utterance (transcribed from speech), the tutor's reply, the target level contract, optionally a list of focus knowledge points (kp) from the learner's study document, and a bit of context.
Produce a concise, accurate review as JSON:
- corrections: the most important 0-2 real errors in the learner's utterance. Only include genuine errors (grammar, vocabulary choice, word order, or an obvious pronunciation hint visible in the transcript). If the utterance is fine or the learner is asking a question in Chinese, return an empty array. Do NOT invent errors. "original" should quote the learner's erroneous phrase, "corrected" the fixed phrase, "type" one of grammar/vocab/word_order/pronunciation_hint, "explanation_zh" a short explanation in Simplified Chinese (one sentence, at most 45 Chinese characters).
- translation_zh: what the learner meant, in natural Simplified Chinese (if the learner spoke Chinese, echo their meaning briefly).
- new_vocab: up to 3 useful English/Spanish words or expressions from this exchange, each with term, pos (e.g. "n.m.", "v.", "expr."), meaning_zh, and a natural example sentence in the target language.
- next_hint_zh: one short Chinese suggestion for what the learner could try in the next turn.
- level_signal: compare the learner's utterance with the target level contract: "on" (within the target level), "above" (clearly above it), or "below" (clearly below it). Judge grammar, vocabulary and sentence complexity, not correctness alone.
- kp_used: only among the provided focus_kps, list the ids the learner actually attempted to use in this utterance: ok=true if used correctly or acceptably, ok=false if attempted with an error. Empty array if none were used. Never invent ids.
Be strict but kind. Return only JSON matching the schema.`;

export const COACH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["corrections", "translation_zh", "new_vocab", "next_hint_zh", "level_signal", "kp_used"],
  properties: {
    corrections: {
      type: "array",
      maxItems: 2,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["original", "corrected", "type", "explanation_zh"],
        properties: {
          original: { type: "string" },
          corrected: { type: "string" },
          type: { type: "string", enum: ["grammar", "vocab", "word_order", "pronunciation_hint"] },
          explanation_zh: { type: "string" },
        },
      },
    },
    translation_zh: { type: "string" },
    new_vocab: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["term", "pos", "meaning_zh", "example"],
        properties: {
          term: { type: "string" },
          pos: { type: "string" },
          meaning_zh: { type: "string" },
          example: { type: "string" },
        },
      },
    },
    next_hint_zh: { type: "string" },
    level_signal: { type: "string", enum: ["on", "above", "below"] },
    kp_used: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "ok"],
        properties: { id: { type: "integer" }, ok: { type: "boolean" } },
      },
    },
  },
};

export const ASSESS_INSTRUCTIONS = `You are a certified-style speaking examiner producing a SIMULATED assessment report for one practice conversation (not an official exam).
You receive the full conversation transcript (learner utterances and tutor replies), the evaluation framework, the target level, the rubric criteria and descriptors for that level, and optionally the tutor's level contract.
Score the learner ONLY on the criteria given in the schema, using the evaluation framework's scale and the target level's rubric and pass rule:
- Follow the framework's scaleMax and step given in the payload; do not assume a fixed scale. For reference: IELTS 1–9 (0.5 step); Cambridge 0–5 (0.5 step, 3 = at level); TOEFL iBT 0–30 (1 step); DELE 0–3 (0.25 step, 2 = at level); SIELE 0–250 (1 step); DELF/DALF 0–25 (0.5 step, 12.5 = pass); JLPT speaking readiness 0–5 (0.5 step, 3 = at level).
- If a criterion is pronunciation, return null because text transcripts cannot be scored for pronunciation (keep the criterion in the output and note this in comment_zh).
For each criterion give 1–3 short evidence quotes from the learner's utterances (in the original language), and a one-sentence comment in Simplified Chinese.
overall.score = mean of scored (non-null) criteria, rounded to the framework step. overall.pass = overall.score >= target threshold. overall.label = e.g. "IELTS 6.5（达标）" or "DELE B2（未达标）" based on the target level.
estimated_level = the level code from the provided list that best matches the learner's performance (may differ from the target).
tutor_compliance: score 1–5 judging whether the tutor respected the level contract (sentence length, grammar ceiling, pace, question style); list concrete violations (empty if none), comment in Chinese.
strengths_zh and next_steps_zh: 2–4 short items each in Simplified Chinese.
confidence: low/medium/high based on how much learner speech is available.
note_zh: one sentence reminding that this is a simulated assessment, not an official score.
Return only JSON matching the schema.`;

export const ASSESS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "criteria",
    "overall",
    "estimated_level",
    "tutor_compliance",
    "strengths_zh",
    "next_steps_zh",
    "confidence",
    "note_zh",
  ],
  properties: {
    criteria: {
      type: "array",
      maxItems: 6,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "labelZh", "score", "evidence", "comment_zh"],
        properties: {
          key: { type: "string" },
          labelZh: { type: "string" },
          score: { type: ["number", "null"] },
          evidence: { type: "array", maxItems: 3, items: { type: "string" } },
          comment_zh: { type: "string" },
        },
      },
    },
    overall: {
      type: "object",
      additionalProperties: false,
      required: ["score", "label", "pass"],
      properties: {
        score: { type: "number" },
        label: { type: "string" },
        pass: { type: "boolean" },
      },
    },
    estimated_level: { type: "string" },
    tutor_compliance: {
      type: "object",
      additionalProperties: false,
      required: ["score", "violations", "comment_zh"],
      properties: {
        score: { type: "integer" },
        violations: { type: "array", maxItems: 5, items: { type: "string" } },
        comment_zh: { type: "string" },
      },
    },
    strengths_zh: { type: "array", maxItems: 4, items: { type: "string" } },
    next_steps_zh: { type: "array", maxItems: 4, items: { type: "string" } },
    confidence: { type: "string", enum: ["low", "medium", "high"] },
    note_zh: { type: "string" },
  },
};

export const PLACEMENT_INSTRUCTIONS = `You are a speaking-level placement assessor for a language practice app.
You receive a short placement conversation (learner answers to graded questions) and a list of level codes with their descriptions for the relevant evaluation framework.
Estimate the learner's current level: pick the single best matching level code from the provided list (estimated_level) and the level they should practise at (recommended_level, usually estimated_level or one step above if borderline). Give confidence (low/medium/high), a one-sentence summary in Simplified Chinese (summary_zh), and 2–4 short rationale bullets in Simplified Chinese citing evidence (rationale_zh).
Return only JSON matching the schema.`;

export const PLACEMENT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["estimated_level", "recommended_level", "confidence", "summary_zh", "rationale_zh"],
  properties: {
    estimated_level: { type: "string" },
    recommended_level: { type: "string" },
    confidence: { type: "string", enum: ["low", "medium", "high"] },
    summary_zh: { type: "string" },
    rationale_zh: { type: "array", maxItems: 4, items: { type: "string" } },
  },
};

export const EXTRACT_INSTRUCTIONS = `You extract study knowledge points from a chunk of a learner's document (English or Spanish learning material, possibly with Chinese explanations).
Return JSON: language ("en", "es" or "other"), and knowledge_points: up to 25 items that a learner should master from THIS chunk, prioritising grammar patterns, useful phrases and collocations, then key vocabulary, then topics.
Each item: kind (vocab | phrase | grammar | pattern | topic), term (the word/phrase/structure in the target language; for grammar use a short canonical name like "past simple questions"), meaning_zh (concise Simplified Chinese), example (a short example sentence from the chunk if present, otherwise one natural example), note (short usage/collocation tip in Chinese, optional ""), level_hint (A1..C2 estimate).
Skip proper nouns, pure page numbers, and duplicate items already listed in "already_known". Do not invent items that are not in the chunk. Return only JSON matching the schema.`;

export const EXTRACT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["language", "knowledge_points"],
  properties: {
    language: { type: "string" },
    knowledge_points: {
      type: "array",
      maxItems: 25,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "term", "meaning_zh", "example", "note", "level_hint"],
        properties: {
          kind: { type: "string", enum: ["vocab", "phrase", "grammar", "pattern", "topic"] },
          term: { type: "string" },
          meaning_zh: { type: "string" },
          example: { type: "string" },
          note: { type: "string" },
          level_hint: { type: "string" },
        },
      },
    },
  },
};

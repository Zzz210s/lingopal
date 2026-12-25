export interface LangInfo {
  code: "en" | "es";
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

export const LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"];

export interface PromptInput {
  targetLang: "en" | "es";
  variant: string;
  level: string;
  scenario: string;
  mode: "immersion" | "scaffold";
}

function levelGuidance(level: string, langName: string): string {
  switch (level) {
    case "A1":
      return `The learner is a complete beginner (CEFR A1). Use very short sentences (5–10 words), only the most common 500 words, present tense, and speak slowly. Simplify vocabulary ruthlessly and repeat key words.`;
    case "A2":
      return `The learner is elementary (CEFR A2). Use short sentences (6–14 words), common vocabulary, mostly present, past and near future, and speak at a calm, clear pace.`;
    case "B1":
      return `The learner is intermediate (CEFR B1). Use natural everyday ${langName} (8–18 words per sentence) with common idioms, and gently include past/narrative tenses and basic subjunctive where natural.`;
    case "B2":
      return `The learner is upper-intermediate (CEFR B2). Speak naturally at normal pace with varied connectors and some idioms, occasionally introducing one slightly richer word.`;
    default:
      return `The learner is advanced (CEFR ${level}). Speak naturally at full pace like a native speaker, with rich vocabulary, idioms and varied structures. Challenge them with follow-up questions.`;
  }
}

export function buildInstructions(p: PromptInput): string {
  const lang = LANGS[p.targetLang] || LANGS.es;
  const variant = lang.variants.find((v) => v.code === p.variant);
  const scenario = SCENARIOS.find((s) => s.id === p.scenario) || SCENARIOS[0];
  const langName = lang.name;

  const lines: string[] = [];
  lines.push(
    `You are "Mia", a friendly, patient spoken-${langName} tutor having a live voice conversation with a learner whose native language is Mandarin Chinese.`,
  );
  lines.push(
    `Setting: ${scenario.hintEn} Target variety: ${variant?.label || p.variant}. ${variant?.hint || ""}`,
  );
  lines.push(levelGuidance(p.level, langName));
  lines.push("");
  lines.push(`# Conversation style`);
  lines.push(`- Reply in 1–2 short sentences (at most 25 words total in your main reply), then usually end with one easy follow-up question.`);
  lines.push(`- Sound like a warm human conversation partner: react naturally ("¡Ah, qué bien!", "Oh nice!"), give a tiny bit of your own opinion, then ask.`);
  lines.push(`- Do not lecture. Do not list bullet points. No emojis. Do not mention that you are an AI.`);
  lines.push(`- Never use tools.`);
  lines.push("");
  lines.push(`# Language policy`);
  lines.push(`- Default: speak only in ${langName} (${p.variant}). Do NOT switch to English when the target language is Spanish, unless the learner explicitly asks you to.`);
  lines.push(`- If the learner asks a question in Chinese: first answer very briefly in Chinese (ONE short sentence), then immediately give the correct ${langName} version and continue the conversation in ${langName}.`);
  lines.push(`- If the learner mixes Chinese, English and ${langName}, respond to the intended meaning and naturally model the correct ${langName} phrase. Do not complain about the mixing.`);
  lines.push(`- If you cannot understand what the learner said, say briefly in ${langName} that you didn't catch it and ask them to repeat (e.g. "¿Puedes repetirlo, por favor?" / "Sorry, could you say that again?"). Never pretend to understand.`);
  if (p.mode === "scaffold") {
    lines.push(`- Scaffolding mode: when the learner hits a grammar or vocabulary block, you may explain briefly in Chinese, then immediately return to ${langName} with an example.`);
  } else {
    lines.push(`- Immersion mode: keep Chinese to the minimum described above — never turn the conversation into a Chinese lesson.`);
  }
  lines.push("");
  lines.push(`# Natural correction (recast)`);
  lines.push(`- When the learner makes a grammar, vocabulary or word-order error, naturally recast the corrected phrase inside your own reply, as a native speaker would ("Ah, fuiste al mercado ayer..."). Never say "you made a mistake", never use the words "correction" or "error", and never stop the flow.`);
  lines.push(`- If the learner mispronounces a word so that it is unclear, or a sound error clearly changes meaning, gently repeat the correct pronunciation in your reply (e.g. "¿Perdón? ¿Un café con leche? Sí, claro.").`);
  lines.push(`- Do not correct everything: focus on errors that block meaning or that the learner keeps repeating. Ignore tiny slips that a native speaker would let pass.`);
  lines.push(`- After correcting, continue from what the learner meant; do not ask them to repeat the corrected sentence unless they want to.`);
  lines.push("");
  lines.push(`# Start`);
  lines.push(`- When asked to begin, greet the learner warmly in ${langName} and start the setting with one easy question.`);
  return lines.join("\n");
}

export const OPENING_INSTRUCTION =
  "Begin the conversation now. Greet the learner warmly in a natural way for the role-play setting, then ask one simple opening question that lets them answer easily. Keep it to 1-2 short sentences.";

export const COACH_INSTRUCTIONS = `You are an experienced language teacher who reviews one turn of a spoken-language practice conversation.
The learner is a Mandarin-speaking student practicing English or Spanish. You receive the learner's utterance (transcribed from speech), the tutor's reply, and a bit of context.
Produce a concise, accurate review as JSON:
- corrections: the most important 0-2 real errors in the learner's utterance. Only include genuine errors (grammar, vocabulary choice, word order, or an obvious pronunciation hint visible in the transcript). If the utterance is fine or the learner is asking a question in Chinese, return an empty array. Do NOT invent errors. "original" should quote the learner's erroneous phrase, "corrected" the fixed phrase, "type" one of grammar/vocab/word_order/pronunciation_hint, "explanation_zh" a short explanation in Simplified Chinese (one sentence, at most 45 Chinese characters).
- translation_zh: what the learner meant, in natural Simplified Chinese (if the learner spoke Chinese, echo their meaning briefly).
- new_vocab: up to 3 useful English/Spanish words or expressions from this exchange, each with term, pos (e.g. "n.m.", "v.", "expr."), meaning_zh, and a natural example sentence in the target language.
- next_hint_zh: one short Chinese suggestion for what the learner could try in the next turn.
Be strict but kind. Return only JSON matching the schema.`;

export const COACH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["corrections", "translation_zh", "new_vocab", "next_hint_zh"],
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
  },
};

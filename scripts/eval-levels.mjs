#!/usr/bin/env node
/**
 * Level-quality regression script (uses real OpenAI calls, costs a few cents).
 *
 *   npm run eval-levels
 *
 * For each evaluation system it feeds short learner transcripts written at
 * clearly different levels through the placement assessor and checks that the
 * recommended level lands within ±1 step of the intended level. A failure means
 * the rubric / prompt calibration has drifted and needs attention.
 *
 * Requires OPENAI_API_KEY in .env (or the environment).
 */
import { initDb, closeDb } from "../server/db.ts";
import { loadConfig } from "../server/config.ts";
import { EVAL_SYSTEMS, LEVEL_PROFILES } from "../server/prompt.ts";
import { runPlacement } from "../server/assess.ts";

const SAMPLES = {
  ielts: [
    {
      target: "ielts-5.0",
      lines: [
        "I live in a small city near the sea.",
        "I go to work by bus every day and it takes about thirty minutes.",
        "In my free time I like watching movies and playing football with my friends.",
      ],
    },
    {
      target: "ielts-6.5",
      lines: [
        "I've been living in Shanghai for about five years, and what I find most striking is how quickly the neighbourhood has changed.",
        "Although the pace of life can be exhausting, I appreciate the convenience of having everything within walking distance.",
        "To be honest, I'm not entirely convinced that all these new towers will improve our quality of life.",
      ],
    },
    {
      target: "ielts-8.0",
      lines: [
        "What fascinates me about urban planning is the tension between efficiency and liveability.",
        "While high-density developments undeniably ease commuting, they often erode the sense of community that makes a city worth inhabiting.",
        "I would argue that striking a balance requires far more than simply building taller towers; it demands a fundamental rethink of how public space is allocated.",
      ],
    },
  ],
  cambridge: [
    {
      target: "cambridge-b1",
      lines: [
        "Last weekend I went to the park with my family.",
        "We had a picnic and played games in the sun.",
        "The weather was very nice and we were happy.",
      ],
    },
    {
      target: "cambridge-b2",
      lines: [
        "Although I hadn't expected the museum to be so crowded, I thoroughly enjoyed the exhibition, particularly the section on ancient trade routes.",
        "It made me realise how interconnected those civilisations actually were.",
        "I'd probably go back if they ever decided to run a similar exhibition.",
      ],
    },
    {
      target: "cambridge-c1",
      lines: [
        "Had the organisers anticipated such an overwhelming response, they would undoubtedly have secured a considerably larger venue.",
        "As it stands, the sheer volume of attendees rather undermined the intimacy of the discussion.",
        "One can only hope that future events are planned with a greater degree of foresight.",
      ],
    },
  ],
  dele: [
    {
      target: "dele-a2",
      lines: [
        "Ayer fui al mercado con mi madre.",
        "Compramos fruta y pan para toda la semana.",
        "Después comimos en un restaurante pequeño cerca de casa.",
      ],
    },
    {
      target: "dele-b2",
      lines: [
        "Aunque al principio me costó adaptarme a la ciudad, con el tiempo he aprendido a valorar su ritmo.",
        "Ahora disfruto de las pequeñas rutinas que antes me parecían insignificantes.",
        "Lo que más valoro es la posibilidad de perderme por barrios que aún no conozco.",
      ],
    },
    {
      target: "dele-c1",
      lines: [
        "Resulta paradójico que, pese a los avances tecnológicos, sigamos dedicando tan poco tiempo a la reflexión.",
        "Cabría preguntarse hasta qué punto la inmediatez que tanto celebramos no está socavando nuestra capacidad de concentración.",
        "Por mi parte, procuro reservar momentos sin pantallas, aunque reconozco que no siempre lo consigo.",
      ],
    },
  ],
};

const cfg = loadConfig();
if (!cfg.openaiApiKey) {
  console.error("OPENAI_API_KEY 未配置：请在 .env 填入 Key 后再运行 npm run eval-levels");
  process.exit(2);
}

initDb(":memory:");
let failures = 0;
let total = 0;
const rows = [];

try {
  for (const [system, samples] of Object.entries(SAMPLES)) {
    const info = EVAL_SYSTEMS[system];
    const order = info.levels;
    const lang = system === "dele" ? "es" : "en";
    for (const s of samples) {
      total += 1;
      const transcript = s.lines.map((text) => ({ role: "user", text }));
      try {
        const { payload, costUsd } = await runPlacement(transcript, lang, system, cfg, null);
        const wantIdx = order.indexOf(s.target);
        const gotIdx = order.indexOf(payload.recommended_level);
        const diff = Math.abs(gotIdx - wantIdx);
        const ok = gotIdx >= 0 && diff <= 1;
        if (!ok) failures += 1;
        rows.push({
          system,
          target: s.target,
          targetCefr: LEVEL_PROFILES[s.target]?.cefr,
          got: payload.recommended_level,
          gotCefr: LEVEL_PROFILES[payload.recommended_level]?.cefr,
          ok,
          confidence: payload.confidence,
          costUsd,
        });
        console.log(
          `${ok ? "PASS" : "FAIL"}  ${system.padEnd(9)} target ${s.target.padEnd(13)} (${LEVEL_PROFILES[s.target]?.cefr})  →  got ${payload.recommended_level} (${LEVEL_PROFILES[payload.recommended_level]?.cefr})  conf=${payload.confidence}  $${costUsd.toFixed(4)}`,
        );
      } catch (err) {
        failures += 1;
        console.log(`FAIL  ${system} target ${s.target} → error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
} finally {
  closeDb();
}

const cost = rows.reduce((a, r) => a + (r.costUsd || 0), 0);
console.log(`\n${total - failures}/${total} passed · cost ≈ $${cost.toFixed(4)}`);
process.exit(failures > 0 ? 1 : 0);

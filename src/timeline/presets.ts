import type { Lang } from '../i18n';
import { DRAFTS } from './drafts';
import type { Mode } from './types';

/**
 * A scripted reply: what the hands do step by step. Used by the “second thoughts” mode
 * and by the one-tap ready-made replies.
 * - type: type the text;
 * - erase: backspace a few graphemes one by one (the text must be what was typed last);
 * - eraseAll: hold backspace until the field is empty;
 * - think: a pause, s (already randomised by the generator within the span);
 * - wander: the finger drifts over random keys without pressing, s;
 * - send: press send. A script without it never sends.
 */
export type Step =
  | { do: 'type'; text: string }
  | { do: 'erase'; text: string }
  | { do: 'eraseAll' }
  | { do: 'think'; s: [number, number] }
  | { do: 'wander'; s: number }
  | { do: 'send' };

const SCRIPT_PRESETS = ['stages', 'lastWord', 'hesitate', 'never'] as const;
export type ScriptPresetId = (typeof SCRIPT_PRESETS)[number];

/**
 * Ready-made replies built on a typing style instead of a script: a fixed text in that mode.
 * `typo` overrides the mode’s typo rate so the joke reliably shows up (a nail catching a key).
 */
export const STYLE_PRESETS = {
  grandpa: {
    mode: 'grandpa',
    text: { en: 'Ok, got it', ru: 'Ок, понял', es: 'Vale, entendido', fr: "Ok, j'ai compris" },
  },
  breaks: {
    mode: 'breaks',
    text: {
      en: "Hold on, I'll reply in a minute",
      ru: 'Щас, отвечу через минутку',
      es: 'Espera, te contesto en un minuto',
      fr: 'Attends, je te réponds dans une minute',
    },
  },
  manicure: {
    mode: 'manicure',
    typo: 0.15,
    text: {
      en: 'Hold on, my nails are drying 💅',
      ru: 'Сейчас, только лак высохнет 💅',
      es: 'Espera, que se me seca el esmalte 💅',
      fr: 'Attends, mon vernis sèche 💅',
    },
  },
} satisfies Record<string, { mode: Mode; text: Record<Lang, string>; typo?: number }>;
type StylePresetId = keyof typeof STYLE_PRESETS;

export type PresetId = ScriptPresetId | StylePresetId;
export const PRESET_IDS: readonly PresetId[] = [...SCRIPT_PRESETS, ...(Object.keys(STYLE_PRESETS) as StylePresetId[])];
export const isPresetId = (x: unknown): x is PresetId => PRESET_IDS.includes(x as PresetId);
export const stylePreset = (id: PresetId): { mode: Mode; text: Record<Lang, string>; typo?: number } | undefined =>
  (STYLE_PRESETS as Record<string, { mode: Mode; text: Record<Lang, string>; typo?: number }>)[id];

type Pick = <T>(arr: readonly T[]) => T;

const REREAD: [number, number] = [1, 1.8];

/** Anger, bargaining — each typed and wiped — then the actual reply (acceptance). */
export function stagesScript(lang: Lang, pick: Pick, reply: string): Step[] {
  const d = DRAFTS[lang];
  return [
    { do: 'type', text: pick(d.anger) },
    { do: 'think', s: REREAD },
    { do: 'eraseAll' },
    { do: 'think', s: [0.8, 1.5] },
    { do: 'type', text: pick(d.bargaining) },
    { do: 'think', s: REREAD },
    { do: 'eraseAll' },
    { do: 'think', s: [0.8, 1.5] },
    { do: 'type', text: reply || d.fallback },
    { do: 'send' },
  ];
}

/** “Let’s meet” → “call” → “text”: keeps swapping the last word(s). */
const LAST_WORD: Record<Lang, { base: string; tails: string[] }> = {
  en: { base: "Sure, let's ", tails: ['meet', 'call', 'text'] },
  ru: { base: 'Хорошо, давай ', tails: ['встретимся', 'созвонимся', 'спишемся'] },
  es: { base: 'Vale, mañana ', tails: ['quedamos', 'hablamos', 'nos escribimos'] },
  fr: { base: "D'accord, on ", tails: ['se voit', "s'appelle", "s'écrit"] },
};

const HESITATE_REPLY = '👍';

/** Starts a heartfelt answer, loses heart, and never sends anything. */
const NEVER: Record<Lang, string[]> = {
  en: ['Listen, I heard your voice message, and here is what I think about it:', 'Anyway,', 'Well'],
  ru: ['Слушай, я прослушал твоё голосовое, и вот что я об этом думаю:', 'В общем,', 'Ну'],
  es: ['Mira, escuché tu audio y esto es lo que pienso al respecto:', 'En fin,', 'Bueno'],
  fr: ["Écoute, j'ai écouté ton vocal, et voilà ce que j'en pense :", 'Bref,', 'Bon'],
};

export function presetScript(id: ScriptPresetId, lang: Lang, pick: Pick): Step[] {
  switch (id) {
    case 'stages':
      return stagesScript(lang, pick, '');
    case 'lastWord': {
      const { base, tails } = LAST_WORD[lang];
      const steps: Step[] = [{ do: 'type', text: base + tails[0] }];
      for (let i = 1; i < tails.length; i++) {
        steps.push({ do: 'think', s: [1, 1.6] }, { do: 'erase', text: tails[i - 1]! }, { do: 'think', s: [0.5, 0.9] });
        steps.push({ do: 'type', text: tails[i]! });
      }
      return [...steps, { do: 'think', s: [0.8, 1.2] }, { do: 'send' }];
    }
    case 'hesitate':
      return [
        { do: 'think', s: [0.5, 0.8] },
        { do: 'wander', s: 11 },
        { do: 'think', s: [0.4, 0.7] },
        { do: 'type', text: HESITATE_REPLY },
        { do: 'think', s: [0.6, 1] },
        { do: 'send' },
      ];
    case 'never': {
      const [long, short1, short2] = NEVER[lang];
      return [
        { do: 'type', text: long! },
        { do: 'think', s: [1.2, 1.8] },
        { do: 'eraseAll' },
        { do: 'think', s: [1, 1.5] },
        { do: 'type', text: short1! },
        { do: 'think', s: [1.2, 1.8] },
        { do: 'eraseAll' },
        { do: 'think', s: [1, 1.5] },
        { do: 'type', text: short2! },
        { do: 'think', s: [1.5, 2.2] },
        { do: 'eraseAll' },
        { do: 'think', s: [1.5, 2] },
      ];
    }
  }
}

/** What ends up sent (null = nothing), for tests. */
export function presetFinal(id: PresetId, lang: Lang): string | null {
  const style = stylePreset(id);
  if (style) return style.text[lang];
  switch (id as ScriptPresetId) {
    case 'stages':
      return DRAFTS[lang].fallback;
    case 'lastWord':
      return LAST_WORD[lang].base + LAST_WORD[lang].tails.at(-1)!;
    case 'hesitate':
      return HESITATE_REPLY;
    case 'never':
      return null;
  }
}

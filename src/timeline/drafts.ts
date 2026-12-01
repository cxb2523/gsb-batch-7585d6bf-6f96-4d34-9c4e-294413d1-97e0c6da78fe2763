import type { Lang } from '../i18n';

/**
 * “Second thoughts” mode: before the real reply the hands type a couple of drafts and erase them,
 * one per stage — anger, then bargaining. Acceptance is the user’s own text (or a curt “ok”).
 * Only characters the simulated keyboards can type (see keyboard/layout.ts).
 */
export const DRAFTS: Record<Lang, { anger: string[]; bargaining: string[]; fallback: string }> = {
  en: {
    anger: [
      'Are you serious? Another 3-minute voice message?!',
      'I asked you to stop sending voice messages!!!',
      'How many times do I have to ask, seriously?',
    ],
    bargaining: [
      "Thanks for the podcast, can't wait for episode 2",
      'Listened at 2x speed and still got nothing',
      'Next time just record an audiobook, ok?',
      'Deal: you type, I read. Fair?',
    ],
    fallback: 'ok',
  },
  ru: {
    anger: [
      'Ты серьёзно? Опять голосовое на три минуты?!',
      'Я же просил не присылать голосовые!!!',
      'Ну сколько можно, я же просил текстом',
    ],
    bargaining: [
      'Спасибо за подкаст, жду второй выпуск',
      'Послушал на двойной скорости и всё равно не понял',
      'В следующий раз сразу аудиокнигу запиши, ладно?',
      'Давай договоримся: ты пишешь, я читаю. Идёт?',
    ],
    fallback: 'ок',
  },
  es: {
    anger: [
      '¿En serio? ¿Otro audio de tres minutos?!',
      '¡Te pedí que no me mandaras audios!',
      '¿Cuántas veces te lo tengo que decir?',
    ],
    bargaining: [
      'Gracias por el pódcast, espero el episodio 2',
      'Lo escuché a 2x y aun así no entendí nada',
      'La próxima vez graba un audiolibro, ¿vale?',
      'Trato: tú escribes, yo leo. ¿Va?',
    ],
    fallback: 'vale',
  },
  fr: {
    anger: [
      'Sérieux ? Encore un vocal de trois minutes ?!',
      "Je t'avais demandé d'arrêter les vocaux !!!",
      'Combien de fois faut-il te le dire ?',
    ],
    bargaining: [
      "Merci pour le podcast, vivement l'épisode 2",
      'Écouté en x2 et toujours rien compris',
      'La prochaine fois, enregistre un livre audio, ok ?',
      'Deal : tu écris, je lis. Ça marche ?',
    ],
    fallback: 'ok',
  },
};

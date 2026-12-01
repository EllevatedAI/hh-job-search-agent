#!/usr/bin/env node
// Проверка текста работодателю перед отправкой: письмо, ответ в чат или ответ анкеты.
// Ловит то, что у нас реально уходило: выдуманные цифры, телефон в тексте, «корону» собственника
// на вакансию за 150 тыс., машинные даты, разметку нейросети и выжженные фразы-клоны.
//
//   node tools/check-letter.mjs my/pisma/2026-12-01-romashka.md
//   node tools/check-letter.mjs черновик.md --vid chat --rezyume my/rezyume/marketing.md --vakansiya my/vakansii/romashka.md
//
// Шапка черновика (необязательная, флаги её перекрывают):
//   vid: pismo | chat | anketa      rezyume: путь      vakansiya: путь      fakty: путь
//
// Код выхода: 0 — ошибок нет, 1 — есть ❌, 2 — не смогли прочитать вход.

import fs from 'node:fs';
import path from 'node:path';
import { readText, parseFrontmatter, stripInternal, factNumbers, resolveFrom, parseArgs, isMain, writeOut, fmtNumber, plural } from './lib/md.mjs';
import { parseSalary } from './score-vacancies.mjs';
import { Report } from './lib/report.mjs';

const LIMITS = {
  pismo: { min: 350, max: 1000, name: 'письмо' },
  chat: { min: 0, max: 800, name: 'ответ в чат' },
  anketa: { min: 0, max: 1500, name: 'ответ анкеты' },
};

// Фразы, которые у нас ушли работодателям десятки раз слово в слово. Свои клоны дописывайте
// в my/vyzhzhennye.txt — по фразе на строку, проверка подхватит.
const BURNT = [
  'если нужно что-то ещё — пишите',
  'я на связи',
  'спрашиваю не для галочки',
  'удачи в подборе',
  'есть ли новости по моей кандидатуре',
  'что дальше по моей кандидатуре',
  'честно скажу',
  'подхожу не только по формальным критериям',
  'с готовностью откликаюсь',
  'извините за паузу',
  'извините, что затянул',
  'извините, что затянула',
  'в любое удобное вам время',
  'подстроюсь под вас',
];

const CROWN_RE = /(сооснователь|основатель|co-?founder|founder|владел[а-яё]*|собственник|мой бренд|моя компания|мой бизнес|собственн[а-яё]+ (бизнес|бренд)|свой (бренд|бизнес)|оборот[а-яё]*[^.\n]{0,30}\d)/i;
const PHONE_RE = /(\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/;
// Даты цифрами, время «15:00», «МСК». \b в JS не видит кириллицу, поэтому границы — явные.
// «4,8» и «12.5%» — не даты: после точки ровно две цифры, дальше не цифра и не запятая.
const MACHINE_DATE_RE = /(?<![\d.,])(0?[1-9]|[12]\d|3[01])\.(0[1-9]|1[0-2])(\.\d{2,4})?(?![\d,%])|(?<![\d:])([01]?\d|2[0-3]):[0-5]\d(?![\d:])|(?<![а-яёa-z])мск(?![а-яёa-z])/iu;
const MARKUP_RE = /<\/?think>|\*\*|^#{1,6}\s|^\s*[-*]\s|^\s*\d+\.\s|\{[^}]+\}|\[[^\]]*\]\(/m;
const QA_ECHO_RE = /(^|\n)\s*(вопрос|ответ)\s*:/i;

export function checkLetter(file, opts = {}) {
  const raw = readText(file);
  const { data: fm, body } = parseFrontmatter(raw);
  const text = stripInternal(body).trim();
  const vid = opts.vid ?? fm.vid ?? 'pismo';
  const lim = LIMITS[vid];
  if (!lim) throw new Error(`Неизвестный вид текста «${vid}». Нужно: pismo, chat или anketa.`);
  const r = new Report(`Проверка: ${lim.name} — ${path.basename(file)}`);

  if (!text) { r.error('Текст пустой.'); return r; }

  // 1. Длина
  const len = text.length;
  if (len > lim.max) r.error(`${len} ${plural(len, 'знак', 'знака', 'знаков')} при потолке ${lim.max} для «${lim.name}». Длинный текст не дочитывают и он палит нейросеть.`);
  else if (len < lim.min) r.warn(`${len} ${plural(len, 'знак', 'знака', 'знаков')} — короче ${lim.min}, выглядит небрежно.`);
  else r.ok(`Длина: ${len} ${plural(len, 'знак', 'знака', 'знаков')}.`);

  // 2. Связь и контакты
  if (PHONE_RE.test(text)) r.error('В тексте номер телефона. Если трубку вы не берёте — дайте мессенджер, а не номер. Отказ от звонка с одним лишь «давайте в Zoom» у нас убил пять диалогов из одиннадцати.');
  if (/в любое (удобное )?(вам )?время|подстроюсь под вас|ориентируйтесь на (своё|ваше) расписание/i.test(text)) r.error('Выбор времени отдан работодателю. Предлагайте 2–3 своих окна: так у нас два созвона встали в один день с буфером в полчаса.');
  if (/суббот|воскресен|выходн/i.test(text) && /созвон|встреч|собеседован|интервью/i.test(text)) r.warn('Созвон в выходные? Проверьте, что это ваше решение.');

  // 3. Машинные признаки
  if (MACHINE_DATE_RE.test(text)) r.error(`Машинная дата или время («${text.match(MACHINE_DATE_RE)[0]}»). Люди пишут «в среду в три».`);
  if (MARKUP_RE.test(text)) r.error(`Разметка или плейсхолдер в тексте («${text.match(MARKUP_RE)[0].trim()}»). В чате и форме hh это видно как мусор.`);
  if (QA_ECHO_RE.test(text)) r.error('Ответ повторяет вопрос («Вопрос: … Ответ: …»). Вопрос стоит у работодателя прямо над полем — так пишет только чат-бот.');
  const dashes = (text.match(/\s—\s/g) || []).length;
  if (dashes > 2) r.warn(`${dashes} тире-конструкций. Отдельные мысли — отдельными предложениями.`);
  const sentences = text.split(/(?<=[.!?…])\s+/).filter(Boolean);
  const longest = Math.max(...sentences.map((s) => s.length));
  if (longest > 220) r.warn(`Самое длинное предложение — ${longest} ${plural(longest, 'знак', 'знака', 'знаков')}. Одна мысль — одно предложение.`);
  const hello = text.split('\n')[0].trim().match(/^(здравствуйте|добрый день|доброе утро|добрый вечер)[!.,]?$/i);
  if (hello) r.warn(`Голое «${hello[0]}» первой строкой. Имя собеседника почти всегда известно: «Анна, добрый день». В идущей переписке второй раз не здороваются, в письме приветствие отдельной строкой не нужно.`);
  if (/^\s*(извините|прошу прощения|простите)/i.test(text)) r.warn('Начало с извинения снимает вашу позицию. Пауза в переписке — норма, отвечайте по делу с первого слова.');

  // 4. Выжженные фразы
  const own = opts.burntFile && fs.existsSync(opts.burntFile)
    ? readText(opts.burntFile).split('\n').map((s) => s.trim().toLowerCase()).filter(Boolean)
    : [];
  const low = text.toLowerCase();
  const burnt = [...BURNT, ...own].filter((p) => low.includes(p));
  for (const p of burnt) r.warn(`Выжженная фраза «${p}» — у нас такие уходили десятками одинаковых копий. Скажите то же своими словами.`);

  // 5. Встречный вопрос в чате
  if (vid === 'chat' && !/\?/.test(text) && !opts.noQuestion) r.warn('Нет встречного вопроса. У нас 86% ответов без вопроса заканчивали разговор: работодателю нечего написать, кроме «спасибо». Спросите про их задачу, а не про свою кандидатуру.');

  // 6. Корона и факты — нужны резюме и вакансия
  const vacPath = opts.vacancy ?? resolveFrom(file, fm.vakansiya);
  const resPath = opts.resume ?? resolveFrom(file, fm.rezyume);
  const factsPath = opts.facts ?? resolveFrom(file, fm.fakty);
  let vacText = '', rub = null, vacFm = {};
  if (vacPath && fs.existsSync(vacPath)) {
    const v = parseFrontmatter(readText(vacPath));
    vacFm = v.data; vacText = v.body; rub = parseSalary(v.data['вилка']);
    const name = String(v.data['название'] ?? '').toLowerCase();
    const founderRole = /основател|сооснователь|партн[её]р|co-?founder|\bceo\b|генеральн|директор/i.test(name);
    if (CROWN_RE.test(text) && !founderRole && !(rub && rub >= 400000)) {
      r.error(`«Корона» собственника или оборот («${text.match(CROWN_RE)[0]}») на вакансию ${rub ? `с вилкой ${Math.round(rub / 1000)} тыс.` : 'без вилки'}. Владелец большого бизнеса, идущий исполнителем, выглядит недостоверно. Опишите тот же опыт по роли.`);
    }
    const hooks = (vacText.match(/[А-ЯЁA-Z][а-яёa-z]{4,}|[а-яё]{7,}/g) || []).map((w) => w.toLowerCase());
    const shared = [...new Set(hooks)].filter((w) => low.includes(w)).length;
    if (vid === 'pismo' && shared < 3) r.warn('В письме почти нет слов из текста вакансии. Письмо должно быть про ЭТУ вакансию: одна конкретная деталь о задаче или компании.');
  } else if (vid === 'pismo') {
    r.warn('Не указана вакансия (поле `vakansiya` или --vakansiya) — «корона» и привязка к вакансии не проверены.');
  }

  const sources = [resPath, factsPath].filter((p) => p && fs.existsSync(p));
  if (sources.length) {
    const known = new Set();
    for (const s of sources) for (const n of factNumbers(stripInternal(parseFrontmatter(readText(s)).body))) known.add(n);
    for (const n of factNumbers(vacText)) known.add(n);
    const own = factNumbers(text);
    const missing = [...own].filter((n) => !known.has(n));
    if (missing.length) for (const n of missing) r.error(`Цифра ${fmtNumber(n)} не найдена ни в резюме, ни в банке фактов, ни в вакансии. Так у нас «8 из 10 регионов» превратились в «8 миллионов клиентов».`);
    else if (own.size) r.ok(own.size === 1 ? 'Единственная цифра прослеживается до источника.' : `Все цифры (${own.size}) прослеживаются до источника.`);
  } else {
    r.warn('Не указаны резюме или банк фактов (`rezyume`, `fakty`) — цифры не сверены. Это главная проверка: без неё отправлять нельзя.');
  }

  return r;
}

if (isMain(import.meta.url)) {
  const { pos, opt } = parseArgs(process.argv.slice(2));
  if (!pos[0]) {
    console.error('Использование: node tools/check-letter.mjs <черновик.md> [--vid pismo|chat|anketa] [--rezyume …] [--vakansiya …] [--fakty …] [--vyzhzhennye my/vyzhzhennye.txt] [--out …]');
    process.exit(2);
  }
  let rep;
  try {
    rep = checkLetter(pos[0], {
      vid: opt.vid, resume: opt.rezyume, vacancy: opt.vakansiya, facts: opt.fakty,
      burntFile: opt.vyzhzhennye ?? 'my/vyzhzhennye.txt', noQuestion: !!opt['bez-voprosa'],
    });
  } catch (e) {
    console.error(`Не смог прочитать: ${e.message}`);
    process.exit(2);
  }
  const md = rep.toMarkdown();
  if (opt.out) writeOut(opt.out, md);
  process.stdout.write(md);
  process.exit(rep.errors.length ? 1 : 0);
}

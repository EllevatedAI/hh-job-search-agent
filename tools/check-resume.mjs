#!/usr/bin/env node
// Проверка резюме-ветки перед выкладкой на hh. Ловит то, на чём мы реально теряли отклики:
// анонимное резюме, пустая зарплата, опыт, оборванный годы назад, «корона» в приглушённом
// резюме и цифры, которых нет в банке фактов.
//
//   node tools/check-resume.mjs my/rezyume/marketing.md
//   node tools/check-resume.mjs my/rezyume/marketing.md --fakty my/fakty.md --segodnya 2026-12-01 --out my/proverki/marketing.md
//
// Код выхода: 0 — ошибок нет, 1 — есть ❌, 2 — не смогли прочитать вход.

import fs from 'node:fs';
import path from 'node:path';
import {
  readText, parseFrontmatter, stripInternal, sections, findSection, factNumbers,
  parseJobs, monthsBetween, sameCompany, resolveFrom, parseArgs, isMain, writeOut, fmtNumber, plural, localDate,
} from './lib/md.mjs';
import { Report } from './lib/report.mjs';

const CROWN_RE = /(сооснователь|основатель|со-основатель|co-?founder|founder|\bceo\b|владел[а-яё]*|собственник|совладел[а-яё]*|мой бренд|моя компания|мой бизнес|собственн[а-яё]+ бизнес|собственн[а-яё]+ бренд|свой бренд|свой бизнес)/i;
const REVENUE_RE = /оборот[а-яё]*[^.\n]{0,40}\d|выручк[а-яё]*[^.\n]{0,40}\d/i;
const KITCHEN_RE = /(TODO|TBD|\{[^}]+\}|\[\[|<\/?think>|внутренн[а-яё]+ пометк|не уходит работодателю|внутренн[а-яё]+ заметк)/i;

export function checkResume(file, opts = {}) {
  const text = readText(file);
  const { data: fm, body: rawBody } = parseFrontmatter(text);
  const body = stripInternal(rawBody);
  const secs = sections(body);
  const today = opts.today instanceof Date ? opts.today : localDate(opts.today);
  const now = { y: today.getFullYear(), m: today.getMonth() + 1 };
  const r = new Report(`Проверка резюме: ${path.basename(file)}`);

  // 1. Настройки, которые на hh живут отдельно от текста и молча режут отклик
  const title = (body.match(/^#\s+(.+)$/m) || [])[1]?.trim();
  if (!title) r.error('Нет заголовка «# Желаемая должность» — это поле с самым большим весом в поиске hh.');
  else {
    const parts = title.split(/\s*[/,|]\s*/).filter(Boolean);
    if (parts.length > 2) r.warn(`Заголовок «${title}» обещает ${parts.length} роли сразу. Одно резюме — одна роль: смешанное позиционирование мы считаем главной причиной «диалогов без офферов».`);
    else r.ok(`Заголовок: «${title}».`);
  }

  if (fm['зарплата'] == null || fm['зарплата'] === '') r.error('Зарплата не указана (поле `зарплата`). На hh пустая зарплата — дефолт, а не выбор; у нас она была пустой у 12 резюме из 15.');
  else r.ok(`Зарплата: ${typeof fm['зарплата'] === 'number' ? fmtNumber(fm['зарплата']) : fm['зарплата']}.`);

  const format = String(fm['формат'] ?? '').toLowerCase();
  if (!format) r.error('Не указан формат работы (поле `формат`).');
  else if (/на месте|офис/.test(format)) r.warn('Формат «на месте работодателя» стоит на hh по умолчанию. У нас он оказался у 13 резюме из 15 без нашего выбора — убедитесь, что это ваше решение.');
  else r.ok(`Формат: ${fm['формат']}.`);

  if (fm['контакты_видны'] !== 'да') r.error('Контакты или ФИО скрыты (поле `контакты_видны` не «да»). Работодатель видит «Анонимного соискателя» без способа связи — каждый отклик превращается в спам.');
  else r.ok('ФИО и контакты видны работодателю.');
  if (fm['опыт_виден'] !== 'да') r.error('Опыт работы скрыт настройками (поле `опыт_виден` не «да»). Отклик без опыта не читают.');
  if (!fm['видимость']) r.warn('Не указана видимость резюме (поле `видимость`). «Всем» — вас находят рекрутеры и работает поднятие; «по ссылке» — несколько веток не висят у одного HR. Выберите сознательно.');

  // 2. Разделы
  const about = findSection(secs, 'о себе');
  if (!about || !about.trim()) r.error('Нет раздела «## О себе».');
  else {
    const len = about.trim().length;
    if (len < 200) r.warn(`«О себе» — ${len} ${plural(len, 'знак', 'знака', 'знаков')}. Это главный текст после заголовка, сюда же уводят стаж, который не помещается в опыт.`);
    else if (len > 2000) r.warn(`«О себе» — ${len} ${plural(len, 'знак', 'знака', 'знаков')}: длинно, до конца не дочитают.`);
    else r.ok(`«О себе»: ${len} ${plural(len, 'знак', 'знака', 'знаков')}.`);
  }
  const skills = findSection(secs, 'навыки', 'ключевые навыки');
  const skillCount = skills ? skills.split(/[,\n;]/).map((s) => s.replace(/^[-*\s]+/, '').trim()).filter(Boolean).length : 0;
  if (!skillCount) r.error('Нет раздела «## Навыки». Ключевые навыки — второе по весу поле в поиске hh.');
  else if (skillCount < 5) r.warn(`Навыков в списке: ${skillCount}, это мало. Берите формулировки дословно из вакансий своего сегмента.`);
  else r.ok(`Навыков в списке: ${skillCount}.`);
  if (!findSection(secs, 'образование')) r.warn('Нет раздела «## Образование».');

  // 3. Опыт
  const expText = findSection(secs, 'опыт') ?? '';
  const jobs = parseJobs(expText);
  if (!jobs.length) {
    r.error('Не нашёл ни одного места работы. Формат строки: `### Компания · Должность · 03.2021 — н.в.`');
  } else {
    const sorted = [...jobs].sort((a, b) => (b.end ? b.end.y * 12 + b.end.m : 1e9) - (a.end ? a.end.y * 12 + a.end.m : 1e9));
    const latest = sorted[0];
    const latestEnd = latest.end ?? now;
    const gap = monthsBetween(latestEnd, now);
    if (gap > 12) r.error(`Последнее место работы закончилось ${Math.floor(gap / 12)} г. ${gap % 12} мес. назад («${latest.company}»). Первый вопрос HR — «что вы делали всё это время?». Добавьте свежий опыт или объясните паузу в «О себе».`);
    else if (gap > 6) r.warn(`После последнего места работы прошло ${gap} мес. — подготовьте объяснение.`);
    else r.ok(`Опыт доведён до ${latest.end ? `${String(latest.end.m).padStart(2, '0')}.${latest.end.y}` : 'настоящего времени'}.`);

    const chrono = [...jobs].sort((a, b) => (a.start.y * 12 + a.start.m) - (b.start.y * 12 + b.start.m));
    for (let i = 1; i < chrono.length; i++) {
      const prevEnd = chrono.slice(0, i).map((j) => j.end ?? now).reduce((m, e) => (e.y * 12 + e.m > m.y * 12 + m.m ? e : m));
      const hole = monthsBetween(prevEnd, chrono[i].start);
      if (hole > 6) r.warn(`Пробел ${hole} мес. перед «${chrono[i].company}». Если он настоящий — объясните одной фразой, если нет — сверьте даты с банком фактов.`);
    }

    const len = (j) => j.bullets.join(' ').length;
    const recent = jobs.filter((j) => monthsBetween(j.end ?? now, now) <= 60);
    const old = jobs.filter((j) => monthsBetween(j.end ?? now, now) > 120);
    const recentMax = Math.max(0, ...recent.map(len));
    for (const j of old) {
      if (len(j) > recentMax && len(j) > 0) r.warn(`Инверсия объёма: «${j.company}» (закончилось больше 10 лет назад) описано подробнее, чем любое свежее место. Свежее — детально, старое — одной-двумя строками.`);
      if (j.bullets.length > 3) r.warn(`«${j.company}»: ${j.bullets.length} пунктов на опыт старше 10 лет — сожмите до 1–3.`);
    }
    for (const j of recent) {
      if (!j.bullets.length) r.error(`«${j.company}»: свежее место без единого пункта.`);
      else if (!j.bullets.some((b) => /\d/.test(b))) r.warn(`«${j.company}»: ни одного пункта с цифрой. Формула пункта — действие → контекст → результат в цифрах.`);
    }

    // 4. Корона в приглушённом резюме
    const level = String(fm['уровень'] ?? '').toLowerCase();
    if (level.startsWith('приглуш')) {
      const crownHits = [];
      for (const j of jobs) {
        if (CROWN_RE.test(j.raw)) crownHits.push(`заголовок места «${j.raw}»`);
        for (const b of j.bullets) if (CROWN_RE.test(b) || REVENUE_RE.test(b)) crownHits.push(`пункт «${b.slice(0, 70)}…»`);
      }
      if (about && (CROWN_RE.test(about) || REVENUE_RE.test(about))) crownHits.push('раздел «О себе»');
      if (title && CROWN_RE.test(title)) crownHits.push('заголовок');
      if (crownHits.length) {
        for (const h of crownHits) r.error(`Приглушённое резюме, но «корона» собственника или оборот: ${h}. Опишите тот же опыт по роли, а не по владению.`);
      } else r.ok('Приглушённое резюме без «короны» и цифр оборота.');
    } else if (!level) {
      r.warn('Не указан уровень (поле `уровень`: «приглушённое» или «полное»). От него зависит, проверять ли «корону».');
    }

    // 5. Сверка с банком фактов
    const factsPath = opts.facts ?? resolveFrom(file, fm['факты']);
    if (!factsPath) r.warn('Не указан банк фактов (поле `факты` или --fakty) — цифры и даты не сверены.');
    else if (!fs.existsSync(factsPath)) r.error(`Банк фактов не найден: ${factsPath}`);
    else {
      const factsText = readText(factsPath);
      const factNums = factNumbers(factsText);
      const resumeNums = factNumbers(body.replace(/^#\s+.+$/m, ''));
      const missing = [...resumeNums].filter((n) => !factNums.has(n));
      if (missing.length) for (const n of missing) r.error(`Цифра ${fmtNumber(n)} есть в резюме, но её нет в банке фактов. Либо внесите её туда с источником, либо уберите — на собеседовании спросят ровно про неё.`);
      else if (resumeNums.size) r.ok(resumeNums.size === 1 ? 'Единственная цифра в резюме есть в банке фактов.' : `Все цифры резюме (${resumeNums.size}) есть в банке фактов.`);
      else r.warn('В резюме нет ни одной цифры. Достижения без цифр читаются как обязанности.');

      const factJobs = parseJobs(factsText);
      // Место из банка, которое свежее последнего места в резюме, — опыт «обрывается» по ошибке.
      const endKey = (x) => (x.end ? x.end.y * 12 + x.end.m : 1e9);
      const resumeLatest = Math.max(...jobs.map(endKey));
      for (const f of factJobs) {
        if (endKey(f) > resumeLatest && !jobs.some((j) => sameCompany(j.company, f.company))) {
          r.error(`В банке фактов есть место свежее последнего в резюме: «${f.company}» (${String(f.start.m).padStart(2, '0')}.${f.start.y} — ${f.end ? `${String(f.end.m).padStart(2, '0')}.${f.end.y}` : 'н.в.'}). Без него опыт обрывается.`);
        }
      }
      for (const j of jobs) {
        const f = factJobs.find((x) => sameCompany(x.company, j.company));
        if (!f) { r.error(`Места работы «${j.company}» нет в банке фактов.`); continue; }
        const d = (x) => (x ? `${String(x.m).padStart(2, '0')}.${x.y}` : 'н.в.');
        if (d(f.start) !== d(j.start) || d(f.end) !== d(j.end)) r.error(`«${j.company}»: даты ${d(j.start)} — ${d(j.end)} не совпадают с банком фактов (${d(f.start)} — ${d(f.end)}).`);
      }
    }
  }

  // 6. Внутренняя кухня и объём
  const leak = body.match(KITCHEN_RE);
  if (leak) r.error(`В тексте осталась внутренняя пометка или плейсхолдер: «${leak[0]}». Пометки для себя — только строками, начинающимися с «>».`);
  const total = body.length;
  if (total > 9000) r.warn(`Резюме — ${total} знаков, это больше двух страниц.`);

  return r;
}

if (isMain(import.meta.url)) {
  const { pos, opt } = parseArgs(process.argv.slice(2));
  if (!pos[0]) {
    console.error('Использование: node tools/check-resume.mjs <резюме.md> [--fakty <банк-фактов.md>] [--segodnya ГГГГ-ММ-ДД] [--out <отчёт.md>]');
    process.exit(2);
  }
  let rep;
  try {
    rep = checkResume(pos[0], { facts: opt.fakty, today: opt.segodnya });
  } catch (e) {
    console.error(`Не смог прочитать: ${e.message}`);
    process.exit(2);
  }
  const md = rep.toMarkdown();
  if (opt.out) writeOut(opt.out, md);
  process.stdout.write(md);
  process.exit(rep.errors.length ? 1 : 0);
}

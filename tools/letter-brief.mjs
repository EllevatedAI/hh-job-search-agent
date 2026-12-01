#!/usr/bin/env node
// Бриф для письма: собирает в один файл всё, что агенту нужно, чтобы написать сопроводительное
// под конкретную вакансию, — текст вакансии, резюме-ветку, банк фактов, правила тона и заход.
// Сам ничего не пишет и никуда не отправляет: письмо пишет агент по брифу, проверяет
// tools/check-letter.mjs, отправляет человек.
//
//   node tools/letter-brief.mjs my/vakansii/romashka.md my/rezyume/marketing.md --fakty my/fakty.md
//   → my/pisma/<дата>-<вакансия>.brief.md   и пустой черновик my/pisma/<дата>-<вакансия>.md с шапкой
//
// Код выхода: 0 — бриф собран, 2 — не смогли прочитать вход.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readText, parseFrontmatter, stripInternal, parseArgs, isMain, writeOut, localDate, isoLocal } from './lib/md.mjs';
import { parseSalary } from './score-vacancies.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Заголовки вложенных документов опускаем на два уровня, чтобы разделы брифа оставались главными.
const demote = (t) => t.replace(/^(#{1,6}) /gm, (m, h) => '#'.repeat(Math.min(h.length + 2, 6)) + ' ');

function pickApproach(vacFm, resFm, rub) {
  const level = String(resFm['уровень'] ?? '').toLowerCase();
  if (level.startsWith('приглуш')) return 'E — мост через смежный опыт';
  if (rub && rub >= 400000) return 'A — цифра в лоб';
  return 'B — решаю вашу задачу';
}

export function buildBrief(vacPath, resPath, opts = {}) {
  const vac = parseFrontmatter(readText(vacPath));
  const res = parseFrontmatter(readText(resPath));
  const factsPath = opts.facts ?? (res.data['факты'] ? path.resolve(path.dirname(resPath), res.data['факты']) : null);
  const facts = factsPath && fs.existsSync(factsPath) ? readText(factsPath) : null;
  const voicePath = path.join(ROOT, 'docs', 'golos.md');
  const voice = fs.existsSync(voicePath) ? readText(voicePath) : '';
  const rub = parseSalary(vac.data['вилка']);
  const crownAllowed = !!(rub && rub >= 400000) || /основател|партн[её]р|co-?founder|\bceo\b/i.test(String(vac.data['название'] ?? ''));
  const approach = pickApproach(vac.data, res.data, rub);

  return `# Бриф письма: ${vac.data['название'] ?? path.basename(vacPath)} · ${vac.data['работодатель'] ?? ''}

## Задача
Написать сопроводительное письмо на эту вакансию от лица соискателя по резюме-ветке ниже.
Письмо пишет агент, проверяет \`node tools/check-letter.mjs\`, отправляет человек руками на hh.

## Рамки
- Длина: 350–550 знаков (короткое) или 700–1000 (длинное). Короче — лучше.
- Заход: **${approach}** (описание заходов — docs/shagi/08-pismo.md).
- «Корона» собственника и цифры оборота: **${crownAllowed ? 'можно — вакансия от 400 тыс. или фаундерская роль' : 'нельзя — вилка ниже 400 тыс. или не указана; опыт описывать по роли'}**.
- Любая цифра, компания, технология в письме — дословно из резюме, банка фактов или текста вакансии.
  Факта не хватает — писать обобщённо. Выдумывать нельзя ничего.
- Одна конкретная деталь из текста вакансии: про их задачу или компанию.
- Без приветствия «Добрый день!» отдельной строкой, без подписи с телефоном, без списков и markdown.
- Если вакансия при чтении целиком оказалась не вашей — не пишите письмо, а впишите причину
  в шапку черновика полем \`skip:\`.

## Правила тона
${voice ? demote(voice.replace(/^#.*\n/, '')).trim() : '(файл docs/golos.md не найден)'}

## Вакансия
${['название', 'работодатель', 'вилка', 'откликов', 'опубликована', 'ссылка'].map((k) => vac.data[k] != null ? `- ${k}: ${vac.data[k]}` : '').filter(Boolean).join('\n')}

${demote(vac.body).trim()}

## Резюме-ветка
${demote(stripInternal(res.body)).trim()}

## Банк фактов
${facts ? demote(stripInternal(parseFrontmatter(facts).body)).trim() : '(не указан — цифры в письмо не брать)'}
`;
}

if (isMain(import.meta.url)) {
  const { pos, opt } = parseArgs(process.argv.slice(2));
  if (pos.length < 2) {
    console.error('Использование: node tools/letter-brief.mjs <вакансия.md> <резюме.md> [--fakty <банк-фактов.md>] [--papka my/pisma]');
    process.exit(2);
  }
  try {
    const [vacPath, resPath] = pos;
    const brief = buildBrief(vacPath, resPath, { facts: opt.fakty });
    const dir = opt.papka ?? path.join(path.dirname(path.dirname(path.resolve(vacPath))), 'pisma');
    const date = isoLocal(localDate(opt.segodnya));
    const slug = path.basename(vacPath, '.md');
    const briefFile = path.join(dir, `${date}-${slug}.brief.md`);
    const draftFile = path.join(dir, `${date}-${slug}.md`);
    writeOut(briefFile, brief);
    if (!fs.existsSync(draftFile)) {
      const rel = (p) => path.relative(dir, path.resolve(p)).replace(/\\/g, '/');
      const head = ['---', 'vid: pismo', `vakansiya: ${rel(vacPath)}`, `rezyume: ${rel(resPath)}`];
      if (opt.fakty) head.push(`fakty: ${rel(opt.fakty)}`);
      head.push('---', '', '');
      writeOut(draftFile, head.join('\n'));
    }
    const show = (p) => path.relative(process.cwd(), p).replace(/\\/g, '/');
    console.log(`Бриф: ${show(briefFile)}\nЧерновик: ${show(draftFile)}\nДальше: агент пишет письмо в черновик → node tools/check-letter.mjs ${show(draftFile)}`);
  } catch (e) {
    console.error(`Не смог прочитать: ${e.message}`);
    process.exit(2);
  }
}

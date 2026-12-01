// Тесты помощников: node --test tests/
// Каждый тест — реальная ошибка, на которой мы теряли отклики.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkResume } from '../tools/check-resume.mjs';
import { checkLetter } from '../tools/check-letter.mjs';
import { parseSalary, scoreVacancy, loadConfig, rankVacancies } from '../tools/score-vacancies.mjs';
import { factNumbers, parseJobs } from '../tools/lib/md.mjs';
import { mdToHtml } from '../tools/md-to-pdf.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-agent-test-'));
const put = (name, text) => { const f = path.join(tmp, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const TODAY = '2026-12-01';

const FACTS = put('fakty.md', `# Банк фактов
## Опыт
### ООО «Ромашка» · Менеджер маркетплейсов · 03.2023 — н.в.
- Вывел магазин на 4,8 рейтинга и 12 000 отзывов
- Снизил ДРР с 18 до 11 процентов
### Лютик · Маркетолог · 01.2019 — 02.2023
- Канал в Telegram с нуля до 10 000 подписчиков
`);

const goodResume = (over = '') => `---
зарплата: 200000
формат: удалённо
видимость: всем
контакты_видны: да
опыт_виден: да
уровень: приглушённое
факты: fakty.md
${over}---
# Менеджер маркетплейсов

## О себе
Менеджер маркетплейсов с опытом полного цикла на Wildberries. Веду карточки, рекламу и юнит-экономику по каждому товару. Слежу за рейтингом и отзывами, считаю ДРР каждый день, автоматизирую отчётность. Работаю на результат в цифрах и рутину отдаю автоматизации.

## Опыт
### Ромашка · Менеджер маркетплейсов · 03.2023 — н.в.
- Вывел магазин на 4,8 рейтинга и 12 000 отзывов
- Снизил ДРР с 18 до 11 процентов
### Лютик · Маркетолог · 01.2019 — 02.2023
- Канал в Telegram с нуля до 10 000 подписчиков

## Навыки
Wildberries, Ozon, юнит-экономика, ДРР, SEO карточек, Excel

## Образование
Университет, экономика, 2008
`;

test('чистое резюме проходит без ошибок', () => {
  const r = checkResume(put('ok.md', goodResume()), { today: TODAY });
  assert.deepEqual(r.errors.map((e) => e.msg), []);
});

test('пустая зарплата и скрытые контакты — брак', () => {
  const f = put('anon.md', goodResume().replace('зарплата: 200000', 'зарплата:').replace('контакты_видны: да', 'контакты_видны: нет'));
  const msgs = checkResume(f, { today: TODAY }).errors.map((e) => e.msg).join('\n');
  assert.match(msgs, /Зарплата не указана/);
  assert.match(msgs, /Анонимного соискателя/);
});

test('опыт, оборванный годы назад, — брак', () => {
  const f = put('old.md', goodResume().replace('03.2023 — н.в.', '03.2020 — 06.2022').replace('01.2019 — 02.2023', '01.2019 — 02.2020'));
  const r = checkResume(f, { today: TODAY, facts: put('fakty-old.md', fs.readFileSync(FACTS, 'utf8').replace('03.2023 — н.в.', '03.2020 — 06.2022').replace('01.2019 — 02.2023', '01.2019 — 02.2020')) });
  assert.ok(r.errors.some((e) => /закончилось 4 г/.test(e.msg)), r.toMarkdown());
});

test('корона в приглушённом резюме — брак', () => {
  const f = put('crown.md', goodResume().replace('Менеджер маркетплейсов с опытом', 'Основатель бренда с оборотом 300 млн, менеджер маркетплейсов с опытом'));
  const msgs = checkResume(f, { today: TODAY }).errors.map((e) => e.msg).join('\n');
  assert.match(msgs, /корона/i);
});

test('цифра не из банка фактов — брак', () => {
  const f = put('fake.md', goodResume().replace('12 000 отзывов', '50 000 отзывов'));
  const msgs = checkResume(f, { today: TODAY }).errors.map((e) => e.msg).join('\n');
  assert.match(msgs, /50 000/);
});

test('даты места работы расходятся с банком фактов — брак', () => {
  const f = put('dates.md', goodResume().replace('01.2019 — 02.2023', '01.2018 — 02.2023'));
  const msgs = checkResume(f, { today: TODAY }).errors.map((e) => e.msg).join('\n');
  assert.match(msgs, /Лютик.*не совпадают/);
});

test('место из банка свежее последнего в резюме — брак', () => {
  const f = put('missing-job.md', goodResume().replace(/### Ромашка[\s\S]*?(?=### Лютик)/, ''));
  const msgs = checkResume(f, { today: TODAY }).errors.map((e) => e.msg).join('\n');
  assert.match(msgs, /свежее последнего.*Ромашка/);
});

test('пометки «>» не уходят в проверку текста, но плейсхолдер в тексте ловится', () => {
  const ok = put('note.md', goodResume().replace('## Навыки', '> внутренняя пометка: TODO переписать\n\n## Навыки'));
  assert.equal(checkResume(ok, { today: TODAY }).errors.length, 0);
  const bad = put('ph.md', goodResume().replace('Работаю на результат', 'Работаю на {результат}'));
  assert.ok(checkResume(bad, { today: TODAY }).errors.some((e) => /плейсхолдер/.test(e.msg)));
});

test('цифры: даты не считаются фактами, тысячи склеиваются', () => {
  const n = factNumbers('С 03.2021 по 2024 год вырос до 1 000 000 товаров, 12/15 городов, 4,8 рейтинг, 3 года');
  assert.ok(n.has('1000000'));
  assert.ok(n.has('12') && n.has('15'));
  assert.ok(!n.has('2024') && !n.has('2021'));
  assert.ok(!n.has('3'));
  assert.ok(n.has('4.8'), 'дробные проверяются всегда');
  const p = factNumbers('Звоните +7 (900) 123-45-67, сайт https://example.ru/123456');
  assert.equal(p.size, 0, 'телефон и ссылка — не факты');
});

test('письмо: дробная цифра не из источника — брак', () => {
  const r = checkLetter(letter(BASE.replace('4,8 рейтинга', '4,9 рейтинга')));
  assert.ok(r.errors.some((e) => /4,9/.test(e.msg)), r.toMarkdown());
});

test('места работы разбираются из заголовков ###', () => {
  const jobs = parseJobs('### Ромашка · Менеджер · 03.2023 — н.в.\n- пункт\n### Лютик · Маркетолог · 01.2019 — 02.2023\n- пункт 2');
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].end, null);
  assert.deepEqual(jobs[1].end, { m: 2, y: 2023 });
});

test('вилка: диапазон, «от», тысячи, валюта', () => {
  assert.equal(parseSalary('150 000 – 250 000 ₽'), 200000);
  assert.equal(parseSalary('от 300 000 ₽'), 300000);
  assert.equal(parseSalary('до 250 тыс.'), 250000);
  assert.equal(parseSalary('3 000 – 5 000 $', { '$': 90 }), 360000);
  assert.equal(parseSalary(''), null);
});

const cfg = loadConfig();
const today = new Date(TODAY);
const vac = (o) => ({ nazvanie: 'Менеджер маркетплейсов', text: 'Ведение кабинета Wildberries', segment: '', vilka: '200 000 ₽', otklikov: 20, opublikovana: TODAY, ...o });

test('отбор: свежая с вилкой и малой конкуренцией проходит порог', () => {
  const r = scoreVacancy(vac({}), cfg, today);
  assert.ok(!r.stop);
  assert.ok(r.score >= cfg.porog, `балл ${r.score}`);
});

test('отбор: стоп-правила срабатывают до баллов', () => {
  assert.match(scoreVacancy(vac({ text: 'Оплата: только процент от продаж' }), cfg, today).stop, /процент/);
  assert.match(scoreVacancy(vac({ nazvanie: 'Помощник руководителя проекта' }), cfg, today).stop, /помощник/);
  assert.match(scoreVacancy(vac({ otklikov: 1500 }), cfg, today).stop, /давка/);
  assert.match(scoreVacancy(vac({ opublikovana: '2026-11-20' }), cfg, today).stop, /окно/);
});

test('отбор: дорогая вакансия живёт дольше обычной', () => {
  const old = '2026-11-22';
  assert.ok(scoreVacancy(vac({ opublikovana: old }), cfg, today).stop);
  assert.ok(!scoreVacancy(vac({ opublikovana: old, vilka: '600 000 ₽' }), cfg, today).stop);
});

test('отбор: молчащая вилка у топ-роли не штрафуется', () => {
  const c = { ...cfg, top_segmenty: ['cto'] };
  const a = scoreVacancy(vac({ vilka: '', segment: 'cto' }), c, today).score;
  const b = scoreVacancy(vac({ vilka: '', segment: 'pm' }), c, today).score;
  assert.equal(a - b, 12);
});

test('отбор: папка с карточками сортируется по баллу', () => {
  const dir = path.join(tmp, 'vak');
  put('vak/a.md', '---\nназвание: A\nвилка: 600 000 ₽\nоткликов: 15\nопубликована: 2026-12-01\n---\nтекст');
  put('vak/b.md', '---\nназвание: B\nвилка: 150 000 ₽\nоткликов: 300\nопубликована: 2026-11-29\n---\nтекст');
  put('vak/c.md', '---\nназвание: C\nвилка: 200 000 ₽\nоткликов: 5\nопубликована: 2026-12-01\n---\nсетевой маркетинг');
  const res = rankVacancies(dir, cfg, today);
  assert.equal(res.passed[0].v.nazvanie, 'A');
  assert.equal(res.stopped[0].v.nazvanie, 'C');
});

const VAC = put('vak-check.md', '---\nназвание: Менеджер маркетплейсов\nработодатель: Ромашка\nвилка: 180 000 ₽\n---\nИщем менеджера для развития магазина на Wildberries: карточки, реклама, юнит-экономика, работа с отзывами и рейтингом.');
const RES = put('res-check.md', goodResume());
const letter = (t, vid = 'pismo') => put(`l-${Math.random().toString(36).slice(2)}.md`, `---\nvid: ${vid}\nvakansiya: vak-check.md\nrezyume: res-check.md\nfakty: fakty.md\n---\n${t}`);
const BASE = 'Развиваю магазин на Wildberries уже несколько лет. Вывел его на 4,8 рейтинга и 12 000 отзывов, снизил ДРР с 18 до 11 процентов. Карточки, реклама и юнит-экономика по каждому товару — моя ежедневная работа. Вижу, что вам важны отзывы и рейтинг магазина, это ровно то, чем я занимаюсь каждый день. Расскажите, какой сейчас ДРР у вашего магазина и что мешает его снизить?';

test('письмо: чистое проходит', () => {
  const r = checkLetter(letter(BASE));
  assert.deepEqual(r.errors.map((e) => e.msg), []);
});

test('письмо: выдуманная цифра — брак', () => {
  const r = checkLetter(letter(BASE.replace('12 000 отзывов', '12 миллионов пользователей').replace('12 000', '12 000 000')));
  assert.ok(r.errors.some((e) => /не найдена/.test(e.msg)), r.toMarkdown());
});

test('письмо: телефон, машинная дата, разметка нейросети — брак', () => {
  const msgs = checkLetter(letter(BASE + ' Звоните +7 (900) 123-45-67, созвон 29.07 в 15:00 </think>')).errors.map((e) => e.msg).join('\n');
  assert.match(msgs, /телефон/);
  assert.match(msgs, /Машинная дата/);
  assert.match(msgs, /Разметка/);
});

test('письмо: корона на вакансию 180 тыс. — брак', () => {
  const r = checkLetter(letter('Я основатель своего бренда. ' + BASE));
  assert.ok(r.errors.some((e) => /Корона/.test(e.msg)), r.toMarkdown());
});

test('анкета: ответ повторяет вопрос — брак', () => {
  const r = checkLetter(letter('1. У вас есть опыт работы с маркетплейсами?\nОтвет: Да, больше трёх лет.', 'anketa'));
  assert.ok(r.errors.some((e) => /повторяет вопрос/.test(e.msg)), r.toMarkdown());
});

test('чат: без встречного вопроса и с выжженной фразой — предупреждения', () => {
  const r = checkLetter(letter('Анна, добрый день. Да, удалённый формат подходит. Если нужно что-то ещё — пишите, я на связи.', 'chat'));
  const w = r.warnings.map((e) => e.msg).join('\n');
  assert.match(w, /встречного вопроса/);
  assert.match(w, /Выжженная фраза/);
});

test('PDF: пометки и шапка вырезаются, разметка превращается в HTML', () => {
  const html = mdToHtml('---\nзарплата: 1\n---\n# Имя\n> пометка для себя\n## Опыт\n- **жирный** пункт');
  assert.ok(!html.includes('пометка для себя'));
  assert.ok(!html.includes('зарплата'));
  assert.ok(html.includes('<h1>Имя</h1>') && html.includes('<b>жирный</b>'));
});

test('дата из --segodnya — местная полночь, без сдвига на день и месяц', async () => {
  const { localDate, isoLocal } = await import('../tools/lib/md.mjs');
  const d = localDate('2026-12-01');
  assert.equal(d.getMonth(), 11);
  assert.equal(d.getDate(), 1);
  assert.equal(isoLocal(d), '2026-12-01');
  assert.throws(() => localDate('01.12.2026'));
});

test('письмо: машинное время ловится, дроби и проценты — нет', () => {
  const bad = checkLetter(letter(BASE + '\nСозвонимся завтра в 15:00 МСК?'));
  assert.ok(bad.errors.some((e) => /Машинная дата/.test(e.msg)), bad.toMarkdown());
  const ok = checkLetter(letter(BASE));
  assert.ok(!ok.errors.some((e) => /Машинная дата/.test(e.msg)), ok.toMarkdown());
});

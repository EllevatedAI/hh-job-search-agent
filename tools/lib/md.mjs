// Разбор markdown-файлов шаблона: шапка (frontmatter), разделы, цифры, места работы.
// Без зависимостей: шапка — плоские пары «ключ: значение», этого хватает всем файлам шаблона.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Файл запущен напрямую (`node tools/x.mjs`), а не импортирован тестом.
export function isMain(metaUrl) {
  return !!process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === metaUrl;
}

export function writeOut(file, text) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, text);
}

export function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

export function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { data: {}, body: text };
  const data = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([\p{L}\p{N}_-]+)\s*:\s*(.*)$/u);
    if (!kv) continue;
    data[kv[1]] = parseValue(kv[2].trim());
  }
  return { data, body: text.slice(m[0].length) };
}

function parseValue(v) {
  v = v.replace(/\s+#.*$/, '').trim(); // комментарий в конце строки шапки
  if (v === '' || v === 'null' || v === '~') return null;
  const unq = v.replace(/^["'](.*)["']$/, '$1');
  if (unq !== v) return unq;
  const num = v.replace(/[\s\u00a0\u202f]/g, '');
  if (/^-?\d+(\.\d+)?$/.test(num)) return Number(num);
  return v;
}

// Строки-пометки «> ...» — внутренние заметки соискателя, работодателю не уходят.
export function stripInternal(body) {
  return body.split('\n').filter((l) => !l.trim().startsWith('>')).join('\n');
}

// Разделы второго уровня: { 'о себе': '...', 'опыт': '...' }. Ключ — заголовок в нижнем регистре.
export function sections(body) {
  const out = {};
  let cur = null;
  for (const line of body.split('\n')) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) { cur = h[1].toLowerCase(); out[cur] = ''; continue; }
    if (cur !== null) out[cur] += line + '\n';
  }
  return out;
}

export function findSection(secs, ...names) {
  for (const key of Object.keys(secs)) {
    if (names.some((n) => key.startsWith(n))) return secs[key];
  }
  return null;
}

// Даты вида 03.2021, 2021, 15.03.2021 вырезаются до поиска цифр: это не факты-достижения.
const DATE_RE = /\b\d{1,2}\.\d{1,2}\.\d{2,4}\b|\b\d{2}\.\d{4}\b|\b(19[5-9]\d|20[0-4]\d)\b/g;

// Телефоны и ссылки — не факты, их цифры в проверку не берём.
const PHONE_RE = /(\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/g;
const URL_RE = /https?:\/\/\S+/g;

// Цифры-факты из текста: «1 000 000», «300+», «4,8», «12/15». Целые меньше 10 не берём:
// «2 раза в неделю», «3 года» — это шум. Дробные берём всегда: «4,8 рейтинга» — утверждение.
export function factNumbers(text) {
  const clean = text.replace(URL_RE, ' ').replace(PHONE_RE, ' ').replace(DATE_RE, ' ');
  const out = new Set();
  const re = /\d[\d\u00a0\u202f ]*(?:[.,]\d+)?/g;
  for (const m of clean.matchAll(re)) {
    let t = m[0].replace(/[\s\u00a0\u202f]+$/, '');
    // «1 000 000» склеиваем, а «12 15» (два числа через пробел) — разделяем по группам не из трёх цифр
    const parts = t.split(/[\s\u00a0\u202f]+/);
    const groups = [parts[0]];
    for (const p of parts.slice(1)) {
      if (/^\d{3}([.,]\d+)?$/.test(p)) groups[groups.length - 1] += p; else groups.push(p);
    }
    for (const g of groups) {
      const n = normNumber(g);
      if (n && (Number(n) >= 10 || n.includes('.'))) out.add(n);
    }
  }
  return out;
}

export function normNumber(s) {
  const n = String(s).replace(/[\s\u00a0\u202f+]/g, '').replace(',', '.').replace(/\.$/, '');
  if (!/^\d+(\.\d+)?$/.test(n)) return null;
  return String(Number(n));
}

// «2026-12-01» → полночь по МЕСТНОМУ времени. new Date('2026-12-01') даёт полночь UTC,
// и восточнее Гринвича getMonth() уже местный — месяц и день «уезжают».
export function localDate(s) {
  if (!s) { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error(`Дата «${s}» — нужен формат ГГГГ-ММ-ДД`);
  return new Date(+m[1], +m[2] - 1, +m[3]);
}

export function isoLocal(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// «12000» → «12 000», «4.8» → «4,8» — для сообщений человеку, обычными пробелами.
export function fmtNumber(n) {
  const [int, frac] = String(n).split('.');
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (frac ? ',' + frac : '');
}

// plural(5, 'цифра', 'цифры', 'цифр') → 'цифр'
export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

// Места работы: строки «**Компания · Роль · 03.2021 — н.в.**» или «### Компания · Роль · ...».
const PERIOD_RE = /(\d{2})\.(\d{4})\s*[—–-]\s*(н\.?\s?в\.?|по настоящее время|настоящее время|\d{2}\.\d{4})/i;

export function parseJobs(text) {
  const jobs = [];
  let cur = null;
  for (const line of text.split('\n')) {
    const head = line.match(/^\s*(?:###\s+(.+)|\*\*(.+?)\*\*\s*$)/);
    if (head) {
      const raw = (head[1] || head[2]).trim();
      const period = raw.match(PERIOD_RE);
      if (period) {
        const segs = raw.split(/\s+·\s+/);
        cur = {
          raw,
          company: segs[0].trim(),
          role: segs.length > 2 ? segs[1].trim() : '',
          start: { m: +period[1], y: +period[2] },
          end: /^\d/.test(period[3]) ? { m: +period[3].slice(0, 2), y: +period[3].slice(3) } : null,
          bullets: [],
        };
        jobs.push(cur);
        continue;
      }
    }
    if (cur && /^\s*[-*]\s+\S/.test(line)) cur.bullets.push(line.replace(/^\s*[-*]\s+/, '').trim());
  }
  return jobs;
}

export function monthsBetween(a, b) {
  return (b.y - a.y) * 12 + (b.m - a.m);
}

// Сравнение названий компаний по корню: «Ромашка» и «ООО «Ромашка» (маркетплейсы)» — одно место.
export function companyRoot(name) {
  return String(name)
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/\b(ооо|ао|пао|зао|ип|llc|ltd|inc)\b/g, ' ')
    .replace(/[«»"'.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sameCompany(a, b) {
  const x = companyRoot(a), y = companyRoot(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

export function resolveFrom(file, rel) {
  if (!rel) return null;
  return path.isAbsolute(rel) ? rel : path.resolve(path.dirname(file), rel);
}

// Простой разбор аргументов: позиционные + --ключ значение + --флаг.
export function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { opt[key] = next; i++; } else opt[key] = true;
    } else pos.push(a);
  }
  return { pos, opt };
}

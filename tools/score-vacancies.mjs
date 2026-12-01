#!/usr/bin/env node
// Оценка вакансий: жёсткие отсечки, потом балл и рейтинг с объяснением каждого балла.
// Вход — папка с карточками вакансий (по файлу на вакансию, формат — templates/vakansiya.md).
//
//   node tools/score-vacancies.mjs my/vakansii --segodnya 2026-12-01
//   node tools/score-vacancies.mjs my/vakansii --config my/otbor.json --out my/proverki/otbor.md
//
// Код выхода: 0 — отчёт собран, 2 — не смогли прочитать вход.

import fs from 'node:fs';
import path from 'node:path';
import { readText, parseFrontmatter, parseArgs, isMain, writeOut, localDate, isoLocal } from './lib/md.mjs';
import { DEFAULTS } from './lib/scoring-defaults.mjs';

export function loadConfig(file) {
  if (!file) return { ...DEFAULTS };
  const own = JSON.parse(readText(file));
  return { ...DEFAULTS, ...own };
}

// «150 000 – 250 000 ₽», «от 200 000», «до 300 тыс.», «6 000–12 000 $» → точка в рублях
export function parseSalary(raw, kursy = DEFAULTS.kursy) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number') return raw;
  const s = String(raw).toLowerCase().replace(/[\u00a0\u202f]/g, ' ');
  let cur = 1;
  for (const [sym, rate] of Object.entries(kursy)) if (s.includes(sym) || s.includes(sym === '$' ? 'usd' : 'eur')) cur = rate;
  const k = /тыс|k\b|к\b/.test(s) ? 1000 : 1;
  const nums = [...s.matchAll(/\d[\d ]*(?:[.,]\d+)?/g)]
    .map((m) => Number(m[0].replace(/ /g, '').replace(',', '.')))
    .filter((n) => n > 0);
  if (!nums.length) return null;
  const point = nums.length >= 2 ? (nums[0] + nums[1]) / 2 : nums[0];
  return Math.round(point * k * cur);
}

export function ageDays(published, today) {
  if (!published) return null;
  let p;
  try { p = localDate(String(published).slice(0, 10)); } catch { return null; }
  if (Number.isNaN(p.getTime())) return null;
  return Math.max(0, Math.floor((today - p) / 86400000));
}

function stopRules(cfg) {
  return [...cfg.stop, ...(cfg.stop_svoi || [])].map((r) => ({ ...r, rx: new RegExp(r.re, 'i') }));
}

export function scoreVacancy(v, cfg, today) {
  const why = [];
  const rub = parseSalary(v.vilka, cfg.kursy);
  const trusted = rub != null && rub <= cfg.potolok_doveriya;
  const dorogaya = trusted && rub >= cfg.dorogaya_ot;
  const age = ageDays(v.opublikovana, today);
  const responses = v.otklikov == null || v.otklikov === '' ? null : Number(v.otklikov);

  // 1. Жёсткие отсечки — до баллов, с причиной словами
  for (const r of stopRules(cfg)) {
    const target = r.po_nazvaniyu ? v.nazvanie : `${v.nazvanie}\n${v.text}`;
    if (r.rx.test(target || '')) return { stop: r.tag, rub, age, responses };
  }
  const okno = dorogaya ? cfg.okno_dney_dorogaya : cfg.okno_dney;
  if (age != null && age > okno) return { stop: `вакансии ${age} дн. — окно первого отклика (${okno} дн.) упущено`, rub, age, responses };
  if (responses != null && responses > cfg.davka) return { stop: `${responses} откликов — давка`, rub, age, responses };

  // 2. Баллы
  const seg = cfg.segmenty[v.segment] ?? 0;
  why.push(`сегмент «${v.segment || '—'}»: ${seg}`);

  let sal;
  if (rub == null) sal = (cfg.top_segmenty || []).includes(v.segment) ? 0 : cfg.bez_vilki;
  else if (!trusted) sal = 8;
  else sal = cfg.vilka.find((s) => rub >= s.ot).bally;
  why.push(`вилка ${rub == null ? 'не указана' : `${Math.round(rub / 1000)} тыс.${trusted ? '' : ' (не верим цифре)'}`}: ${sal}`);

  let comp;
  if (responses == null) comp = cfg.konkurentsiya_neizvestna;
  else comp = (cfg.konkurentsiya.find((s) => responses <= s.do) ?? { bally: -25 }).bally;
  why.push(`откликов ${responses ?? '?'}: ${comp}`);

  let fresh;
  if (age == null) fresh = -10;
  else {
    const step = cfg.svezhest.find((s) => age <= s.do);
    if (!step) fresh = dorogaya ? cfg.svezhest_dorogaya_starshe : cfg.svezhest_starshe;
    else fresh = dorogaya ? Math.max(step.bally, cfg.svezhest_dorogaya_3d) : step.bally;
  }
  why.push(`возраст ${age ?? '?'} дн.: ${fresh}`);

  return { score: seg + sal + comp + fresh, why, rub, age, responses };
}

export function readVacancies(dir) {
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.md') && !f.startsWith('_'))
    .map((f) => {
      const file = path.join(dir, f);
      const { data, body } = parseFrontmatter(readText(file));
      return {
        file: f,
        nazvanie: data['название'] ?? f,
        rabotodatel: data['работодатель'] ?? '',
        vilka: data['вилка'],
        otklikov: data['откликов'],
        opublikovana: data['опубликована'],
        segment: data['сегмент'] ?? '',
        ssylka: data['ссылка'] ?? '',
        text: body,
      };
    });
}

export function rankVacancies(dir, cfg, today) {
  const list = readVacancies(dir).map((v) => ({ v, r: scoreVacancy(v, cfg, today) }));
  const passed = list.filter((x) => !x.r.stop && x.r.score >= cfg.porog).sort((a, b) => b.r.score - a.r.score);
  const low = list.filter((x) => !x.r.stop && x.r.score < cfg.porog).sort((a, b) => b.r.score - a.r.score);
  const stopped = list.filter((x) => x.r.stop);
  return { passed, low, stopped, total: list.length };
}

export function toMarkdown({ passed, low, stopped, total }, cfg, today) {
  const d = isoLocal(today);
  const name = (x) => (x.v.ssylka ? `[${x.v.nazvanie}](${x.v.ssylka})` : x.v.nazvanie);
  const lines = [
    `# Отбор вакансий на ${d}`,
    '',
    `Всего: ${total} · откликаемся: **${passed.length}** · ниже порога ${cfg.porog}: ${low.length} · отсечено: ${stopped.length}.`,
    '',
    '## Откликаемся — по убыванию балла',
    '',
  ];
  if (!passed.length) lines.push('Нет вакансий выше порога.');
  passed.forEach((x, i) => {
    lines.push(`${i + 1}. **${x.r.score}** — ${name(x)}${x.v.rabotodatel ? ` · ${x.v.rabotodatel}` : ''}`);
    lines.push(`   ${x.r.why.join(' · ')}`);
  });
  lines.push('', `## Ниже порога (${cfg.porog})`, '');
  if (!low.length) lines.push('—');
  for (const x of low) lines.push(`- ${x.r.score} — ${name(x)} · ${x.r.why.join(' · ')}`);
  lines.push('', '## Отсечено до баллов', '');
  if (!stopped.length) lines.push('—');
  for (const x of stopped) lines.push(`- ${name(x)} — ${x.r.stop}`);
  lines.push(
    '',
    '> Балл — подсказка, а не решение. Перед письмом откройте каждую вакансию из верхнего списка',
    '> и прочитайте текст целиком: агентская схема или офис без удалёнки прячутся в середине описания.',
  );
  return lines.join('\n') + '\n';
}

if (isMain(import.meta.url)) {
  const { pos, opt } = parseArgs(process.argv.slice(2));
  if (!pos[0]) {
    console.error('Использование: node tools/score-vacancies.mjs <папка-с-вакансиями> [--config my/otbor.json] [--segodnya ГГГГ-ММ-ДД] [--out <отчёт.md>]');
    process.exit(2);
  }
  let md;
  try {
    const cfg = loadConfig(opt.config);
    const today = localDate(opt.segodnya);
    md = toMarkdown(rankVacancies(pos[0], cfg, today), cfg, today);
  } catch (e) {
    console.error(`Не смог прочитать: ${e.message}`);
    process.exit(2);
  }
  if (opt.out) writeOut(opt.out, md);
  process.stdout.write(md);
}

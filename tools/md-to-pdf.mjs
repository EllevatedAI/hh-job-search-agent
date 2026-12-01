#!/usr/bin/env node
// Резюме или тестовое задание из markdown в текстовый PDF — для загрузки на hh, отправки файлом
// в чат или на почту. Текстовый, а не картинка: робот-разборщик картинку не прочитает вообще.
// Строки-пометки «> …» и шапка между --- вырезаются: это записи для себя.
//
//   node tools/md-to-pdf.mjs my/rezyume/marketing.md
//   node tools/md-to-pdf.mjs my/testovye/romashka.md --out my/pdf/romashka.pdf
//
// Нужен установленный Chrome или Edge. Путь находится сам; если нет — задайте CHROME_PATH.
// Код выхода: 0 — PDF собран, 2 — ошибка.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readText, parseFrontmatter, parseArgs, isMain } from './lib/md.mjs';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => esc(s)
  .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
  .replace(/(^|[^*])\*([^*]+)\*/g, '$1<i>$2</i>')
  .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2">$1</a>');

export function mdToHtml(md) {
  const { body } = parseFrontmatter(md);
  let html = '';
  let list = null;
  let code = false;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of body.split('\n')) {
    const l = raw.trimEnd();
    if (l.trim().startsWith('```')) {
      if (code) { html += '</pre>'; code = false; } else { close(); html += '<pre>'; code = true; }
      continue;
    }
    if (code) { html += esc(raw) + '\n'; continue; }
    if (l.trim().startsWith('>')) continue;
    if (!l.trim()) { close(); continue; }
    let m;
    if ((m = l.match(/^(#{1,3})\s+(.+)/))) { close(); const n = m[1].length; html += `<h${n}>${inline(m[2])}</h${n}>`; }
    else if ((m = l.match(/^\s*[-*]\s+(.+)/))) { if (list !== 'ul') { close(); html += '<ul>'; list = 'ul'; } html += `<li>${inline(m[1])}</li>`; }
    else if ((m = l.match(/^\s*\d+\.\s+(.+)/))) { if (list !== 'ol') { close(); html += '<ol>'; list = 'ol'; } html += `<li>${inline(m[1])}</li>`; }
    else { close(); html += `<p>${inline(l)}</p>`; }
  }
  close();
  if (code) html += '</pre>';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><style>
@page{size:A4;margin:14mm 12mm}
body{font-family:'Segoe UI',Arial,sans-serif;font-size:11.5px;line-height:1.45;color:#1a1a1a;margin:0}
h1{font-size:21px;margin:0 0 4px}h2{font-size:14px;margin:16px 0 6px;border-bottom:1px solid #ddd;padding-bottom:3px}
h3{font-size:12.5px;margin:12px 0 4px}p{margin:4px 0}ul,ol{margin:4px 0 8px;padding-left:18px}li{margin:2px 0}
pre{font-family:Consolas,'Courier New',monospace;font-size:10.5px;background:#f6f6f6;border:1px solid #e0e0e0;padding:8px;white-space:pre-wrap}
a{color:#1a1a1a}
</style></head><body>${html}</body></html>`;
}

export function findBrowser() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    path.join(pf, 'Google/Chrome/Application/chrome.exe'),
    path.join(pf86, 'Google/Chrome/Application/chrome.exe'),
    path.join(local, 'Google/Chrome/Application/chrome.exe'),
    path.join(pf86, 'Microsoft/Edge/Application/msedge.exe'),
    path.join(pf, 'Microsoft/Edge/Application/msedge.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ];
  return candidates.find((c) => c && fs.existsSync(c)) ?? null;
}

export function renderPdf(src, out) {
  const browser = findBrowser();
  if (!browser) throw new Error('Не нашёл Chrome или Edge. Укажите путь в переменной CHROME_PATH.');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2pdf-'));
  const htmlFile = path.join(tmp, 'page.html');
  fs.writeFileSync(htmlFile, mdToHtml(readText(src)));
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  execFileSync(browser, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-pdf-header-footer',
    `--user-data-dir=${path.join(tmp, 'profile')}`,
    `--print-to-pdf=${path.resolve(out)}`,
    pathToFileURL(htmlFile).href,
  ], { stdio: 'ignore', timeout: 60000 });
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!fs.existsSync(out) || fs.statSync(out).size < 1000) throw new Error('Браузер не создал PDF.');
  return out;
}

if (isMain(import.meta.url)) {
  const { pos, opt } = parseArgs(process.argv.slice(2));
  if (!pos[0]) {
    console.error('Использование: node tools/md-to-pdf.mjs <файл.md> [--out <файл.pdf>]');
    process.exit(2);
  }
  const out = opt.out ?? pos[0].replace(/\.md$/i, '') + '.pdf';
  try {
    renderPdf(pos[0], out);
    console.log(`PDF: ${out} (${Math.round(fs.statSync(out).size / 1024)} КБ). Откройте и проверьте глазами перед отправкой.`);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}

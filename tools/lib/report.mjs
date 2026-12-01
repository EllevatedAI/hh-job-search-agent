// Отчёт проверки: три уровня находок и печать в markdown.
// ❌ — брак, отправлять нельзя; ⚠️ — посмотреть глазами; ✅ — проверено и чисто.

import { plural } from './md.mjs';

export class Report {
  constructor(title) {
    this.title = title;
    this.items = [];
  }
  error(msg) { this.items.push({ level: 'error', msg }); }
  warn(msg) { this.items.push({ level: 'warn', msg }); }
  ok(msg) { this.items.push({ level: 'ok', msg }); }
  get errors() { return this.items.filter((i) => i.level === 'error'); }
  get warnings() { return this.items.filter((i) => i.level === 'warn'); }

  toMarkdown(extra = '') {
    const icon = { error: '❌', warn: '⚠️', ok: '✅' };
    const order = { error: 0, warn: 1, ok: 2 };
    const lines = [`# ${this.title}`, ''];
    const e = this.errors.length, w = this.warnings.length;
    const nw = `${w} ${plural(w, 'предупреждение', 'предупреждения', 'предупреждений')}`;
    const verdict = e
      ? `**Итог: брак — ${e} ${plural(e, 'ошибка', 'ошибки', 'ошибок')}, ${nw}.** Исправить ❌ и прогнать снова.`
      : w
        ? `**Итог: ошибок нет, ${nw}** — каждое посмотреть глазами.`
        : '**Итог: чисто.**';
    lines.push(verdict, '');
    for (const i of [...this.items].sort((a, b) => order[a.level] - order[b.level])) {
      lines.push(`- ${icon[i.level]} ${i.msg}`);
    }
    if (extra) lines.push('', extra.trim());
    return lines.join('\n') + '\n';
  }
}

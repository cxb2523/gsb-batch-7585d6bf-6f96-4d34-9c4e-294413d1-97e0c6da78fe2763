/**
 * Minimal, dependency-free, XSS-safe Markdown to HTML renderer
 * tailored for Precision CAD documentation blocks (headings, lists, code,
 * links, blockquotes, horizontal rules, and GFM tables).
 */

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeUrl(url: string): string {
  const trimmed = url.trim();
  if (/^(https?:\/\/|mailto:|\/)/i.test(trimmed)) {
    return trimmed.replace(/"/g, '%22');
  }
  return '#';
}

function formatInline(raw: string): string {
  let out = escapeHtml(raw);
  out = out.replace(
    /`([^`]+)`/g,
    '<code class="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1 py-0.5 font-mono-tech text-[11px] text-[var(--text-primary)]">$1</code>',
  );
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, url: string) => {
    const safe = sanitizeUrl(url);
    return `<a href="${safe}" target="_blank" rel="noopener noreferrer" class="underline decoration-[var(--border-strong)] underline-offset-2 text-[var(--text-primary)] hover:decoration-[var(--accent-select)]">${label}</a>`;
  });
  out = out.replace(
    /\*\*([^*]+)\*\*/g,
    '<strong class="font-medium text-[var(--text-primary)]">$1</strong>',
  );
  out = out.replace(/\*([^*]+)\*/g, '<em class="italic text-[var(--text-primary)]">$1</em>');
  return out;
}

function parseTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = parseTableCells(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

export function renderMarkdown(markdown: string): string {
  if (!markdown || !markdown.trim()) {
    return '<p class="font-mono-tech text-[11px] text-[var(--text-muted)]">No documentation.</p>';
  }

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const html: string[] = [];
  let inCodeBlock = false;
  let codeLines: string[] = [];
  let inList = false;

  const closeList = (): void => {
    if (inList) {
      html.push('</ul>');
      inList = false;
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (line.trim().startsWith('```')) {
      closeList();
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLines = [];
      } else {
        inCodeBlock = false;
        html.push(
          `<pre class="my-2.5 overflow-x-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono-tech text-[11px] leading-[1.5] text-[var(--text-primary)]"><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`,
        );
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      closeList();
      html.push('<hr class="my-3 border-t border-[var(--border-subtle)]" />');
      continue;
    }

    // GFM Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      closeList();
      const headers = parseTableCells(trimmed);
      i += 1; // skip separator
      const rows: string[][] = [];
      while (i + 1 < lines.length && lines[i + 1].trim().includes('|')) {
        i += 1;
        rows.push(parseTableCells(lines[i]));
      }
      const headHtml = headers
        .map(
          (cell) =>
            `<th class="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-left font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]">${formatInline(cell)}</th>`,
        )
        .join('');
      const bodyHtml = rows
        .map(
          (row) =>
            `<tr class="border-b border-[var(--border-subtle)] last:border-b-0">${headers
              .map(
                (_h, colIndex) =>
                  `<td class="px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)]">${formatInline(row[colIndex] ?? '')}</td>`,
              )
              .join('')}</tr>`,
        )
        .join('');
      html.push(
        `<div class="my-2.5 overflow-x-auto rounded-[2px] border border-[var(--border-subtle)]"><table class="w-full border-collapse"><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`,
      );
      continue;
    }

    // Blockquote
    const quoteMatch = trimmed.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      closeList();
      html.push(
        `<blockquote class="my-2 border-l-2 border-[var(--brand-primary)] bg-[var(--bg-elevated)]/60 px-3 py-1.5 text-[12px] leading-[1.5] text-[var(--text-secondary)]">${formatInline(quoteMatch[1])}</blockquote>`,
      );
      continue;
    }

    // Headings
    const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      closeList();
      const level = heading[1].length;
      const text = formatInline(heading[2]);
      if (level === 1) {
        html.push(
          `<h3 class="mt-3 mb-1.5 font-mono-tech text-[12px] uppercase tracking-[0.08em] text-[var(--text-primary)]">${text}</h3>`,
        );
      } else {
        html.push(
          `<h4 class="mt-2.5 mb-1 font-mono-tech text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]">${text}</h4>`,
        );
      }
      continue;
    }

    // Unordered list
    const listItem = trimmed.match(/^[-*]\s+(.+)$/);
    if (listItem) {
      if (!inList) {
        html.push('<ul class="my-1.5 space-y-1 pl-3">');
        inList = true;
      }
      html.push(
        `<li class="relative pl-2 text-[12px] leading-[1.5] text-[var(--text-secondary)] before:absolute before:left-0 before:text-[var(--text-muted)] before:content-[\x27-\x27]">${formatInline(listItem[1])}</li>`,
      );
      continue;
    }

    closeList();
    html.push(
      `<p class="my-1.5 text-[12px] leading-[1.55] text-[var(--text-secondary)]">${formatInline(trimmed)}</p>`,
    );
  }

  closeList();
  if (inCodeBlock && codeLines.length > 0) {
    html.push(
      `<pre class="my-2.5 overflow-x-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono-tech text-[11px] leading-[1.5] text-[var(--text-primary)]"><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`,
    );
  }

  return html.join('');
}

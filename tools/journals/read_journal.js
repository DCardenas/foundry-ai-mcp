import { stripHtmlToText } from '../helpers.js';
import { registerTool } from '../registry.js';

function readJournal(game, payload = {}) {
  const rawQuery = String(payload.query ?? '').trim();
  const q = rawQuery.toLowerCase();
  let journal = null;

  if (!rawQuery) {
    journal = Array.from(game.journal || [])[0] || null;
    if (!journal) {
      return { count: 0, pages: [] };
    }
  } else {
    journal =
      game.journal.get(rawQuery) ||
      game.journal.find((j) => j.name?.toLowerCase() === q) ||
      game.journal.find((j) => j.name?.toLowerCase().includes(q)) ||
      null;
    if (!journal) return { error: `Journal not found: ${rawQuery}` };
  }

  const pageQueryRaw = String(payload.page_query ?? '').trim();
  const pq = pageQueryRaw.toLowerCase();
  const includeHtml = Boolean(payload.include_html);
  const maxChars = Math.min(50000, Math.max(500, Number(payload.max_chars || 8000)));

  const allPages = Array.from(journal.pages || []);
  let targetPages = allPages;
  if (pageQueryRaw) {
    const byId = journal.pages.get(pageQueryRaw);
    if (byId) {
      targetPages = [byId];
    } else {
      const exact = allPages.filter((p) => p.name?.toLowerCase() === pq);
      targetPages =
        exact.length > 0
          ? exact
          : allPages.filter((p) => p.name?.toLowerCase().includes(pq));
    }
    if (targetPages.length === 0) {
      return {
        error: `Page "${pageQueryRaw}" not found in journal "${journal.name}".`,
        availablePages: allPages.map((p) => ({ id: p.id, name: p.name })),
      };
    }
  }

  let usedChars = 0;
  let truncated = false;
  const pagesOut = [];
  const omittedPages = [];

  for (const p of targetPages) {
    const rawContent = p.text?.content ?? '';
    const formatted = includeHtml ? rawContent : stripHtmlToText(rawContent);
    const remaining = maxChars - usedChars;

    if (remaining <= 0) {
      truncated = true;
      omittedPages.push({ id: p.id, name: p.name });
      continue;
    }

    if (formatted.length > remaining) {
      truncated = true;
      pagesOut.push({
        id: p.id,
        name: p.name,
        text: `${formatted.slice(0, remaining)}... [truncated]`,
      });
      usedChars = maxChars;
    } else {
      pagesOut.push({
        id: p.id,
        name: p.name,
        text: formatted,
      });
      usedChars += formatted.length;
    }
  }

  const out = {
    id: journal.id,
    name: journal.name,
    totalPages: allPages.length,
    pages: pagesOut,
  };
  if (truncated) out.truncated = true;
  if (omittedPages.length > 0) out.omittedPages = omittedPages;
  return out;
}

registerTool('read_journal', readJournal);

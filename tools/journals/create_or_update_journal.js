import { getOrCreateFolder } from '../helpers.js';
import { registerTool } from '../registry.js';

async function createOrUpdateJournal(game, payload = {}) {
  const jName = payload.journal_name;
  const pTitle = payload.page_title || jName;
  let journal = game.journal.find(
    (j) => j.name.toLowerCase() === jName.toLowerCase(),
  );

  if (!journal) {
    const folderId = await getOrCreateFolder(
      game,
      payload.folder,
      'JournalEntry',
    );
    const jData = {
      name: jName,
      pages: [
        {
          name: pTitle,
          type: 'text',
          text: { content: payload.content, format: 1 },
        },
      ],
    };
    if (folderId) jData.folder = folderId;
    journal = await JournalEntry.implementation.create(jData, {
      renderSheet: false,
    });
    return {
      created: true,
      journalId: journal.id,
      journalName: journal.name,
      pageTitle: pTitle,
    };
  }

  const page = journal.pages.find(
    (p) => p.name.toLowerCase() === pTitle.toLowerCase(),
  );
  if (page) {
    await page.update({ 'text.content': payload.content });
    return {
      updated: true,
      journalId: journal.id,
      journalName: journal.name,
      pageId: page.id,
      pageTitle: page.name,
    };
  }

  const [newPage] = await journal.createEmbeddedDocuments(
    'JournalEntryPage',
    [
      {
        name: pTitle,
        type: 'text',
        text: { content: payload.content, format: 1 },
      },
    ],
    { renderSheet: false },
  );
  return {
    addedPage: true,
    journalId: journal.id,
    journalName: journal.name,
    pageId: newPage.id,
    pageTitle: newPage.name,
  };
}

registerTool('create_or_update_journal', createOrUpdateJournal);

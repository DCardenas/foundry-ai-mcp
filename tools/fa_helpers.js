/**
 * Forgotten Adventures (FA Nexus / FA Token Browser / local FA folders)
 * runtime discovery, catalog indexing, search, and cloud-to-local resolution.
 */

const IMAGE_EXT_RE = /\.(webp|png|jpg|jpeg|gif|svg)$/i;
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_SCAN_DIRS = 400;
const MAX_INDEXED_FILES = 15000;

let _cache = {
  builtAt: 0,
  key: '',
  faModule: null,
  folders: [],
  entries: [],
};

function getFilePickerImpl() {
  return (
    globalThis.foundry?.applications?.apps?.FilePicker?.implementation ||
    globalThis.FilePicker ||
    null
  );
}

/**
 * Inspect active Foundry modules and settings for Forgotten Adventures modules
 * (`fa-nexus`, `fa-token-browser`, etc.).
 */
export function discoverFaRuntime(game) {
  const modules = Array.from(game?.modules?.values?.() || []);
  const faModules = modules.filter(
    (m) => m?.active && /^(fa-|forgotten)/i.test(String(m.id || '')),
  );
  // Prefer fa-nexus over legacy fa-token-browser
  faModules.sort((a, b) => {
    if (a.id === 'fa-nexus') return -1;
    if (b.id === 'fa-nexus') return 1;
    return String(a.id).localeCompare(String(b.id));
  });

  const primary = faModules[0] || null;
  const folderSet = new Set();

  const addPathLike = (val) => {
    if (!val) return;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!trimmed) return;
      // Some settings store JSON arrays/objects as strings
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        try {
          addPathLike(JSON.parse(trimmed));
          return;
        } catch (_) {}
      }
      if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
        folderSet.add(trimmed.replace(/^\/+|\/+$/g, ''));
      }
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) addPathLike(item);
      return;
    }
    if (typeof val === 'object') {
      if (val.enabled === false) return;
      const p = val.path ?? val.folder ?? val.dir ?? val.src ?? val.directory;
      if (typeof p === 'string') addPathLike(p);
    }
  };

  // Harvest folder paths from any active FA module's settings
  for (const mod of faModules) {
    const prefix = `${mod.id}.`;
    for (const fullKey of game?.settings?.settings?.keys?.() || []) {
      if (!fullKey.startsWith(prefix)) continue;
      const key = fullKey.slice(prefix.length);
      if (!/(token|folder|dir|path|cache|download|local)/i.test(key)) continue;
      try {
        const val = game.settings.get(mod.id, key);
        addPathLike(val);
      } catch (_) {}
    }
  }

  return {
    faModule: primary
      ? { id: primary.id, title: primary.title, version: primary.version }
      : null,
    moduleInstance: primary,
    configuredFolders: Array.from(folderSet),
  };
}

/**
 * Parse a token filename/path into human-readable metadata + inferred grid size.
 */
function parseTokenMetadata(filePath, source = 'local', extra = {}) {
  const cleanPath = String(filePath || '').replace(/\\/g, '/');
  const parts = cleanPath.split('/').filter(Boolean);
  const rawFile = parts[parts.length - 1] || cleanPath;
  const stem = rawFile.replace(IMAGE_EXT_RE, '');
  const folder = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
  const displayName = stem.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

  // Infer grid footprint from FA naming conventions (e.g. Scale2x2, 2x2, Huge, Large)
  let gridSize = Number(extra.gridSize || 0);
  if (!gridSize) {
    const scaleMatch = stem.match(/(?:scale)?(\d+)x(\d+)/i);
    if (scaleMatch) {
      gridSize = Math.max(1, Math.min(6, Number(scaleMatch[1]) || 1));
    } else if (/\bgargantuan\b/i.test(displayName)) {
      gridSize = 4;
    } else if (/\bhuge\b/i.test(displayName)) {
      gridSize = 3;
    } else if (/\blarge\b/i.test(displayName)) {
      gridSize = 2;
    } else {
      gridSize = 1;
    }
  }

  const searchText = `${displayName} ${folder}`.toLowerCase();
  return {
    path: cleanPath,
    name: displayName || rawFile,
    folder,
    gridSize,
    source,
    ...(extra.cloudId ? { cloudId: extra.cloudId } : {}),
    ...(extra.rawItem ? { _rawItem: extra.rawItem } : {}),
    _searchText: searchText,
    _stemLower: displayName.toLowerCase(),
  };
}

async function scanLocalFolders(rootFolders) {
  const fp = getFilePickerImpl();
  if (!fp || typeof fp.browse !== 'function') return { scanned: [], entries: [] };

  const scanned = [];
  const entries = [];
  const seenPaths = new Set();
  const visitedDirs = new Set();
  const queue = [];

  for (const f of rootFolders) {
    const clean = String(f || '').trim().replace(/^\/+|\/+$/g, '');
    if (!clean || visitedDirs.has(clean)) continue;
    visitedDirs.add(clean);
    queue.push({ dir: clean, root: clean });
  }

  let dirsScanned = 0;
  while (queue.length > 0 && dirsScanned < MAX_SCAN_DIRS && entries.length < MAX_INDEXED_FILES) {
    const { dir, root } = queue.shift();
    dirsScanned++;
    let res;
    try {
      res = await fp.browse('data', dir);
    } catch (_) {
      continue;
    }
    if (!scanned.includes(root)) scanned.push(root);

    for (const file of res?.files || []) {
      if (!IMAGE_EXT_RE.test(file)) continue;
      if (seenPaths.has(file)) continue;
      seenPaths.add(file);
      entries.push(parseTokenMetadata(file, 'local'));
      if (entries.length >= MAX_INDEXED_FILES) break;
    }

    for (const sub of res?.dirs || []) {
      const cleanSub = String(sub || '').replace(/^\/+|\/+$/g, '');
      if (!cleanSub || visitedDirs.has(cleanSub)) continue;
      visitedDirs.add(cleanSub);
      queue.push({ dir: cleanSub, root });
    }
  }

  return { scanned, entries };
}

/**
 * Best-effort query of an active FA Nexus / FA Token Browser runtime API if it
 * exposes a token catalog in memory.
 */
async function collectFaApiEntries(moduleInstance) {
  const candidates = [
    moduleInstance?.api,
    globalThis.faNexus,
    globalThis.FaNexus,
    globalThis.FANexus,
  ].filter(Boolean);

  for (const api of candidates) {
    try {
      let items = null;
      if (typeof api.getTokens === 'function') {
        items = await api.getTokens();
      } else if (typeof api.listTokens === 'function') {
        items = await api.listTokens();
      } else if (Array.isArray(api.tokens)) {
        items = api.tokens;
      } else if (api.tokenService && typeof api.tokenService.getAll === 'function') {
        items = await api.tokenService.getAll();
      }

      if (Array.isArray(items) && items.length > 0) {
        const out = [];
        for (const it of items.slice(0, MAX_INDEXED_FILES)) {
          const path = it?.path ?? it?.file ?? it?.src ?? it?.url ?? '';
          if (!path) continue;
          const isCloud = Boolean(it?.isCloud || it?.source === 'cloud' || String(path).startsWith('http'));
          out.push(
            parseTokenMetadata(path, isCloud ? 'cloud' : 'local', {
              gridSize: it?.gridSize ?? it?.size,
              cloudId: it?.id ?? it?.cloudId,
              rawItem: it,
            }),
          );
        }
        if (out.length > 0) return out;
      }
    } catch (_) {}
  }
  return [];
}

/**
 * Build or return the cached FA token index.
 */
export async function getFaTokenIndex(game, options = {}) {
  const customFolder = String(options.folder || '').trim().replace(/^\/+|\/+$/g, '');
  const forceRefresh = Boolean(options.refresh);
  const now = Date.now();
  const cacheKey = customFolder || '__default__';

  if (
    !forceRefresh &&
    _cache.key === cacheKey &&
    _cache.entries.length > 0 &&
    now - _cache.builtAt < CACHE_TTL_MS
  ) {
    return _cache;
  }

  const runtime = discoverFaRuntime(game);
  const defaultFallbacks = [
    'fa-nexus-tokens',
    'fa-nexus/tokens',
    'fa-tokens',
    'tokens/fa',
    'tokens',
    'assets/tokens',
  ];

  const foldersToScan = customFolder
    ? [customFolder]
    : runtime.configuredFolders.length > 0
      ? runtime.configuredFolders
      : defaultFallbacks;

  const [apiEntries, localRes] = await Promise.all([
    customFolder ? Promise.resolve([]) : collectFaApiEntries(runtime.moduleInstance),
    scanLocalFolders(foldersToScan),
  ]);

  // Merge local + API entries (local takes precedence on duplicate paths)
  const byPath = new Map();
  for (const e of localRes.entries) {
    byPath.set(e.path.toLowerCase(), e);
  }
  for (const e of apiEntries) {
    const key = e.path.toLowerCase();
    if (!byPath.has(key)) byPath.set(key, e);
  }

  _cache = {
    builtAt: now,
    key: cacheKey,
    faModule: runtime.faModule,
    folders: localRes.scanned.length > 0 ? localRes.scanned : foldersToScan,
    entries: Array.from(byPath.values()),
  };
  return _cache;
}

/**
 * Score and search FA token entries by multi-word query and optional size filter.
 */
export async function searchFaTokens(game, options = {}) {
  const query = String(options.query || '').trim();
  const limit = Math.max(1, Math.min(50, Number(options.limit || 15)));
  const sizeFilter = String(options.size || '').trim().toLowerCase();
  const index = await getFaTokenIndex(game, {
    folder: options.folder,
    refresh: options.refresh,
  });

  const sizeMap = {
    tiny: 1,
    small: 1,
    medium: 1,
    large: 2,
    huge: 3,
    gargantuan: 4,
  };
  const wantedGrid = sizeFilter ? sizeMap[sizeFilter] || Number(sizeFilter) || 0 : 0;

  let pool = index.entries;
  if (wantedGrid > 0) {
    pool = pool.filter((e) => e.gridSize === wantedGrid);
  }

  let matches = [];
  if (!query) {
    matches = pool.slice(0, limit);
  } else {
    const terms = query
      .toLowerCase()
      .split(/[\s,_-]+/)
      .filter(Boolean);

    const scored = [];
    for (const entry of pool) {
      let score = 0;
      let matchedTerms = 0;
      for (const term of terms) {
        if (entry._stemLower.includes(term)) {
          score += entry._stemLower.startsWith(term) ? 12 : 8;
          matchedTerms++;
        } else if (entry._searchText.includes(term)) {
          score += 4;
          matchedTerms++;
        }
      }
      if (matchedTerms === 0) continue;
      // Strongly prefer entries matching ALL terms and local files
      if (matchedTerms === terms.length) score += 20;
      if (entry.source === 'local') score += 3;
      scored.push({ entry, score });
    }
    scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
    matches = scored.map((s) => s.entry);
  }

  return {
    faModule: index.faModule,
    searchedFolders: index.folders,
    totalIndexed: index.entries.length,
    totalMatches: matches.length,
    tokens: matches.slice(0, limit).map((e) => ({
      path: e.path,
      name: e.name,
      folder: e.folder,
      gridSize: e.gridSize,
      source: e.source,
      ...(e.cloudId ? { cloudId: e.cloudId } : {}),
    })),
  };
}

/**
 * Resolve an FA token query or explicit path into `count` usable Foundry texture paths.
 * When `count > 1` and multiple matching variants exist, cycles through variants
 * so a group of tokens gets visual variety.
 */
export async function resolveFaTokenPaths(game, queryOrPath, count = 1, options = {}) {
  const raw = String(queryOrPath || '').trim();
  if (!raw) return { paths: [], warning: null };

  // If it already looks like an explicit image file path, use it directly
  if (IMAGE_EXT_RE.test(raw)) {
    return {
      paths: Array.from({ length: count }, () => raw),
      warning: null,
    };
  }

  const res = await searchFaTokens(game, {
    query: raw,
    limit: Math.max(10, count),
    folder: options.folder,
  });

  if (!res.tokens || res.tokens.length === 0) {
    return {
      paths: [],
      warning: `No FA token found matching "${raw}" (indexed ${res.totalIndexed} tokens across: ${res.searchedFolders.join(', ') || 'none'}).`,
    };
  }

  // Prefer local tokens when available
  const localFirst = [
    ...res.tokens.filter((t) => t.source === 'local'),
    ...res.tokens.filter((t) => t.source !== 'local'),
  ];

  const picked = [];
  for (let i = 0; i < count; i++) {
    picked.push(localFirst[i % localFirst.length].path);
  }

  return { paths: picked, warning: null };
}

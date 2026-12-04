/**
 * Forgotten Adventures (FA Nexus / FA Token Browser / local FA folders)
 * runtime discovery, unified cloud + local catalog indexing, search,
 * and on-demand cloud-to-local downloading via FA Nexus services.
 */

const IMAGE_EXT_RE = /\.(webp|png|jpg|jpeg|gif|svg)$/i;
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_SCAN_DIRS = 400;
const MAX_INDEXED_FILES = 100000;

let _cache = {
  builtAt: 0,
  key: '',
  faModule: null,
  cloudEnabled: false,
  folders: [],
  entries: [],
  byPath: new Map(),
};

let _faServices = null;
let _faServicesLoaded = false;

function getFilePickerImpl() {
  return (
    globalThis.foundry?.applications?.apps?.FilePicker?.implementation ||
    globalThis.FilePicker ||
    null
  );
}

/**
 * Dynamically load FA Nexus's own `NexusContentService` and `NexusDownloadManager`
 * ES modules when `fa-nexus` is active in Foundry VTT.
 */
async function getFaNexusServices(game) {
  if (_faServicesLoaded) return _faServices;
  _faServicesLoaded = true;

  const mod = game?.modules?.get?.('fa-nexus');
  if (!mod?.active) return null;

  try {
    const contentMod = await import(
      '/modules/fa-nexus/scripts/content/nexus-content-service.js'
    );
    const downloadMod = await import(
      '/modules/fa-nexus/scripts/content/nexus-download-manager.js'
    );
    if (!contentMod?.NexusContentService || !downloadMod?.NexusDownloadManager) {
      return null;
    }

    const contentService = new contentMod.NexusContentService();
    const downloadManager = new downloadMod.NexusDownloadManager();
    try {
      await downloadManager.initialize();
    } catch (_) {}

    _faServices = { contentService, downloadManager };
    return _faServices;
  } catch (err) {
    console.warn('AI Companion: Failed to load FA Nexus services:', err);
    return null;
  }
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

  for (const mod of faModules) {
    const prefix = `${mod.id}.`;
    for (const fullKey of game?.settings?.settings?.keys?.() || []) {
      if (!fullKey.startsWith(prefix)) continue;
      const key = fullKey.slice(prefix.length);
      if (!/(tokenFolders|cloudDownloadDirTokens|token.*folder|token.*dir)/i.test(key)) {
        continue;
      }
      try {
        const val = game.settings.get(mod.id, key);
        addPathLike(val);
      } catch (_) {}
    }
  }

  let cloudTokensEnabled = true;
  if (primary?.id === 'fa-nexus') {
    try {
      const settingVal = game.settings.get('fa-nexus', 'cloudTokensEnabled');
      if (settingVal === false) cloudTokensEnabled = false;
    } catch (_) {}
  }

  let hasPatreonAuth = false;
  if (primary?.id === 'fa-nexus') {
    try {
      const auth = game.settings.get('fa-nexus', 'patreon_auth_data');
      hasPatreonAuth = Boolean(
        auth && (auth.authenticated || auth.state || auth.access_token || auth.token),
      );
    } catch (_) {}
  }

  return {
    faModule: primary
      ? { id: primary.id, title: primary.title, version: primary.version }
      : null,
    moduleInstance: primary,
    cloudTokensEnabled,
    hasPatreonAuth,
    configuredFolders: Array.from(folderSet),
  };
}

/**
 * Parse a token filename/path into human-readable metadata + inferred grid size.
 */
function parseTokenMetadata(filePath, source = 'local', extra = {}) {
  const cleanPath = String(filePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = cleanPath.split('/').filter(Boolean);
  const rawFile = extra.filename || parts[parts.length - 1] || cleanPath;
  const stem = String(rawFile).replace(IMAGE_EXT_RE, '');
  const folder =
    extra.folder !== undefined
      ? String(extra.folder)
      : parts.length > 1
        ? parts.slice(0, -1).join('/')
        : '';
  const displayName =
    String(extra.displayName || '').trim() ||
    stem.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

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

  const tagsText = Array.isArray(extra.tags) ? extra.tags.join(' ') : '';
  const searchText = `${displayName} ${folder} ${tagsText}`.toLowerCase();
  return {
    path: cleanPath,
    name: displayName || rawFile,
    folder,
    gridSize,
    source,
    tier: extra.tier || (source === 'local' ? 'local' : 'free'),
    mainColor: extra.mainColor !== undefined ? Boolean(extra.mainColor) : true,
    ...(extra.cloudId ? { cloudId: extra.cloudId } : {}),
    ...(extra.localPath ? { localPath: extra.localPath } : {}),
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

function extractCloudItemsArray(listResult) {
  if (Array.isArray(listResult)) return listResult;
  if (Array.isArray(listResult?.items)) return listResult.items;
  if (Array.isArray(listResult?.records)) return listResult.records;
  if (Array.isArray(listResult?.results)) return listResult.results;
  return [];
}

/**
 * Load all cloud token records from FA Nexus's `NexusContentService` (syncing
 * the manifest first if IndexedDB is empty or `forceRefresh` is true).
 */
async function collectFaCloudEntries(game, services, forceRefresh = false) {
  if (!services?.contentService) return [];
  const { contentService, downloadManager } = services;

  let items = [];
  try {
    if (forceRefresh) {
      await contentService.sync('tokens');
    }
    const res = await contentService.list('tokens');
    items = extractCloudItemsArray(res);
    if (items.length === 0 && !forceRefresh) {
      await contentService.sync('tokens');
      const res2 = await contentService.list('tokens');
      items = extractCloudItemsArray(res2);
    }
  } catch (err) {
    console.warn('AI Companion: FA Nexus cloud token list/sync failed:', err);
    return [];
  }

  const out = [];
  for (const item of items) {
    const ext =
      item?.selected_source?.ext ||
      (item?.selected_source?.format ? `.${item.selected_source.format}` : '.webp');
    const idWithExt = item?.id
      ? IMAGE_EXT_RE.test(String(item.id))
        ? String(item.id)
        : `${item.id}${ext}`
      : '';
    const rawPath =
      item?.file_path ??
      item?.path ??
      item?.relative_path ??
      idWithExt ??
      item?.filename ??
      '';
    if (!rawPath) continue;

    let localPath = '';
    if (downloadManager && typeof downloadManager.getLocalPath === 'function') {
      try {
        localPath = downloadManager.getLocalPath('tokens', item) || '';
      } catch (_) {}
    }

    const tier = String(item?.tier || 'free').toLowerCase();
    const displayName = item?.display_name ?? item?.name ?? '';
    const folder = item?.folder ?? item?.path_prefix ?? undefined;
    const gridFromArr = Array.isArray(item?.grid) ? Number(item.grid[0] || 0) : 0;
    const gridSize =
      gridFromArr ||
      Number(item?.grid_width || item?.gridWidth || item?.width || 0) ||
      0;
    const extraTags = [
      ...(Array.isArray(item?.tags) ? item.tags : []),
      item?.creature_type,
      item?.size,
      item?.variant,
    ].filter(Boolean);

    out.push(
      parseTokenMetadata(localPath || rawPath, localPath ? 'local' : 'cloud', {
        filename: item?.filename,
        displayName,
        folder,
        gridSize,
        tier,
        tags: extraTags,
        mainColor: Boolean(item?.color?.main),
        cloudId: item?.id ? String(item.id) : undefined,
        localPath: localPath || undefined,
        rawItem: item,
      }),
    );
  }
  return out;
}

/**
 * Build or return the cached unified FA token index (cloud + local).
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
  const services =
    !customFolder && runtime.cloudTokensEnabled
      ? await getFaNexusServices(game)
      : null;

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

  const [cloudEntries, localRes] = await Promise.all([
    services
      ? collectFaCloudEntries(game, services, forceRefresh)
      : Promise.resolve([]),
    scanLocalFolders(foldersToScan),
  ]);

  // Merge local + cloud entries; preserve `_rawItem` on duplicates and prefer local paths
  const byPath = new Map();
  const byStem = new Map();

  for (const e of localRes.entries) {
    byPath.set(e.path.toLowerCase(), e);
    byStem.set(e._stemLower, e);
  }

  for (const e of cloudEntries) {
    const pKey = e.path.toLowerCase();
    const existing = byPath.get(pKey) || byStem.get(e._stemLower);
    const target = existing || e;
    if (existing) {
      if (!existing._rawItem && e._rawItem) existing._rawItem = e._rawItem;
      if (e.tier && existing.tier === 'local') existing.tier = e.tier;
    }
    byPath.set(pKey, target);
    if (e.cloudId) byPath.set(e.cloudId.toLowerCase(), target);
  }

  // Deduplicate values (since byPath may alias cloud path -> local entry)
  const uniqueEntries = Array.from(new Set(byPath.values()));

  _cache = {
    builtAt: now,
    key: cacheKey,
    faModule: runtime.faModule,
    cloudEnabled: Boolean(services),
    hasPatreonAuth: runtime.hasPatreonAuth,
    folders: localRes.scanned.length > 0 ? localRes.scanned : foldersToScan,
    entries: uniqueEntries,
    byPath,
  };
  return _cache;
}

/**
 * Download a cloud FA token locally via FA Nexus's `NexusContentService.getFullURL`
 * + `NexusDownloadManager.ensureLocal(..., { forceDownload: true })`.
 */
export async function ensureFaTokenLocal(game, entry) {
  if (!entry) return { path: '', downloaded: false, warning: 'Missing token entry.' };
  if (entry.localPath) {
    return { path: entry.localPath, downloaded: false, warning: null };
  }
  if (entry.source === 'local' && entry.path) {
    return { path: entry.path, downloaded: false, warning: null };
  }
  if (!entry._rawItem) {
    return {
      path: entry.path || '',
      downloaded: false,
      warning: null,
    };
  }

  const services = await getFaNexusServices(game);
  if (!services?.contentService || !services?.downloadManager) {
    return {
      path: '',
      downloaded: false,
      warning: `FA Nexus download service unavailable for cloud token "${entry.name}".`,
    };
  }

  const { contentService, downloadManager } = services;
  try {
    // Check if already cached locally on disk
    if (typeof downloadManager.getLocalPath === 'function') {
      const existing = downloadManager.getLocalPath('tokens', entry._rawItem);
      if (existing) {
        entry.localPath = existing;
        entry.source = 'local';
        entry.path = existing;
        return { path: existing, downloaded: false, warning: null };
      }
    }

    // Read Patreon auth state from FA Nexus settings
    let authState = '';
    try {
      const authData =
        (typeof contentService._readAuthData === 'function'
          ? contentService._readAuthData()
          : null) || game?.settings?.get?.('fa-nexus', 'patreon_auth_data');
      authState =
        authData?.state ||
        authData?.authState ||
        authData?.access_token ||
        authData?.token ||
        '';
    } catch (_) {}

    const fullUrl = await contentService.getFullURL(
      'tokens',
      entry._rawItem,
      authState,
      { notifyTierRefusal: false },
    );
    if (!fullUrl) {
      return {
        path: '',
        downloaded: false,
        warning: `Could not resolve download URL for FA token "${entry.name}" (tier: ${entry.tier}).`,
      };
    }

    const localPath = await downloadManager.ensureLocal(
      'tokens',
      entry._rawItem,
      fullUrl,
      { forceDownload: true },
    );
    if (!localPath) {
      return {
        path: '',
        downloaded: false,
        warning: `FA Nexus failed to download "${entry.name}" locally.`,
      };
    }

    entry.localPath = localPath;
    entry.source = 'local';
    entry.path = localPath;
    return { path: localPath, downloaded: true, warning: null };
  } catch (err) {
    return {
      path: '',
      downloaded: false,
      warning: `Failed to download FA cloud token "${entry.name}": ${err?.message || err}`,
    };
  }
}

/**
 * Score and search FA token entries (cloud + local) by multi-word query and optional size filter.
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
      if (matchedTerms === terms.length) score += 20;
      if (entry.source === 'local') score += 3;
      if (entry.mainColor) score += 4;
      if (!index.hasPatreonAuth && entry.source === 'cloud' && entry.tier === 'premium') {
        score -= 15;
      }
      scored.push({ entry, score });
    }
    scored.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
    matches = scored.map((s) => s.entry);
  }

  return {
    faModule: index.faModule,
    cloudEnabled: index.cloudEnabled,
    searchedFolders: index.folders,
    totalIndexed: index.entries.length,
    totalMatches: matches.length,
    tokens: matches.slice(0, limit).map((e) => ({
      path: e.path,
      name: e.name,
      folder: e.folder,
      gridSize: e.gridSize,
      source: e.source,
      tier: e.tier,
    })),
    _entries: matches.slice(0, limit),
  };
}

/**
 * Resolve an FA token query or explicit path into `count` local Foundry texture paths,
 * downloading any cloud-only FA Nexus tokens on demand before returning.
 */
export async function resolveFaTokenPaths(game, queryOrPath, count = 1, options = {}) {
  const raw = String(queryOrPath || '').trim();
  if (!raw) return { paths: [], downloadedCount: 0, warning: null };

  const index = await getFaTokenIndex(game, { folder: options.folder });

  // 1. Exact path match in index (handles cloud paths returned by search_fa_tokens!)
  const exactKey = raw.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const exactEntry = index.byPath.get(exactKey);
  if (exactEntry) {
    const dl = await ensureFaTokenLocal(game, exactEntry);
    if (!dl.path) {
      return { paths: [], downloadedCount: 0, warning: dl.warning };
    }
    return {
      paths: Array.from({ length: count }, () => dl.path),
      downloadedCount: dl.downloaded ? 1 : 0,
      warning: dl.warning,
    };
  }

  // 2. Explicit local image file path not in FA index (e.g. icons/..., custom path)
  if (IMAGE_EXT_RE.test(raw)) {
    return {
      paths: Array.from({ length: count }, () => raw),
      downloadedCount: 0,
      warning: null,
    };
  }

  // 3. Keyword search across unified cloud + local FA index
  const res = await searchFaTokens(game, {
    query: raw,
    limit: Math.max(10, count * 2),
    folder: options.folder,
  });

  const entries = res._entries || [];
  if (entries.length === 0) {
    return {
      paths: [],
      downloadedCount: 0,
      warning: `No FA token found matching "${raw}" (indexed ${res.totalIndexed} tokens; cloud=${res.cloudEnabled}).`,
    };
  }

  // Prefer already-local matches first, then cloud matches; cycle variants for count > 1
  const ordered = [
    ...entries.filter((e) => e.source === 'local'),
    ...entries.filter((e) => e.source !== 'local'),
  ];

  // Download at most `Math.min(count, ordered.length)` distinct variants
  const uniqueToResolve = ordered.slice(0, Math.min(count, ordered.length));
  const resolvedPaths = [];
  const warnings = [];
  let downloadedCount = 0;

  for (const entry of uniqueToResolve) {
    const dl = await ensureFaTokenLocal(game, entry);
    if (dl.path) {
      resolvedPaths.push(dl.path);
      if (dl.downloaded) downloadedCount++;
    } else if (dl.warning) {
      warnings.push(dl.warning);
    }
  }

  // If some variants failed (e.g. locked premium tier), try remaining entries
  if (resolvedPaths.length === 0) {
    for (const entry of ordered.slice(uniqueToResolve.length)) {
      const dl = await ensureFaTokenLocal(game, entry);
      if (dl.path) {
        resolvedPaths.push(dl.path);
        if (dl.downloaded) downloadedCount++;
        break;
      }
    }
  }

  if (resolvedPaths.length === 0) {
    return {
      paths: [],
      downloadedCount: 0,
      warning: warnings[0] || `Could not download any FA token matching "${raw}".`,
    };
  }

  const picked = [];
  for (let i = 0; i < count; i++) {
    picked.push(resolvedPaths[i % resolvedPaths.length]);
  }

  return {
    paths: picked,
    downloadedCount,
    warning: warnings.length > 0 && resolvedPaths.length < uniqueToResolve.length
      ? warnings[0]
      : null,
  };
}

/**
 * Test-only hook to inject mock FA Nexus services in unit tests.
 */
export function _setFaServicesForTest(services) {
  _faServices = services;
  _faServicesLoaded = Boolean(services);
  _cache.builtAt = 0;
}

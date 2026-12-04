/**
 * Shared spatial analysis, room detection, line-of-sight, and smart token
 * placement helpers for Foundry VTT scenes (v14, square/gridless/hex fallback).
 */

const EPS = 1e-6;

export function getSceneBounds(scene) {
  const liveDims =
    globalThis.canvas?.ready && globalThis.canvas?.scene?.id === scene.id
      ? globalThis.canvas.dimensions
      : null;
  let dims = liveDims;
  if (!dims && typeof scene.getDimensions === 'function') {
    try {
      dims = scene.getDimensions();
    } catch (_) {}
  }

  const gridSize = Math.max(
    20,
    Number(dims?.size || scene.grid?.size || 100),
  );
  const gridDistance = Math.max(
    1,
    Number(dims?.distance || scene.grid?.distance || 5),
  );
  const gridUnits = String(dims?.units || scene.grid?.units || 'ft');

  const sceneWidth = Math.max(
    gridSize,
    Number(dims?.sceneWidth ?? scene.width ?? 2000),
  );
  const sceneHeight = Math.max(
    gridSize,
    Number(dims?.sceneHeight ?? scene.height ?? 2000),
  );

  let sceneX = dims?.sceneX;
  let sceneY = dims?.sceneY;
  if (sceneX === undefined || sceneY === undefined) {
    const pad = Number(scene.padding ?? 0.25);
    sceneX = Math.ceil((sceneWidth * pad) / gridSize) * gridSize;
    sceneY = Math.ceil((sceneHeight * pad) / gridSize) * gridSize;
  }

  const cols = Math.max(1, Math.floor(sceneWidth / gridSize));
  const rows = Math.max(1, Math.floor(sceneHeight / gridSize));

  return {
    sceneX: Math.round(sceneX),
    sceneY: Math.round(sceneY),
    sceneWidth: Math.round(sceneWidth),
    sceneHeight: Math.round(sceneHeight),
    gridSize,
    gridDistance,
    gridUnits,
    cols,
    rows,
  };
}

export function cellToWorld(bounds, col, row) {
  return {
    x: bounds.sceneX + col * bounds.gridSize,
    y: bounds.sceneY + row * bounds.gridSize,
  };
}

export function cellCenter(bounds, col, row) {
  return {
    x: bounds.sceneX + (col + 0.5) * bounds.gridSize,
    y: bounds.sceneY + (row + 0.5) * bounds.gridSize,
  };
}

export function worldToCell(bounds, x, y) {
  const col = Math.floor((Number(x) - bounds.sceneX) / bounds.gridSize);
  const row = Math.floor((Number(y) - bounds.sceneY) / bounds.gridSize);
  return {
    col: Math.max(0, Math.min(bounds.cols - 1, col)),
    row: Math.max(0, Math.min(bounds.rows - 1, row)),
  };
}

function orient(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function onSegment(ax, ay, bx, by, px, py) {
  return (
    px >= Math.min(ax, bx) - EPS &&
    px <= Math.max(ax, bx) + EPS &&
    py >= Math.min(ay, by) - EPS &&
    py <= Math.max(ay, by) + EPS
  );
}

/**
 * Returns true if closed segment AB intersects closed segment CD.
 */
export function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  if (
    Math.max(ax, bx) < Math.min(cx, dx) - EPS ||
    Math.max(cx, dx) < Math.min(ax, bx) - EPS ||
    Math.max(ay, by) < Math.min(cy, dy) - EPS ||
    Math.max(cy, dy) < Math.min(ay, by) - EPS
  ) {
    return false;
  }

  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);

  if (
    ((o1 > EPS && o2 < -EPS) || (o1 < -EPS && o2 > EPS)) &&
    ((o3 > EPS && o4 < -EPS) || (o3 < -EPS && o4 > EPS))
  ) {
    return true;
  }

  if (Math.abs(o1) <= EPS && onSegment(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(o2) <= EPS && onSegment(ax, ay, bx, by, dx, dy)) return true;
  if (Math.abs(o3) <= EPS && onSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(o4) <= EPS && onSegment(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

function segmentIntersectsRect(x1, y1, x2, y2, rx, ry, rw, rh) {
  const rx2 = rx + rw;
  const ry2 = ry + rh;
  if (
    Math.max(x1, x2) < rx - EPS ||
    Math.min(x1, x2) > rx2 + EPS ||
    Math.max(y1, y2) < ry - EPS ||
    Math.min(y1, y2) > ry2 + EPS
  ) {
    return false;
  }
  // Endpoint inside rect
  if (
    (x1 >= rx && x1 <= rx2 && y1 >= ry && y1 <= ry2) ||
    (x2 >= rx && x2 <= rx2 && y2 >= ry && y2 <= ry2)
  ) {
    return true;
  }
  return (
    segmentsIntersect(x1, y1, x2, y2, rx, ry, rx2, ry) ||
    segmentsIntersect(x1, y1, x2, y2, rx2, ry, rx2, ry2) ||
    segmentsIntersect(x1, y1, x2, y2, rx2, ry2, rx, ry2) ||
    segmentsIntersect(x1, y1, x2, y2, rx, ry2, rx, ry)
  );
}

export function extractSceneWalls(scene) {
  const walls = [];
  for (const w of scene.walls || []) {
    const c = Array.from(w.c || []);
    if (c.length < 4) continue;
    const x1 = Number(c[0]);
    const y1 = Number(c[1]);
    const x2 = Number(c[2]);
    const y2 = Number(c[3]);
    if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
    const door = Number(w.door || 0);
    const ds = Number(w.ds || 0); // 0=closed, 1=open, 2=locked
    const move = w.move === undefined ? 20 : Number(w.move);
    const sight = w.sight === undefined ? 20 : Number(w.sight);
    const isOpenDoor = door > 0 && ds === 1;
    walls.push({
      id: w.id,
      x1,
      y1,
      x2,
      y2,
      minX: Math.min(x1, x2),
      maxX: Math.max(x1, x2),
      minY: Math.min(y1, y2),
      maxY: Math.max(y1, y2),
      door,
      ds,
      blocksMove: move !== 0 && !isOpenDoor,
      blocksRoom: move !== 0 || door > 0, // doors partition rooms even if open
      blocksSight: sight !== 0 && !isOpenDoor,
    });
  }
  return walls;
}

export function segmentBlockedByWalls(ax, ay, bx, by, walls, mode = 'move') {
  const minX = Math.min(ax, bx) - EPS;
  const maxX = Math.max(ax, bx) + EPS;
  const minY = Math.min(ay, by) - EPS;
  const maxY = Math.max(ay, by) + EPS;

  for (const w of walls) {
    if (mode === 'move' && !w.blocksMove) continue;
    if (mode === 'room' && !w.blocksRoom) continue;
    if (mode === 'sight' && !w.blocksSight) continue;
    if (w.maxX < minX || w.minX > maxX || w.maxY < minY || w.minY > maxY) {
      continue;
    }
    if (segmentsIntersect(ax, ay, bx, by, w.x1, w.y1, w.x2, w.y2)) {
      return w;
    }
  }
  return null;
}

export function footprintBlockedByWalls(bounds, col, row, tokW, tokH, walls) {
  const g = bounds.gridSize;
  const inset = g * 0.18;
  const rx = bounds.sceneX + col * g + inset;
  const ry = bounds.sceneY + row * g + inset;
  const rw = tokW * g - inset * 2;
  const rh = tokH * g - inset * 2;
  if (rw <= 0 || rh <= 0) return false;

  for (const w of walls) {
    if (!w.blocksMove) continue;
    if (segmentIntersectsRect(w.x1, w.y1, w.x2, w.y2, rx, ry, rw, rh)) {
      return true;
    }
  }
  return false;
}

export function isPointLit(scene, bounds, x, y, walls) {
  const globalLight = Boolean(
    scene.environment?.globalLight?.enabled ?? scene.globalLight,
  );
  const darkness = Number(
    scene.environment?.darknessLevel ?? scene.darkness ?? 0,
  );
  if (globalLight || darkness < 0.35) return true;

  const pxPerUnit = bounds.gridSize / bounds.gridDistance;
  for (const l of scene.lights || []) {
    if (l.hidden) continue;
    const radiusUnits = Math.max(
      Number(l.config?.bright || 0),
      Number(l.config?.dim || 0),
    );
    if (radiusUnits <= 0 || l.config?.negative) continue;
    const radiusPx = radiusUnits * pxPerUnit;
    const dx = x - Number(l.x);
    const dy = y - Number(l.y);
    if (dx * dx + dy * dy > radiusPx * radiusPx) continue;
    if (l.walls === false || !segmentBlockedByWalls(l.x, l.y, x, y, walls, 'sight')) {
      return true;
    }
  }
  return false;
}

export function buildOccupiedSet(scene, bounds, extraRects = []) {
  const occupied = new Set();
  const markRect = (x, y, wCells, hCells) => {
    const startCol = Math.floor((x - bounds.sceneX + bounds.gridSize * 0.2) / bounds.gridSize);
    const startRow = Math.floor((y - bounds.sceneY + bounds.gridSize * 0.2) / bounds.gridSize);
    const cw = Math.max(1, Math.ceil(Number(wCells) || 1));
    const ch = Math.max(1, Math.ceil(Number(hCells) || 1));
    for (let dc = 0; dc < cw; dc++) {
      for (let dr = 0; dr < ch; dr++) {
        const c = startCol + dc;
        const r = startRow + dr;
        if (c >= 0 && c < bounds.cols && r >= 0 && r < bounds.rows) {
          occupied.add(`${c},${r}`);
        }
      }
    }
  };

  for (const t of scene.tokens || []) {
    markRect(Number(t.x), Number(t.y), Number(t.width || 1), Number(t.height || 1));
  }
  for (const rect of extraRects) {
    markRect(rect.x, rect.y, rect.width || 1, rect.height || 1);
  }
  return occupied;
}

export function footprintOccupied(occupied, col, row, tokW, tokH) {
  const cw = Math.max(1, Math.ceil(tokW));
  const ch = Math.max(1, Math.ceil(tokH));
  for (let dc = 0; dc < cw; dc++) {
    for (let dr = 0; dr < ch; dr++) {
      if (occupied.has(`${col + dc},${row + dr}`)) return true;
    }
  }
  return false;
}

/**
 * Flood-fill the scene grid into wall-bounded rooms/regions and compute
 * door connections, semantic labels (from notes/drawings), tokens, and open spots.
 */
export function buildSceneSpatialModel(scene) {
  const bounds = getSceneBounds(scene);
  const walls = extractSceneWalls(scene);
  const occupied = buildOccupiedSet(scene, bounds);

  // Downsample flood-fill step only on massive maps (> 8000 cells)
  const step =
    bounds.cols * bounds.rows > 8000
      ? Math.max(2, Math.ceil(Math.sqrt((bounds.cols * bounds.rows) / 6000)))
      : 1;
  const gCols = Math.max(1, Math.ceil(bounds.cols / step));
  const gRows = Math.max(1, Math.ceil(bounds.rows / step));

  const cellRoom = new Int32Array(gCols * gRows).fill(-1);
  const wallClipped = new Uint8Array(gCols * gRows);
  const idx = (c, r) => r * gCols + c;

  const sampleCenter = (gc, gr) => ({
    x: bounds.sceneX + (gc * step + step * 0.5) * bounds.gridSize,
    y: bounds.sceneY + (gr * step + step * 0.5) * bounds.gridSize,
  });

  // Mark cells whose interior is bisected by a movement-blocking wall
  if (walls.length > 0) {
    for (let gr = 0; gr < gRows; gr++) {
      for (let gc = 0; gc < gCols; gc++) {
        if (
          footprintBlockedByWalls(
            bounds,
            gc * step,
            gr * step,
            step,
            step,
            walls,
          )
        ) {
          wallClipped[idx(gc, gr)] = 1;
        }
      }
    }
  }

  const rawRegions = [];
  const doorLinks = []; // { wall, aIdx, bIdx }
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  let nextRegionId = 0;
  for (let gr = 0; gr < gRows; gr++) {
    for (let gc = 0; gc < gCols; gc++) {
      const startI = idx(gc, gr);
      if (cellRoom[startI] !== -1) continue;
      const regionId = nextRegionId++;
      const queue = [[gc, gr]];
      cellRoom[startI] = regionId;
      const cells = [];

      let head = 0;
      while (head < queue.length) {
        const [cc, cr] = queue[head++];
        cells.push([cc, cr]);
        const p1 = sampleCenter(cc, cr);

        for (const [dc, dr] of dirs) {
          const nc = cc + dc;
          const nr = cr + dr;
          if (nc < 0 || nc >= gCols || nr < 0 || nr >= gRows) continue;
          const nI = idx(nc, nr);
          const p2 = sampleCenter(nc, nr);
          const hit = segmentBlockedByWalls(p1.x, p1.y, p2.x, p2.y, walls, 'room');
          if (hit) {
            if (hit.door > 0 && dc + dr > 0) {
              doorLinks.push({ wall: hit, c1: cc, r1: cr, c2: nc, r2: nr });
            }
            continue;
          }
          if (cellRoom[nI] === -1) {
            cellRoom[nI] = regionId;
            queue.push([nc, nr]);
          }
        }
      }

      rawRegions.push({ rawId: regionId, cells });
    }
  }

  // Filter out 1-cell wall-clipped slivers when larger rooms exist
  const maxCells = rawRegions.reduce((m, r) => Math.max(m, r.cells.length), 0);
  const keptRegions = rawRegions.filter(
    (r) => r.cells.length >= 2 || maxCells <= 2,
  );
  // Sort largest first so R1 is the main area
  keptRegions.sort((a, b) => b.cells.length - a.cells.length);

  const rawToRoomId = new Map();
  const rooms = [];
  const roomsById = new Map();

  for (let i = 0; i < keptRegions.length; i++) {
    const reg = keptRegions[i];
    const roomId = `R${i + 1}`;
    rawToRoomId.set(reg.rawId, roomId);

    let minC = Infinity;
    let maxC = -Infinity;
    let minR = Infinity;
    let maxR = -Infinity;
    let sumX = 0;
    let sumY = 0;

    const openCells = [];
    for (const [gc, gr] of reg.cells) {
      const c = gc * step;
      const r = gr * step;
      if (c < minC) minC = c;
      if (c > maxC) maxC = c;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      const ctr = sampleCenter(gc, gr);
      sumX += ctr.x;
      sumY += ctr.y;
      if (!wallClipped[idx(gc, gr)] && !occupied.has(`${c},${r}`)) {
        openCells.push({ col: c, row: r, x: bounds.sceneX + c * bounds.gridSize, y: bounds.sceneY + r * bounds.gridSize, cx: ctr.x, cy: ctr.y });
      }
    }

    const avgX = sumX / reg.cells.length;
    const avgY = sumY / reg.cells.length;

    // Pick valid open cell closest to geometric centroid
    const candidatePool = openCells.length > 0
      ? openCells
      : reg.cells.map(([gc, gr]) => {
          const c = gc * step;
          const r = gr * step;
          const ctr = sampleCenter(gc, gr);
          return { col: c, row: r, x: bounds.sceneX + c * bounds.gridSize, y: bounds.sceneY + r * bounds.gridSize, cx: ctr.x, cy: ctr.y };
        });

    candidatePool.sort((a, b) => {
      const da = (a.cx - avgX) ** 2 + (a.cy - avgY) ** 2;
      const db = (b.cx - avgX) ** 2 + (b.cy - avgY) ** 2;
      return da - db;
    });
    const centerSpot = candidatePool[0];

    // Pick up to 4 well-spaced sample open spots (center + farthest spread)
    const sampleOpenSpots = [];
    if (openCells.length > 0) {
      sampleOpenSpots.push({ x: centerSpot.x, y: centerSpot.y });
      const maxSamples = Math.min(4, openCells.length);
      while (sampleOpenSpots.length < maxSamples) {
        let best = null;
        let bestMinDist = -1;
        for (const cand of openCells) {
          let minD = Infinity;
          for (const chosen of sampleOpenSpots) {
            const d = (cand.x - chosen.x) ** 2 + (cand.y - chosen.y) ** 2;
            if (d < minD) minD = d;
          }
          if (minD > bestMinDist) {
            bestMinDist = minD;
            best = cand;
          }
        }
        if (!best || bestMinDist < bounds.gridSize * bounds.gridSize * 0.5) break;
        sampleOpenSpots.push({ x: best.x, y: best.y });
      }
    }

    const roomObj = {
      id: roomId,
      rawId: reg.rawId,
      label: '',
      cellsCount: reg.cells.length * step * step,
      bounds: {
        x: bounds.sceneX + minC * bounds.gridSize,
        y: bounds.sceneY + minR * bounds.gridSize,
        width: (maxC - minC + step) * bounds.gridSize,
        height: (maxR - minR + step) * bounds.gridSize,
      },
      center: { x: centerSpot.x, y: centerSpot.y },
      lit: isPointLit(scene, bounds, centerSpot.cx, centerSpot.cy, walls),
      tokens: [],
      notes: [],
      drawings: [],
      doors: [],
      sampleOpenSpots,
      _openCells: openCells,
      _allCells: reg.cells,
    };
    rooms.push(roomObj);
    roomsById.set(roomId, roomObj);
  }

  const roomAtPoint = (x, y) => {
    const { col, row } = worldToCell(bounds, x, y);
    const gc = Math.max(0, Math.min(gCols - 1, Math.floor(col / step)));
    const gr = Math.max(0, Math.min(gRows - 1, Math.floor(row / step)));
    const rawId = cellRoom[idx(gc, gr)];
    return rawToRoomId.get(rawId) || null;
  };

  // Attach notes, drawings, and tokens to their rooms
  for (const n of scene.notes || []) {
    const label = String(n.text || n.label || n.entry?.name || '').trim();
    if (!label) continue;
    const rid = roomAtPoint(Number(n.x), Number(n.y));
    const room = rid ? roomsById.get(rid) : null;
    if (room) {
      room.notes.push({ text: label, x: Math.round(n.x), y: Math.round(n.y) });
      if (!room.label) room.label = label;
    }
  }

  for (const d of scene.drawings || []) {
    const label = String(d.text || '').trim();
    if (!label) continue;
    const cx = Number(d.x) + Number(d.shape?.width || 0) / 2;
    const cy = Number(d.y) + Number(d.shape?.height || 0) / 2;
    const rid = roomAtPoint(cx, cy);
    const room = rid ? roomsById.get(rid) : null;
    if (room) {
      room.drawings.push({ text: label, x: Math.round(cx), y: Math.round(cy) });
      if (!room.label) room.label = label;
    }
  }

  for (const t of scene.tokens || []) {
    const cx = Number(t.x) + (Number(t.width || 1) * bounds.gridSize) / 2;
    const cy = Number(t.y) + (Number(t.height || 1) * bounds.gridSize) / 2;
    const rid = roomAtPoint(cx, cy);
    const room = rid ? roomsById.get(rid) : null;
    if (room) {
      room.tokens.push(t.name);
    }
  }

  // Deduplicate door connections between rooms
  const seenDoorPairs = new Set();
  for (const link of doorLinks) {
    const rA = rawToRoomId.get(cellRoom[idx(link.c1, link.r1)]);
    const rB = rawToRoomId.get(cellRoom[idx(link.c2, link.r2)]);
    if (!rA || !rB || rA === rB) continue;
    const pairKey = `${link.wall.id}:${[rA, rB].sort().join('-')}`;
    if (seenDoorPairs.has(pairKey)) continue;
    seenDoorPairs.add(pairKey);

    const doorState =
      link.wall.ds === 1 ? 'open' : link.wall.ds === 2 ? 'locked' : 'closed';
    const doorKind = link.wall.door === 2 ? 'secret' : 'door';
    const mx = Math.round((link.wall.x1 + link.wall.x2) / 2);
    const my = Math.round((link.wall.y1 + link.wall.y2) / 2);

    roomsById.get(rA)?.doors.push({
      to: rB,
      type: doorKind,
      state: doorState,
      x: mx,
      y: my,
    });
    roomsById.get(rB)?.doors.push({
      to: rA,
      type: doorKind,
      state: doorState,
      x: mx,
      y: my,
    });
  }

  return {
    bounds,
    walls,
    occupied,
    step,
    gCols,
    gRows,
    cellRoom,
    wallClipped,
    rawToRoomId,
    rooms,
    roomsById,
    roomAtPoint,
  };
}

/**
 * Render a compact ASCII grid overview of the scene for vision-free spatial reasoning.
 */
export function renderAsciiMap(scene, model, maxWidth = 36, maxHeight = 20) {
  const { bounds, walls, gCols, gRows, cellRoom, rawToRoomId } = model;
  const cols = Math.min(maxWidth, Math.max(4, bounds.cols));
  const rows = Math.min(maxHeight, Math.max(4, bounds.rows));
  const cellW = bounds.sceneWidth / cols;
  const cellH = bounds.sceneHeight / rows;

  const grid = Array.from({ length: rows }, () => Array(cols).fill('.'));

  // Label top 9 rooms with digits 1-9 where space permits, or '.' for single open map
  const multiRoom = model.rooms.length > 1;
  if (multiRoom) {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const wx = bounds.sceneX + (c + 0.5) * cellW;
        const wy = bounds.sceneY + (r + 0.5) * cellH;
        const rid = model.roomAtPoint(wx, wy);
        if (rid) {
          const num = Number(rid.slice(1));
          grid[r][c] = num >= 1 && num <= 9 ? String(num) : '.';
        }
      }
    }
  }

  // Rasterize walls and doors
  for (const w of walls) {
    const ch = w.door > 0 ? 'D' : '#';
    const dx = w.x2 - w.x1;
    const dy = w.y2 - w.y1;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / (Math.min(cellW, cellH) * 0.5)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const px = w.x1 + dx * t;
      const py = w.y1 + dy * t;
      const c = Math.floor((px - bounds.sceneX) / cellW);
      const r = Math.floor((py - bounds.sceneY) / cellH);
      if (c >= 0 && c < cols && r >= 0 && r < rows) {
        if (grid[r][c] !== 'D' || ch === 'D') grid[r][c] = ch;
      }
    }
  }

  // Mark lights
  for (const l of scene.lights || []) {
    if (l.hidden) continue;
    const c = Math.floor((Number(l.x) - bounds.sceneX) / cellW);
    const r = Math.floor((Number(l.y) - bounds.sceneY) / cellH);
    if (c >= 0 && c < cols && r >= 0 && r < rows && grid[r][c] !== '#' && grid[r][c] !== 'D') {
      grid[r][c] = '*';
    }
  }

  // Mark existing tokens (highest visual priority)
  for (const t of scene.tokens || []) {
    const cx = Number(t.x) + (Number(t.width || 1) * bounds.gridSize) / 2;
    const cy = Number(t.y) + (Number(t.height || 1) * bounds.gridSize) / 2;
    const c = Math.floor((cx - bounds.sceneX) / cellW);
    const r = Math.floor((cy - bounds.sceneY) / cellH);
    if (c >= 0 && c < cols && r >= 0 && r < rows) {
      grid[r][c] = t.disposition === 1 ? 'P' : t.disposition === -1 ? 'E' : 'N';
    }
  }

  return {
    legend: multiRoom
      ? '1-9=room# #=wall D=door *=light P=friendly E=hostile N=neutral .=open'
      : '.=open #=wall D=door *=light P=friendly E=hostile N=neutral',
    xRange: [bounds.sceneX, bounds.sceneX + bounds.sceneWidth],
    yRange: [bounds.sceneY, bounds.sceneY + bounds.sceneHeight],
    rows: grid.map((row) => row.join('')),
  };
}

/**
 * Resolve a room reference (by ID like "R2" or label/note substring).
 */
export function findRoomInModel(model, query) {
  const q = String(query ?? '').trim();
  if (!q) return null;
  const upper = q.toUpperCase();
  if (model.roomsById.has(upper)) return model.roomsById.get(upper);
  const lower = q.toLowerCase();
  return (
    model.rooms.find((r) => r.label && r.label.toLowerCase() === lower) ||
    model.rooms.find((r) => r.label && r.label.toLowerCase().includes(lower)) ||
    model.rooms.find((r) =>
      r.notes.some((n) => n.text.toLowerCase().includes(lower)),
    ) ||
    model.rooms.find((r) =>
      r.drawings.some((d) => d.text.toLowerCase().includes(lower)),
    ) ||
    null
  );
}

const QUADRANT_ANCHORS = {
  center: [0.5, 0.5],
  middle: [0.5, 0.5],
  north: [0.5, 0.15],
  n: [0.5, 0.15],
  south: [0.5, 0.85],
  s: [0.5, 0.85],
  east: [0.85, 0.5],
  e: [0.85, 0.5],
  west: [0.15, 0.5],
  w: [0.15, 0.5],
  northeast: [0.85, 0.15],
  ne: [0.85, 0.15],
  northwest: [0.15, 0.15],
  nw: [0.15, 0.15],
  southeast: [0.85, 0.85],
  se: [0.85, 0.85],
  southwest: [0.15, 0.85],
  sw: [0.15, 0.85],
};

/**
 * Resolve an anchor (`room`, `near`, or explicit `x`/`y`) into
 * `{ x, y, roomId, source }`.
 */
export function resolvePlacementAnchor(scene, model, spec = {}) {
  const { bounds } = model;

  if (spec.room) {
    const room = findRoomInModel(model, spec.room);
    if (room) {
      return {
        x: room.center.x + bounds.gridSize / 2,
        y: room.center.y + bounds.gridSize / 2,
        roomId: room.id,
        source: `room:${room.id}`,
      };
    }
  }

  if (spec.near) {
    const q = String(spec.near).trim();
    const qLower = q.toLowerCase();

    // 1. Quadrant keyword
    const qKey = qLower.replace(/[\s_-]+/g, '');
    if (QUADRANT_ANCHORS[qKey]) {
      const [fx, fy] = QUADRANT_ANCHORS[qKey];
      const ax = bounds.sceneX + bounds.sceneWidth * fx;
      const ay = bounds.sceneY + bounds.sceneHeight * fy;
      return {
        x: ax,
        y: ay,
        roomId: model.roomAtPoint(ax, ay),
        source: `quadrant:${qKey}`,
      };
    }

    // 2. Room ID / label
    const room = findRoomInModel(model, q);
    if (room) {
      return {
        x: room.center.x + bounds.gridSize / 2,
        y: room.center.y + bounds.gridSize / 2,
        roomId: room.id,
        source: `room:${room.id}`,
      };
    }

    // 3. Existing token
    const tokens = Array.from(scene.tokens || []);
    const tok =
      scene.tokens?.get?.(q) ||
      tokens.find((t) => t.name?.toLowerCase() === qLower) ||
      tokens.find((t) => t.name?.toLowerCase().includes(qLower));
    if (tok) {
      const cx = Number(tok.x) + (Number(tok.width || 1) * bounds.gridSize) / 2;
      const cy = Number(tok.y) + (Number(tok.height || 1) * bounds.gridSize) / 2;
      return {
        x: cx,
        y: cy,
        roomId: model.roomAtPoint(cx, cy),
        source: `token:${tok.name}`,
      };
    }

    // 4. Scene note / map pin
    const notes = Array.from(scene.notes || []);
    const note =
      notes.find((n) => String(n.text || n.label || n.entry?.name || '').toLowerCase() === qLower) ||
      notes.find((n) => String(n.text || n.label || n.entry?.name || '').toLowerCase().includes(qLower));
    if (note) {
      const nx = Number(note.x);
      const ny = Number(note.y);
      return {
        x: nx,
        y: ny,
        roomId: model.roomAtPoint(nx, ny),
        source: `note:${note.text || note.label || note.entry?.name}`,
      };
    }

    // 5. Drawing text
    const drawings = Array.from(scene.drawings || []);
    const drawing = drawings.find((d) =>
      String(d.text || '').toLowerCase().includes(qLower),
    );
    if (drawing) {
      const dx = Number(drawing.x) + Number(drawing.shape?.width || 0) / 2;
      const dy = Number(drawing.y) + Number(drawing.shape?.height || 0) / 2;
      return {
        x: dx,
        y: dy,
        roomId: model.roomAtPoint(dx, dy),
        source: `drawing:${drawing.text}`,
      };
    }
  }

  if (spec.x !== undefined && spec.x !== null && spec.y !== undefined && spec.y !== null) {
    const ax = Number(spec.x);
    const ay = Number(spec.y);
    return {
      x: ax,
      y: ay,
      roomId: model.roomAtPoint(ax, ay),
      source: 'coords',
    };
  }

  // Default: playable scene center (accounting for padding)
  const cx = bounds.sceneX + bounds.sceneWidth / 2;
  const cy = bounds.sceneY + bounds.sceneHeight / 2;
  return {
    x: cx,
    y: cy,
    roomId: model.roomAtPoint(cx, cy),
    source: 'scene_center',
  };
}

/**
 * Find `count` smart grid-snapped positions for a token of size (tokW, tokH)
 * honoring room, distance, formation, LOS, lighting, wall, and overlap constraints.
 */
export function findSmartTokenPositions(scene, model, spec, count, tokW, tokH, occupiedSet) {
  const { bounds, walls } = model;
  const g = bounds.gridSize;
  const pxPerUnit = g / bounds.gridDistance;

  const snapToGrid = spec.snap_to_grid !== false;
  const avoidWalls = spec.avoid_walls !== false;
  const avoidOverlap = spec.avoid_overlap !== false;
  const requireLos = Boolean(spec.require_los);
  const lightingPref = String(spec.lighting || 'any').trim().toLowerCase();
  const formation = String(spec.formation || (spec.room ? 'spread' : 'cluster'))
    .trim()
    .toLowerCase();

  // If caller explicitly disabled all smart checks and gave exact x/y, place directly
  if (
    !snapToGrid &&
    !avoidWalls &&
    !avoidOverlap &&
    spec.x !== undefined &&
    spec.y !== undefined
  ) {
    const positions = [];
    for (let i = 0; i < count; i++) {
      positions.push({
        x: Number(spec.x) + (i % 5) * g,
        y: Number(spec.y) + Math.floor(i / 5) * g,
        room: model.roomAtPoint(Number(spec.x), Number(spec.y)),
      });
    }
    return { positions, warnings: [] };
  }

  const anchor = resolvePlacementAnchor(scene, model, spec);
  const targetRoomId = spec.room
    ? findRoomInModel(model, spec.room)?.id || anchor.roomId
    : spec.same_room !== false && (spec.near || spec.x !== undefined)
      ? anchor.roomId
      : null;

  const desiredDistUnits =
    spec.distance_ft !== undefined && spec.distance_ft !== null
      ? Number(spec.distance_ft)
      : null;
  const minDistUnits =
    spec.min_distance_ft !== undefined && spec.min_distance_ft !== null
      ? Number(spec.min_distance_ft)
      : desiredDistUnits !== null
        ? Math.max(0, desiredDistUnits - bounds.gridDistance)
        : 0;
  const maxDistUnits =
    spec.max_distance_ft !== undefined && spec.max_distance_ft !== null
      ? Number(spec.max_distance_ft)
      : desiredDistUnits !== null
        ? desiredDistUnits + bounds.gridDistance * 2
        : null;

  const cw = Math.max(1, Math.ceil(tokW));
  const ch = Math.max(1, Math.ceil(tokH));
  const maxCol = Math.max(0, bounds.cols - cw);
  const maxRow = Math.max(0, bounds.rows - ch);

  // Collect candidate grid cells
  const buildCandidates = (enforceRoom, enforceWalls, enforceOverlap, enforceLos, enforceLight) => {
    const cands = [];
    for (let r = 0; r <= maxRow; r++) {
      for (let c = 0; c <= maxCol; c++) {
        if (enforceOverlap && footprintOccupied(occupiedSet, c, r, cw, ch)) {
          continue;
        }
        const cx = bounds.sceneX + (c + tokW / 2) * g;
        const cy = bounds.sceneY + (r + tokH / 2) * g;

        if (enforceRoom && targetRoomId) {
          if (model.roomAtPoint(cx, cy) !== targetRoomId) continue;
        }
        if (enforceWalls && footprintBlockedByWalls(bounds, c, r, tokW, tokH, walls)) {
          continue;
        }
        if (enforceLos && segmentBlockedByWalls(anchor.x, anchor.y, cx, cy, walls, 'sight')) {
          continue;
        }
        if (enforceLight && (lightingPref === 'lit' || lightingPref === 'dark')) {
          const lit = isPointLit(scene, bounds, cx, cy, walls);
          if (lightingPref === 'lit' && !lit) continue;
          if (lightingPref === 'dark' && lit) continue;
        }

        const distPx = Math.hypot(cx - anchor.x, cy - anchor.y);
        const distUnits = distPx / pxPerUnit;
        cands.push({
          col: c,
          row: r,
          x: bounds.sceneX + c * g,
          y: bounds.sceneY + r * g,
          cx,
          cy,
          distPx,
          distUnits,
          angle: Math.atan2(cy - anchor.y, cx - anchor.x),
        });
      }
    }
    return cands;
  };

  const warnings = [];
  let candidates = buildCandidates(
    Boolean(targetRoomId),
    avoidWalls,
    avoidOverlap,
    requireLos,
    lightingPref !== 'any',
  );

  // Progressive fallback if constraints are too tight for `count`
  if (candidates.length < count && lightingPref !== 'any') {
    warnings.push(`Relaxed lighting="${lightingPref}" preference due to limited space.`);
    candidates = buildCandidates(Boolean(targetRoomId), avoidWalls, avoidOverlap, requireLos, false);
  }
  if (candidates.length < count && requireLos) {
    warnings.push('Relaxed line-of-sight constraint due to limited open cells.');
    candidates = buildCandidates(Boolean(targetRoomId), avoidWalls, avoidOverlap, false, false);
  }
  if (candidates.length < count && targetRoomId) {
    warnings.push(`Relaxed room constraint (${targetRoomId}) due to limited open cells.`);
    candidates = buildCandidates(false, avoidWalls, avoidOverlap, false, false);
  }
  if (candidates.length < count && avoidOverlap) {
    warnings.push('Relaxed overlap avoidance due to crowded scene.');
    candidates = buildCandidates(false, avoidWalls, false, false, false);
  }
  if (candidates.length === 0) {
    // Ultimate fallback: snapped anchor
    const { col, row } = worldToCell(bounds, anchor.x, anchor.y);
    const fallback = {
      col,
      row,
      x: bounds.sceneX + col * g,
      y: bounds.sceneY + row * g,
      cx: bounds.sceneX + (col + tokW / 2) * g,
      cy: bounds.sceneY + (row + tokH / 2) * g,
      distPx: 0,
      distUnits: 0,
      angle: 0,
    };
    candidates = [fallback];
  }

  // Filter by min/max distance if feasible
  let pool = candidates;
  if (minDistUnits > 0 || maxDistUnits !== null) {
    const inBand = candidates.filter(
      (c) =>
        c.distUnits >= minDistUnits - 0.1 &&
        (maxDistUnits === null || c.distUnits <= maxDistUnits + 0.1),
    );
    if (inBand.length >= count) {
      pool = inBand;
    } else if (inBand.length > 0) {
      // Prioritize in-band, then nearest to target distance
      pool = candidates;
    }
  }

  const targetDist =
    desiredDistUnits !== null
      ? desiredDistUnits
      : minDistUnits > 0
        ? minDistUnits
        : 0;

  // Score distance closeness
  const distScore = (c) => Math.abs(c.distUnits - targetDist);

  const chosen = [];
  const markChosen = (pick) => {
    chosen.push(pick);
    for (let dc = 0; dc < cw; dc++) {
      for (let dr = 0; dr < ch; dr++) {
        occupiedSet.add(`${pick.col + dc},${pick.row + dr}`);
      }
    }
  };

  const remaining = () =>
    pool.filter((c) => !avoidOverlap || !footprintOccupied(occupiedSet, c.col, c.row, cw, ch));

  if (formation === 'spread') {
    // First token near target distance / center, subsequent tokens maximize min distance from chosen
    pool.sort((a, b) => distScore(a) - distScore(b));
    for (let i = 0; i < count; i++) {
      const avail = remaining();
      if (avail.length === 0) break;
      if (chosen.length === 0) {
        markChosen(avail[0]);
      } else {
        let best = avail[0];
        let bestScore = -Infinity;
        for (const cand of avail) {
          let minD = Infinity;
          for (const prev of chosen) {
            const d = Math.hypot(cand.cx - prev.cx, cand.cy - prev.cy);
            if (d < minD) minD = d;
          }
          // Balance spread with staying near target distance if one was requested
          const score =
            minD - (desiredDistUnits !== null ? distScore(cand) * pxPerUnit * 1.5 : 0);
          if (score > bestScore) {
            bestScore = score;
            best = cand;
          }
        }
        markChosen(best);
      }
    }
  } else if (formation === 'ring' || formation === 'flank') {
    const desiredAngleOffset = formation === 'flank' ? Math.PI : (2 * Math.PI) / Math.max(1, count);
    const baseAngle = 0;
    for (let i = 0; i < count; i++) {
      const avail = remaining();
      if (avail.length === 0) break;
      const targetAngle = baseAngle + i * desiredAngleOffset;
      avail.sort((a, b) => {
        const angDiffA = Math.abs(Math.atan2(Math.sin(a.angle - targetAngle), Math.cos(a.angle - targetAngle)));
        const angDiffB = Math.abs(Math.atan2(Math.sin(b.angle - targetAngle), Math.cos(b.angle - targetAngle)));
        const scoreA = distScore(a) * 1.2 + angDiffA * bounds.gridDistance * 2;
        const scoreB = distScore(b) * 1.2 + angDiffB * bounds.gridDistance * 2;
        return scoreA - scoreB;
      });
      markChosen(avail[0]);
    }
  } else if (formation === 'line') {
    // Pick best starting cell, then extend along the row (or column if horizontal is blocked)
    pool.sort((a, b) => distScore(a) - distScore(b));
    const first = remaining()[0];
    if (first) {
      markChosen(first);
      for (let i = 1; i < count; i++) {
        const avail = remaining();
        if (avail.length === 0) break;
        const last = chosen[chosen.length - 1];
        avail.sort((a, b) => {
          const sameRowA = a.row === first.row ? 0 : 1;
          const sameRowB = b.row === first.row ? 0 : 1;
          if (sameRowA !== sameRowB) return sameRowA - sameRowB;
          const da = Math.hypot(a.cx - last.cx, a.cy - last.cy);
          const db = Math.hypot(b.cx - last.cx, b.cy - last.cy);
          return da - db;
        });
        markChosen(avail[0]);
      }
    }
  } else {
    // 'cluster' (default): closest valid cells to target distance / anchor
    pool.sort((a, b) => distScore(a) - distScore(b));
    for (let i = 0; i < count; i++) {
      const avail = remaining();
      if (avail.length === 0) break;
      markChosen(avail[0]);
    }
  }

  // If still short (e.g. tiny room), reuse anchor fallback
  while (chosen.length < count) {
    const last = chosen[chosen.length - 1] || candidates[0];
    chosen.push({ ...last });
  }

  return {
    anchor: {
      source: anchor.source,
      x: Math.round(anchor.x),
      y: Math.round(anchor.y),
      room: anchor.roomId,
    },
    positions: chosen.map((p) => ({
      x: Math.round(p.x),
      y: Math.round(p.y),
      room: model.roomAtPoint(p.cx, p.cy),
    })),
    warnings,
  };
}

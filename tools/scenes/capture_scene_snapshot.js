import { computeRegionBounds, findScene } from '../helpers.js';
import { registerTool } from '../registry.js';
import {
  cellRangeToRect,
  cellToLabel,
  colToLetters,
  getSceneBounds,
  parseCellLabel,
} from '../spatial_helpers.js';

function chooseGridLabelStep(cellPx) {
  if (cellPx >= 24) return 1;
  if (cellPx >= 13) return 2;
  if (cellPx >= 7) return 5;
  return 10;
}

function drawChessboardGridOverlay(
  ctx,
  outW,
  outH,
  cropX,
  cropY,
  cropW,
  cropH,
  scale,
  sceneX,
  sceneY,
  gridSize,
) {
  const g = Math.max(20, Number(gridSize) || 100);
  const cellPx = g * scale;
  const labelStep = chooseGridLabelStep(cellPx);
  const fontSize = Math.max(9, Math.min(13, Math.round(Math.min(outW / 85, cellPx * 0.48))));

  const firstCol = Math.max(0, Math.floor((cropX - sceneX) / g));
  const lastCol = Math.max(firstCol, Math.floor((cropX + cropW - sceneX) / g));
  const firstRow = Math.max(0, Math.floor((cropY - sceneY) / g));
  const lastRow = Math.max(firstRow, Math.floor((cropY + cropH - sceneY) / g));

  ctx.save();
  ctx.font = `bold ${fontSize}px monospace`;
  ctx.textBaseline = 'middle';

  // Draw grid lines (minor every cell if visible, major every 5 cells)
  const lineStep = cellPx >= 10 ? 1 : labelStep;
  for (let c = firstCol; c <= lastCol + 1; c += lineStep) {
    const wx = sceneX + c * g;
    const sx = Math.round((wx - cropX) * scale);
    if (sx < 0 || sx > outW) continue;
    ctx.strokeStyle = c % 5 === 0 ? 'rgba(255, 255, 255, 0.30)' : 'rgba(255, 255, 255, 0.13)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(sx + 0.5, 0);
    ctx.lineTo(sx + 0.5, outH);
    ctx.stroke();
  }

  for (let r = firstRow; r <= lastRow + 1; r += lineStep) {
    const wy = sceneY + r * g;
    const sy = Math.round((wy - cropY) * scale);
    if (sy < 0 || sy > outH) continue;
    ctx.strokeStyle = r % 5 === 0 ? 'rgba(255, 255, 255, 0.30)' : 'rgba(255, 255, 255, 0.13)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, sy + 0.5);
    ctx.lineTo(outW, sy + 0.5);
    ctx.stroke();
  }

  // Draw top column letters (A, B, C...) centered in each column
  for (let c = firstCol; c <= lastCol; c++) {
    if (c % labelStep !== 0) continue;
    const cx = sceneX + (c + 0.5) * g;
    const sx = Math.round((cx - cropX) * scale);
    if (sx < 22 || sx > outW - 10) continue;

    const label = colToLetters(c);
    const padX = 3;
    const textW = ctx.measureText(label).width;
    const boxW = textW + padX * 2;
    const boxH = fontSize + 5;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.80)';
    ctx.fillRect(sx - boxW / 2, 2, boxW, boxH);
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.fillText(label, sx, 2 + boxH / 2);
  }

  // Draw left row numbers (1, 2, 3...) centered in each row
  for (let r = firstRow; r <= lastRow; r++) {
    if (r % labelStep !== 0) continue;
    const cy = sceneY + (r + 0.5) * g;
    const sy = Math.round((cy - cropY) * scale);
    if (sy < 22 || sy > outH - 10) continue;

    const label = String(r + 1);
    const padX = 3;
    const textW = ctx.measureText(label).width;
    const boxW = textW + padX * 2;
    const boxH = fontSize + 5;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.80)';
    ctx.fillRect(2, sy - boxH / 2, boxW, boxH);
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'left';
    ctx.fillText(label, 2 + padX, sy);
  }

  // Subtle interior Grid-of-Mark cell labels (e.g. E5, J10) so VLMs don't have to trace back to edges
  const interiorStep = cellPx >= 42 ? 2 : cellPx >= 24 ? 3 : cellPx >= 14 ? 4 : 5;
  const innerFontSize = Math.max(9, Math.min(11, fontSize - 1));
  ctx.font = `bold ${innerFontSize}px monospace`;
  ctx.textAlign = 'center';
  for (let r = firstRow + 1; r <= lastRow; r++) {
    if (r % interiorStep !== 0) continue;
    const cy = sceneY + (r + 0.5) * g;
    const sy = Math.round((cy - cropY) * scale);
    if (sy < 28 || sy > outH - 18) continue;
    for (let c = firstCol + 1; c <= lastCol; c++) {
      if (c % interiorStep !== 0) continue;
      const cx = sceneX + (c + 0.5) * g;
      const sx = Math.round((cx - cropX) * scale);
      if (sx < 30 || sx > outW - 22) continue;

      const label = cellToLabel(c, r);
      const textW = ctx.measureText(label).width;
      const boxW = textW + 6;
      const boxH = innerFontSize + 4;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
      ctx.fillRect(sx - boxW / 2, sy - boxH / 2, boxW, boxH);
      ctx.fillStyle = 'rgba(248, 250, 252, 0.82)';
      ctx.fillText(label, sx, sy);
    }
  }

  ctx.restore();
}

function drawRegionOverlays(ctx, scene, outW, outH, cropX, cropY, cropW, cropH, scale) {
  const regions = Array.from(scene.regions || []);
  if (regions.length === 0) return;

  const fontSize = Math.max(10, Math.min(13, Math.round(outW / 90)));
  ctx.save();
  ctx.font = `bold ${fontSize}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const reg of regions) {
    const shapes = Array.from(reg.shapes || []);
    if (shapes.length === 0) continue;
    const color = reg.color ? String(reg.color) : '#38bdf8';

    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);

    for (const s of shapes) {
      if (s.hole) continue;
      const type = String(s.type || '').toLowerCase();
      ctx.beginPath();
      if (type === 'rectangle') {
        const rx = (Number(s.x || 0) - cropX) * scale;
        const ry = (Number(s.y || 0) - cropY) * scale;
        const rw = Number(s.width || 0) * scale;
        const rh = Number(s.height || 0) * scale;
        if (s.rotation) {
          ctx.save();
          ctx.translate(rx + rw / 2, ry + rh / 2);
          ctx.rotate((Number(s.rotation) * Math.PI) / 180);
          ctx.rect(-rw / 2, -rh / 2, rw, rh);
          ctx.restore();
        } else {
          ctx.rect(rx, ry, rw, rh);
        }
      } else if (type === 'ellipse') {
        const cx = (Number(s.x || 0) - cropX) * scale;
        const cy = (Number(s.y || 0) - cropY) * scale;
        const rx = Number(s.radiusX || 0) * scale;
        const ry = Number(s.radiusY || 0) * scale;
        const rot = (Number(s.rotation || 0) * Math.PI) / 180;
        ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), rot, 0, Math.PI * 2);
      } else if (type === 'circle') {
        const cx = (Number(s.x || 0) - cropX) * scale;
        const cy = (Number(s.y || 0) - cropY) * scale;
        const r = Number(s.radius || 0) * scale;
        ctx.arc(cx, cy, Math.max(1, r), 0, Math.PI * 2);
      } else if (type === 'polygon' && Array.isArray(s.points) && s.points.length >= 6) {
        for (let i = 0; i + 1 < s.points.length; i += 2) {
          const px = (Number(s.points[i]) - cropX) * scale;
          const py = (Number(s.points[i + 1]) - cropY) * scale;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      } else {
        continue;
      }
      ctx.globalAlpha = 0.14;
      ctx.fill();
      ctx.globalAlpha = 0.85;
      ctx.stroke();
    }
    ctx.restore();

    // Draw region name badge at region bounding center
    const bounds = computeRegionBounds(reg);
    if (!bounds) continue;
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height / 2;
    if (cx < cropX || cx > cropX + cropW || cy < cropY || cy > cropY + cropH) {
      continue;
    }
    const sx = Math.round((cx - cropX) * scale);
    const sy = Math.min(outH - 12, Math.max(14, Math.round((cy - cropY) * scale)));
    const label = String(reg.name || 'Region').trim();
    const textW = ctx.measureText(label).width;
    const boxW = textW + 10;
    const boxH = fontSize + 6;

    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.fillRect(sx - boxW / 2, sy - boxH / 2, boxW, boxH);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(sx - boxW / 2 + 0.5, sy - boxH / 2 + 0.5, boxW - 1, boxH - 1);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(label, sx, sy);
  }

  ctx.restore();
}

function drawTokenLabels(ctx, scene, outW, outH, cropX, cropY, cropW, cropH, scale, gridSize) {
  const tokens = Array.from(scene.tokens || []);
  if (tokens.length === 0) return;

  const fontSize = Math.max(10, Math.min(13, Math.round(outW / 95)));
  ctx.save();
  ctx.font = `bold ${fontSize}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const tok of tokens) {
    const tokW = (Number(tok.width) || 1) * gridSize;
    const tokH = (Number(tok.height) || 1) * gridSize;
    const cx = Number(tok.x) + tokW / 2;
    const bottomY = Number(tok.y) + tokH;

    if (
      cx < cropX ||
      cx > cropX + cropW ||
      bottomY < cropY ||
      Number(tok.y) > cropY + cropH
    ) {
      continue;
    }

    const sx = Math.round((cx - cropX) * scale);
    const sy = Math.min(outH - 10, Math.max(12, Math.round((bottomY - cropY) * scale) + 8));
    const rawName = String(tok.name || 'Token').trim();
    const label = tok.hidden ? `[Hidden] ${rawName}` : rawName;

    const textW = ctx.measureText(label).width;
    const boxW = textW + 8;
    const boxH = fontSize + 5;

    ctx.fillStyle = tok.hidden ? 'rgba(30, 41, 59, 0.82)' : 'rgba(0, 0, 0, 0.78)';
    ctx.fillRect(sx - boxW / 2, sy - boxH / 2, boxW, boxH);
    ctx.strokeStyle =
      tok.disposition === 1
        ? '#22c55e'
        : tok.disposition === -1
          ? '#ef4444'
          : '#eab308';
    ctx.lineWidth = 1;
    ctx.strokeRect(sx - boxW / 2 + 0.5, sy - boxH / 2 + 0.5, boxW - 1, boxH - 1);

    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, sx, sy);
  }

  ctx.restore();
}

async function waitForCanvasScene(sceneId, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      globalThis.canvas?.ready &&
      globalThis.canvas?.scene?.id === sceneId &&
      globalThis.canvas?.app?.renderer
    ) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return Boolean(
    globalThis.canvas?.ready && globalThis.canvas?.scene?.id === sceneId,
  );
}

function parseDataUrl(dataUrl, fallbackMime = 'image/jpeg') {
  const str = String(dataUrl || '');
  const match = str.match(/^data:([^;]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], base64: match[2] };
  }
  return { mimeType: fallbackMime, base64: str };
}

async function captureSceneSnapshot(game, payload = {}) {
  const rawQuery = String(payload.query ?? '').trim();
  const scene = findScene(game, rawQuery, true);
  if (!scene) {
    return {
      error: rawQuery
        ? `Scene not found: ${rawQuery}`
        : 'No viewed or active scene found to snapshot.',
    };
  }

  const maxDimension = Math.min(
    2048,
    Math.max(256, Math.round(Number(payload.max_dimension || 1024))),
  );
  const formatKey = String(payload.format || 'jpeg')
    .trim()
    .toLowerCase();
  const mimeType =
    formatKey === 'png'
      ? 'image/png'
      : formatKey === 'webp'
        ? 'image/webp'
        : 'image/jpeg';
  const quality = Math.min(1, Math.max(0.3, Number(payload.quality || 0.84)));

  if (
    payload.switch_view !== false &&
    globalThis.canvas?.scene?.id !== scene.id &&
    typeof scene.view === 'function'
  ) {
    try {
      await scene.view();
      await waitForCanvasScene(scene.id, 4000);
    } catch (_) {}
  }

  const canvasObj = globalThis.canvas;
  const canExtractLive = Boolean(
    canvasObj?.ready &&
      canvasObj?.scene?.id === scene.id &&
      canvasObj?.app?.renderer?.extract &&
      canvasObj?.stage &&
      globalThis.PIXI?.RenderTexture,
  );

  if (!canExtractLive) {
    if (typeof scene.createThumbnail === 'function') {
      try {
        const thumbRes = await scene.createThumbnail({
          width: maxDimension,
          height: maxDimension,
        });
        if (thumbRes?.thumb) {
          const parsed = parseDataUrl(thumbRes.thumb, 'image/webp');
          return {
            sceneId: scene.id,
            sceneName: scene.name,
            mode: 'thumbnail_fallback',
            mimeType: parsed.mimeType,
            imageBase64: parsed.base64,
            imageWidth: thumbRes.width ?? null,
            imageHeight: thumbRes.height ?? null,
            bounds: {
              x: 0,
              y: 0,
              width: scene.width,
              height: scene.height,
            },
            gridSize: scene.grid?.size ?? 100,
            gridDistance: scene.grid?.distance ?? 5,
            gridUnits: scene.grid?.units ?? 'ft',
          };
        }
      } catch (_) {}
    }
    return {
      error: `Live WebGL canvas is not ready for scene "${scene.name}". Ensure the GM browser tab has the canvas enabled and viewing the scene.`,
    };
  }

  const dims = canvasObj.dimensions || {};
  const gridSize = scene.grid?.size || dims.size || 100;
  const sceneRectX = dims.sceneX ?? 0;
  const sceneRectY = dims.sceneY ?? 0;
  const sceneRectW = dims.sceneWidth ?? scene.width ?? 2000;
  const sceneRectH = dims.sceneHeight ?? scene.height ?? 2000;

  let mode = String(payload.mode || 'scene')
    .trim()
    .toLowerCase();
  const focusTokenQuery = String(payload.focus_token || '').trim();
  const hasExplicitCell = Boolean(payload.cell || payload.cell_range);
  const hasExplicitRegion =
    hasExplicitCell ||
    (payload.x !== undefined &&
      payload.x !== null &&
      payload.y !== undefined &&
      payload.y !== null);

  if (focusTokenQuery || hasExplicitRegion) {
    mode = 'region';
  }

  let cropX = sceneRectX;
  let cropY = sceneRectY;
  let cropW = sceneRectW;
  let cropH = sceneRectH;

  if (mode === 'viewport') {
    const screen = canvasObj.app.renderer.screen;
    const topLeft = canvasObj.stage.toLocal({ x: 0, y: 0 });
    const bottomRight = canvasObj.stage.toLocal({
      x: screen.width,
      y: screen.height,
    });
    cropX = topLeft.x;
    cropY = topLeft.y;
    cropW = Math.max(100, bottomRight.x - topLeft.x);
    cropH = Math.max(100, bottomRight.y - topLeft.y);
  } else if (mode === 'region') {
    const regW = Math.max(
      gridSize * 2,
      Number(payload.width || gridSize * 12),
    );
    const regH = Math.max(
      gridSize * 2,
      Number(payload.height || gridSize * 12),
    );
    if (focusTokenQuery) {
      const fq = focusTokenQuery.toLowerCase();
      const tok =
        scene.tokens.get(focusTokenQuery) ||
        scene.tokens.find((t) => t.name?.toLowerCase() === fq) ||
        scene.tokens.find((t) => t.name?.toLowerCase().includes(fq));
      if (!tok) {
        return {
          error: `Token not found on scene "${scene.name}": ${focusTokenQuery}`,
        };
      }
      const centerX = tok.x + ((tok.width || 1) * gridSize) / 2;
      const centerY = tok.y + ((tok.height || 1) * gridSize) / 2;
      cropX = centerX - regW / 2;
      cropY = centerY - regH / 2;
      cropW = regW;
      cropH = regH;
    } else if (payload.cell_range) {
      const bounds = getSceneBounds(scene);
      const rect = cellRangeToRect(bounds, payload.cell_range);
      if (!rect) {
        return { error: `Invalid cell_range: ${payload.cell_range}` };
      }
      cropX = rect.x;
      cropY = rect.y;
      cropW = Math.max(gridSize * 2, rect.width);
      cropH = Math.max(gridSize * 2, rect.height);
    } else if (payload.cell) {
      const parsed = parseCellLabel(payload.cell);
      if (!parsed) {
        return { error: `Invalid cell label: ${payload.cell}` };
      }
      const centerX = sceneRectX + (parsed.col + 0.5) * gridSize;
      const centerY = sceneRectY + (parsed.row + 0.5) * gridSize;
      const radiusCells = Number(payload.radius_cells || 0);
      const cw = radiusCells > 0 ? radiusCells * 2 * gridSize : regW;
      const ch = radiusCells > 0 ? radiusCells * 2 * gridSize : regH;
      cropX = centerX - cw / 2;
      cropY = centerY - ch / 2;
      cropW = cw;
      cropH = ch;
    } else {
      cropX = Number(payload.x);
      cropY = Number(payload.y);
      cropW = regW;
      cropH = regH;
    }
  } else if (payload.include_padding) {
    cropX = 0;
    cropY = 0;
    cropW = dims.width || sceneRectW;
    cropH = dims.height || sceneRectH;
  }

  const scale = Math.min(1, maxDimension / Math.max(cropW, cropH));
  const outW = Math.max(1, Math.round(cropW * scale));
  const outH = Math.max(1, Math.round(cropH * scale));

  const renderer = canvasObj.app.renderer;
  const stage = canvasObj.stage;
  const rt = PIXI.RenderTexture.create({
    width: outW,
    height: outH,
    resolution: 1,
  });

  const prevPivotX = stage.pivot.x;
  const prevPivotY = stage.pivot.y;
  const prevPosX = stage.position.x;
  const prevPosY = stage.position.y;
  const prevScaleX = stage.scale.x;
  const prevScaleY = stage.scale.y;

  let extractedCanvas = null;
  try {
    stage.pivot.set(cropX, cropY);
    stage.position.set(0, 0);
    stage.scale.set(scale, scale);

    renderer.render(stage, {
      renderTexture: rt,
      clear: true,
    });
  } finally {
    stage.pivot.set(prevPivotX, prevPivotY);
    stage.position.set(prevPosX, prevPosY);
    stage.scale.set(prevScaleX, prevScaleY);
  }

  try {
    extractedCanvas = await renderer.extract.canvas(rt);
  } finally {
    rt.destroy(true);
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const ctx = outCanvas.getContext('2d');
  ctx.fillStyle = scene.backgroundColor || '#111111';
  ctx.fillRect(0, 0, outW, outH);
  ctx.drawImage(extractedCanvas, 0, 0, outW, outH);

  const showRegions = payload.show_regions !== false && (scene.regions?.size ?? 0) > 0;
  if (showRegions) {
    drawRegionOverlays(
      ctx,
      scene,
      outW,
      outH,
      cropX,
      cropY,
      cropW,
      cropH,
      scale,
    );
  }

  if (payload.show_token_labels !== false) {
    drawTokenLabels(
      ctx,
      scene,
      outW,
      outH,
      cropX,
      cropY,
      cropW,
      cropH,
      scale,
      gridSize,
    );
  }

  if (payload.show_coordinates !== false) {
    drawChessboardGridOverlay(
      ctx,
      outW,
      outH,
      cropX,
      cropY,
      cropW,
      cropH,
      scale,
      sceneRectX,
      sceneRectY,
      gridSize,
    );
  }

  const dataUrl = outCanvas.toDataURL(mimeType, quality);
  const parsed = parseDataUrl(dataUrl, mimeType);
  const visFirstCol = Math.max(0, Math.floor((cropX - sceneRectX) / gridSize));
  const visLastCol = Math.max(visFirstCol, Math.floor((cropX + cropW - sceneRectX - 1) / gridSize));
  const visFirstRow = Math.max(0, Math.floor((cropY - sceneRectY) / gridSize));
  const visLastRow = Math.max(visFirstRow, Math.floor((cropY + cropH - sceneRectY - 1) / gridSize));

  return {
    sceneId: scene.id,
    sceneName: scene.name,
    mode,
    mimeType: parsed.mimeType,
    imageBase64: parsed.base64,
    imageWidth: outW,
    imageHeight: outH,
    scale: Number(scale.toFixed(4)),
    bounds: {
      x: Math.round(cropX),
      y: Math.round(cropY),
      width: Math.round(cropW),
      height: Math.round(cropH),
    },
    gridOrigin: { x: Math.round(sceneRectX), y: Math.round(sceneRectY) },
    visibleCellRange: `${cellToLabel(visFirstCol, visFirstRow)}:${cellToLabel(visLastCol, visLastRow)}`,
    gridSize,
    gridDistance: scene.grid?.distance ?? 5,
    gridUnits: scene.grid?.units ?? 'ft',
    darkness: scene.environment?.darknessLevel ?? scene.darkness ?? 0,
    tokensVisible: scene.tokens?.size ?? 0,
    coordinateOverlay: payload.show_coordinates !== false,
    tokenLabels: payload.show_token_labels !== false,
    ...(showRegions ? { regionOverlays: true } : {}),
  };
}

registerTool('capture_scene_snapshot', captureSceneSnapshot);

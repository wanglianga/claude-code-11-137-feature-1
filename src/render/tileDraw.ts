// 渲染共用底层：图集贴片绘制、指定格矩形的区域渲染（导出 / 预览同源）、逐格像素核对。
// 分块渲染器与逐格直绘都走 drawAtlasTile，保证“接头正确性”只有一套掩码实现。

import type { AtlasInfo, ProjectData, RegionRect, RenderStats, TerrainDef } from '../core/types';
import { atlasIndexFor, computeMask } from '../core/masks';
import { cellKey } from '../core/coords';
import { layerKind } from '../core/model';

export interface AtlasSource {
  /** HTMLCanvasElement（内置图集）或 HTMLImageElement（重开/上传）。 */
  image: CanvasImageSource;
  info: AtlasInfo;
}

export interface CellRenderInfo {
  x: number;
  y: number;
  layerId: string;
  terrainId: string;
  mask: number;
  atlasIndex: number;
}

/**
 * 按“固定图集索引”绘制一个贴片（装饰层专用：贴片索引来自候选定义，绝不按掩码求）。
 * 与 drawAtlasTile 共用图集裁剪与统计口径，但完全绕开 terrain.mapping。
 */
export function drawAtlasTileByIndex(
  ctx: CanvasRenderingContext2D,
  atlas: AtlasSource,
  atlasIndex: number,
  dx: number,
  dy: number,
  destSize: number,
  stats?: RenderStats,
): void {
  const cols = atlas.info.cols;
  const col = atlasIndex % cols;
  const row = Math.floor(atlasIndex / cols);
  const ts = atlas.info.tileSize;
  ctx.drawImage(atlas.image, col * ts, row * ts, ts, ts, dx, dy, destSize, destSize);
  if (stats) {
    stats.frameTileBlits += 1;
    stats.tileBlitsTotal += 1;
  }
}

/** 绘制一个图集贴片到目标矩形，并累计贴片绘制计数。 */
export function drawAtlasTile(
  ctx: CanvasRenderingContext2D,
  atlas: AtlasSource,
  terrain: TerrainDef,
  mask: number,
  dx: number,
  dy: number,
  destSize: number,
  stats?: RenderStats,
): number {
  const index = atlasIndexFor(terrain, mask);
  const cols = atlas.info.cols;
  const col = index % cols;
  const row = Math.floor(index / cols);
  const ts = atlas.info.tileSize;
  ctx.drawImage(
    atlas.image,
    col * ts,
    row * ts,
    ts,
    ts,
    dx,
    dy,
    destSize,
    destSize,
  );
  if (stats) {
    stats.frameTileBlits += 1;
    stats.tileBlitsTotal += 1;
  }
  return index;
}

export interface RegionRenderResult {
  canvas: HTMLCanvasElement;
  rect: RegionRect;
  /** 输出中每格的像素边长。 */
  tilePx: number;
  cells: CellRenderInfo[];
  /** 实际参与渲染的图层 id（可见性过滤后）。 */
  renderedLayerIds: string[];
}

/**
 * 按用户指定格矩形把工程渲染到 canvas（导出 PNG 与区域预览共用）。
 * @param scale 相对图集源贴片的倍数（1=源分辨率，2/4=放大导出）。
 * @param visibleOnly true 时跳过隐藏图层（导出行为）；false 用于自检对照。
 */
export function renderRegion(
  canvas: HTMLCanvasElement,
  project: ProjectData,
  atlas: AtlasSource,
  rect: RegionRect,
  scale = 1,
  visibleOnly = true,
): RegionRenderResult {
  const tilePx = Math.max(1, Math.round(atlas.info.tileSize * scale));
  canvas.width = rect.w * tilePx;
  canvas.height = rect.h * tilePx;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法创建 2D 上下文');
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const terrainById = new Map(project.terrains.map((t) => [t.id, t]));
  const cells: CellRenderInfo[] = [];
  const renderedLayerIds: string[] = [];

  for (const layer of project.layers) {
    if (visibleOnly && !layer.visible) continue;
    renderedLayerIds.push(layer.id);
    ctx.save();
    ctx.globalAlpha = layer.opacity;
    if (layerKind(layer) === 'decoration') {
      // 装饰层：格值是候选 id，贴片索引直接取候选定义（固定贴片，不按掩码求）。
      const byId = new Map((layer.decorations ?? []).map((d) => [d.id, d]));
      for (let y = rect.y; y < rect.y + rect.h; y++) {
        for (let x = rect.x; x < rect.x + rect.w; x++) {
          const cid = layer.cells[cellKey(x, y)];
          if (!cid) continue;
          const cand = byId.get(cid);
          if (!cand) continue;
          drawAtlasTileByIndex(
            ctx,
            atlas,
            cand.atlasIndex,
            (x - rect.x) * tilePx,
            (y - rect.y) * tilePx,
            tilePx,
          );
          cells.push({ x, y, layerId: layer.id, terrainId: cid, mask: -1, atlasIndex: cand.atlasIndex });
        }
      }
      ctx.restore();
      continue;
    }
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      for (let x = rect.x; x < rect.x + rect.w; x++) {
        const tid = layer.cells[cellKey(x, y)];
        if (!tid) continue;
        const terrain = terrainById.get(tid);
        if (!terrain) continue;
        const mask = computeMask(layer, x, y, tid);
        const index = drawAtlasTile(
          ctx,
          atlas,
          terrain,
          mask,
          (x - rect.x) * tilePx,
          (y - rect.y) * tilePx,
          tilePx,
        );
        cells.push({ x, y, layerId: layer.id, terrainId: tid, mask, atlasIndex: index });
      }
    }
    ctx.restore();
  }

  return { canvas, rect, tilePx, cells, renderedLayerIds };
}

/** 计算单个格块的 FNV-1a 像素哈希（用于逐格核对）。 */
export function hashCellBlock(imageData: ImageData, tilePx: number, cx: number, cy: number): string {
  const startX = cx * tilePx;
  const startY = cy * tilePx;
  let h = 0x811c9dc5;
  const data = imageData.data;
  for (let y = 0; y < tilePx; y++) {
    const rowOffset = (startY + y) * imageData.width + startX;
    for (let x = 0; x < tilePx; x++) {
      const i = (rowOffset + x) * 4;
      // 混入 RGBA 四通道。
      h ^= data[i];
      h = Math.imul(h, 0x01000193);
      h ^= data[i + 1];
      h = Math.imul(h, 0x01000193);
      h ^= data[i + 2];
      h = Math.imul(h, 0x01000193);
      h ^= data[i + 3];
      h = Math.imul(h, 0x01000193);
    }
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export interface CellCompareMismatch {
  cellX: number;
  cellY: number;
  hashA: string;
  hashB: string;
}

export interface CellCompareResult {
  totalCells: number;
  matched: number;
  mismatches: CellCompareMismatch[];
  identical: boolean;
}

/**
 * 逐格核对两张同尺寸区域画布（每格 tilePx×tilePx）。
 * 用于“导出 PNG 解码回的像素”与“区域预览画布”逐格比对。
 */
export function compareCanvasesCellByCell(
  canvasA: HTMLCanvasElement,
  canvasB: HTMLCanvasElement,
  rect: RegionRect,
  tilePx: number,
): CellCompareResult {
  const ctxA = canvasA.getContext('2d', { willReadFrequently: true });
  const ctxB = canvasB.getContext('2d', { willReadFrequently: true });
  if (!ctxA || !ctxB) throw new Error('无法读取画布像素');
  const imgA = ctxA.getImageData(0, 0, canvasA.width, canvasA.height);
  const imgB = ctxB.getImageData(0, 0, canvasB.width, canvasB.height);
  const mismatches: CellCompareMismatch[] = [];
  let matched = 0;
  let total = 0;
  for (let cy = 0; cy < rect.h; cy++) {
    for (let cx = 0; cx < rect.w; cx++) {
      total++;
      const ha = hashCellBlock(imgA, tilePx, cx, cy);
      const hb = hashCellBlock(imgB, tilePx, cx, cy);
      if (ha === hb) matched++;
      else mismatches.push({ cellX: rect.x + cx, cellY: rect.y + cy, hashA: ha, hashB: hb });
    }
  }
  return { totalCells: total, matched, mismatches, identical: mismatches.length === 0 };
}

/** 把 canvas 编码为 PNG Blob。 */
export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNG 编码失败'));
    }, 'image/png');
  });
}

/** 把 Blob 解码到一个新 canvas（用于导出文件回读核对）。 */
export async function blobToCanvas(blob: Blob): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadHtmlImage(url);
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('无法创建画布');
    ctx.drawImage(img, 0, 0);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('PNG 回读失败'));
    img.src = src;
  });
}

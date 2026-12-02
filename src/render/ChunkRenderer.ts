// 分块离屏缓存渲染器（默认模式）+ 逐格直绘模式（对照）。
//
// 块组织：CHUNK_SIZE×CHUNK_SIZE 格为一个离屏画布，原生分辨率
// CHUNK_SIZE * atlas.tileSize（与视图缩放无关，反复平移只做 drawImage 复用）。
// 每个图层独立一套块缓存（键含 layerId），合成时按图层顺序与 opacity 叠到主画布。
//
// 失效纪律：
//  - 编辑/撤销后由 EditorStore 用 affectedChunkKeys 标记“变化格+四邻”所在块；
//  - 映射变更按 ChunkIndex 的地形引用精确失效；图集变更 / 载入工程 / 重置时全部失效；
//  - 重建时先 clearRect 再按当前模型重算掩码，因此旧块像素不可能盖回新接头。

import type { ProjectData, RenderStats } from '../core/types';
import {
  CHUNK_SIZE,
  chunkCoord,
  chunkKey,
  visibleCellRange,
  type ViewTransform,
} from '../core/coords';
import { ChunkIndex } from '../core/chunkIndex';
import { computeMask } from '../core/masks';
import { cellKey } from '../core/coords';
import { layerKind } from '../core/model';
import { drawAtlasTile, drawAtlasTileByIndex, type AtlasSource } from './tileDraw';

interface ChunkCanvasEntry {
  canvas: HTMLCanvasElement;
  pixelSize: number;
}

export class ChunkRenderer {
  readonly index = new ChunkIndex();
  private chunkCanvases = new Map<string, ChunkCanvasEntry>();

  constructor(private readonly stats: RenderStats) {}

  /** 载入新工程 / 替换图集源后彻底重置（画布与账本、累计指标都清零）。 */
  reset(): void {
    this.chunkCanvases.clear();
    this.index.clear();
    this.rebuildsThisFrame = 0;
    this.stats.tileBlitsTotal = 0;
    this.stats.chunkRebuildsTotal = 0;
    this.stats.rebuiltPixelsTotal = 0;
    this.stats.retainedPixelsTotal = 0;
    this.stats.chunkRebuildsLastAction = 0;
  }

  /** 删除某图层的全部缓存块。 */
  dropLayer(layerId: string): void {
    const prefix = `${layerId}@`;
    for (const key of Array.from(this.chunkCanvases.keys())) {
      if (key.startsWith(prefix)) this.chunkCanvases.delete(key);
    }
    this.index.dropLayer(layerId);
  }

  /** 所有块标记脏（图集替换 / 工程切换）。 */
  invalidateAll(): void {
    this.index.markAllDirty();
  }

  /** 映射变更：只失效引用该地形的块，返回受影响块键。 */
  invalidateTerrainMapping(terrainId: string): string[] {
    return this.index.markTerrainDirty(terrainId);
  }

  /** 一批格变化对应的脏块标记（传入 affectedChunkKeys 的结果即可）。 */
  markDirty(keys: ReadonlySet<string> | Iterable<string>): void {
    this.index.markDirty(keys);
  }

  get cachedChunkCount(): number {
    return this.chunkCanvases.size;
  }

  /** 供自检 / 调试读取某块的离屏画布（不存在返回 null）。 */
  getChunkCanvas(key: string): HTMLCanvasElement | null {
    return this.chunkCanvases.get(key)?.canvas ?? null;
  }

  /** 重建单个脏块（如需要），返回块画布。 */
  private ensureChunk(
    key: string,
    layerId: string,
    cx: number,
    cy: number,
    project: ProjectData,
    atlas: AtlasSource,
  ): HTMLCanvasElement {
    const pixelSize = CHUNK_SIZE * atlas.info.tileSize;
    let entry = this.chunkCanvases.get(key);
    if (!entry) {
      const canvas = document.createElement('canvas');
      canvas.width = pixelSize;
      canvas.height = pixelSize;
      entry = { canvas, pixelSize };
      this.chunkCanvases.set(key, entry);
    }
    if (!this.index.has(key) || this.index.isDirty(key)) {
      this.rebuildChunk(entry.canvas, key, layerId, cx, cy, project, atlas, pixelSize);
    }
    return entry.canvas;
  }

  private rebuildChunk(
    canvas: HTMLCanvasElement,
    key: string,
    layerId: string,
    cx: number,
    cy: number,
    project: ProjectData,
    atlas: AtlasSource,
    pixelSize: number,
  ): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('块画布 2D 上下文不可用');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, pixelSize, pixelSize);

    const layer = project.layers.find((l) => l.id === layerId);
    if (!layer) {
      this.index.markRebuilt(key, [], pixelSize);
      return;
    }
    const terrainById = new Map(project.terrains.map((t) => [t.id, t]));
    const decorationById =
      layerKind(layer) === 'decoration'
        ? new Map((layer.decorations ?? []).map((d) => [d.id, d]))
        : null;
    const tilePx = atlas.info.tileSize;
    const x0 = cx * CHUNK_SIZE;
    const y0 = cy * CHUNK_SIZE;
    const refs = new Set<string>();

    for (let ly = 0; ly < CHUNK_SIZE; ly++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const x = x0 + lx;
        const y = y0 + ly;
        const tid = layer.cells[cellKey(x, y)];
        if (!tid) continue;
        if (decorationById) {
          // 固定贴片装饰层：不参与地形掩码，直接按候选定义里的图集索引绘制。
          const cand = decorationById.get(tid);
          if (!cand) continue;
          refs.add(tid);
          drawAtlasTileByIndex(ctx, atlas, cand.atlasIndex, lx * tilePx, ly * tilePx, tilePx, this.stats);
          continue;
        }
        const terrain = terrainById.get(tid);
        if (!terrain) continue;
        refs.add(tid);
        // 每次重建都按当前模型与当前映射重新求接头。
        const mask = computeMask(layer, x, y, tid);
        drawAtlasTile(ctx, atlas, terrain, mask, lx * tilePx, ly * tilePx, tilePx, this.stats);
      }
    }
    this.index.markRebuilt(key, refs, pixelSize);
  }

  /**
   * 渲染一帧到主画布（CSS 像素坐标系；调用方负责 dpr transform 与背景/网格）。
   * mode='chunks' 走离屏块复用；mode='direct' 每帧直接绘制可见格（对照路径）。
   */
  renderFrame(
    ctx: CanvasRenderingContext2D,
    cssWidth: number,
    cssHeight: number,
    project: ProjectData,
    atlas: AtlasSource,
    view: ViewTransform,
    mode: 'chunks' | 'direct',
  ): void {
    // 每帧计数重置（累计值在 stats 上持续累加）。
    this.stats.frameVisibleCells = 0;
    this.stats.frameTileBlits = 0;
    this.stats.chunksDrawnFrame = 0;
    this.stats.retainedPixelsFrame = 0;
    this.stats.chunkRebuildsLastAction = 0;

    if (mode === 'direct') {
      this.renderDirect(ctx, cssWidth, cssHeight, project, atlas, view);
    } else {
      this.renderChunks(ctx, cssWidth, cssHeight, project, atlas, view);
      this.stats.chunkRebuildsLastAction = this.rebuildsThisFrame;
      this.rebuildsThisFrame = 0;
    }

    this.stats.chunksCached = this.chunkCanvases.size;
    this.stats.chunkRebuildsTotal = this.index.chunkRebuildsTotal;
    this.stats.rebuiltPixelsTotal = this.index.rebuiltPixelsTotal;
    this.stats.mode = mode;
  }

  private rebuildsThisFrame = 0;

  private renderChunks(
    ctx: CanvasRenderingContext2D,
    cssWidth: number,
    cssHeight: number,
    project: ProjectData,
    atlas: AtlasSource,
    view: ViewTransform,
  ): void {
    const range = visibleCellRange(cssWidth, cssHeight, view);
    const cxMin = chunkCoord(range.minX);
    const cxMax = chunkCoord(range.maxX);
    const cyMin = chunkCoord(range.minY);
    const cyMax = chunkCoord(range.maxY);
    const chunkScreen = CHUNK_SIZE * view.scale;

    for (const layer of project.layers) {
      if (!layer.visible) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      for (let cy = cyMin; cy <= cyMax; cy++) {
        for (let cx = cxMin; cx <= cxMax; cx++) {
          const key = chunkKey(layer.id, cx, cy);
          const wasDirty = this.index.isDirty(key) || !this.index.has(key);
          const canvas = this.ensureChunk(key, layer.id, cx, cy, project, atlas);
          if (wasDirty) this.rebuildsThisFrame += 1;
          const dx = cx * CHUNK_SIZE * view.scale + view.offsetX;
          const dy = cy * CHUNK_SIZE * view.scale + view.offsetY;
          ctx.drawImage(canvas, dx, dy, chunkScreen, chunkScreen);
          this.stats.chunksDrawnFrame += 1;
          const pixels = canvas.width * canvas.height;
          this.stats.retainedPixelsFrame += pixels;
          this.stats.retainedPixelsTotal += pixels;
        }
      }
      ctx.restore();
    }
  }

  private renderDirect(
    ctx: CanvasRenderingContext2D,
    cssWidth: number,
    cssHeight: number,
    project: ProjectData,
    atlas: AtlasSource,
    view: ViewTransform,
  ): void {
    const range = visibleCellRange(cssWidth, cssHeight, view);
    const terrainById = new Map(project.terrains.map((t) => [t.id, t]));
    const size = view.scale;
    for (const layer of project.layers) {
      if (!layer.visible) continue;
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      if (layerKind(layer) === 'decoration') {
        const byId = new Map((layer.decorations ?? []).map((d) => [d.id, d]));
        for (let y = range.minY; y <= range.maxY; y++) {
          for (let x = range.minX; x <= range.maxX; x++) {
            const cid = layer.cells[cellKey(x, y)];
            if (!cid) continue;
            const cand = byId.get(cid);
            if (!cand) continue;
            this.stats.frameVisibleCells += 1;
            const dx = x * view.scale + view.offsetX;
            const dy = y * view.scale + view.offsetY;
            drawAtlasTileByIndex(ctx, atlas, cand.atlasIndex, dx, dy, size, this.stats);
          }
        }
        ctx.restore();
        continue;
      }
      for (let y = range.minY; y <= range.maxY; y++) {
        for (let x = range.minX; x <= range.maxX; x++) {
          const tid = layer.cells[cellKey(x, y)];
          if (!tid) continue;
          const terrain = terrainById.get(tid);
          if (!terrain) continue;
          this.stats.frameVisibleCells += 1;
          const mask = computeMask(layer, x, y, tid);
          const dx = x * view.scale + view.offsetX;
          const dy = y * view.scale + view.offsetY;
          drawAtlasTile(ctx, atlas, terrain, mask, dx, dy, size, this.stats);
        }
      }
      ctx.restore();
    }
  }
}

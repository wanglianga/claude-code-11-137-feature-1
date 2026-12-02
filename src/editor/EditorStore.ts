// 编辑器中央仓库：把纯核心模型 / 历史 / 分块渲染器 / IndexedDB 存储 / React 订阅串起来。
// React 组件通过 useSyncExternalStore 订阅 version；Canvas 的 rAF 直接读可变字段，
// 不经过 React 渲染，保证平移缩放与绘制的流畅。

import { SceneModel, uid, layerKind } from '../core/model';
import { HistoryStack, StrokeTransaction, type PoolSnapshot } from '../core/history';
import { ChunkRenderer } from '../render/ChunkRenderer';
import type { AtlasSource } from '../render/tileDraw';
import {
  createEmptyStats,
  type CellRef,
  type DecorationTileDef,
  type ProjectData,
  type RenderStats,
  type ToolId,
} from '../core/types';
import {
  affectedChunkKeys,
  screenToCell,
  zoomAt,
  type ViewTransform,
} from '../core/coords';
import { planStrokeSegment, planRect, type GridPoint } from '../core/ops';
import { computeMask, atlasIndexFor } from '../core/masks';
import {
  buildStripCandidates,
  buildStripRegion,
  buildTwoByTwoCandidates,
  createDefaultAtlas,
  createDemoProject,
  defaultDecorationCandidates,
  loadImageFromDataUrl,
  type DefaultAtlasBundle,
} from '../atlas/defaultAtlas';
import {
  decorationSignature,
  solveDecoration,
  verifyDecorationAssignment,
  type DecorationBoundary,
  type DecorationConstraintInput,
  type DecorationSolveResult,
  type DecorationVerifyResult,
} from '../core/decorations';
import {
  AUTOSAVE_ID,
  createDefaultStorage,
  type ProjectRecord,
  type ProjectStorage,
} from '../core/storage';
import { serializeProject, parseProjectFile, downloadTextFile, collectDecorationRegistry } from '../core/serialize';

export type ModalKind = null | 'projects' | 'export' | 'selftest' | 'help' | 'decoration';

/**
 * 装饰花墙工作区状态（仅用于预览/校验，不写入正式层，直到“一次应用”且独立检查通过）。
 * 所有输入按值保存；任何改动后 draft 失效（见 invalidateDecorationPreview）。
 */
export interface DecorationWorkspace {
  /** 容器名（通常是一张装饰层；尚未存在则只在 apply 时创建）。 */
  layerId: string | null;
  candidates: DecorationTileDef[];
  region: { x: number; y: number; w: number; h: number };
  boundary: DecorationBoundary;
  /** cellKey -> candidateId。 */
  locks: Record<string, string>;
  budget: number;
  /** 最近一次求解+逐边校验的结果（未求解为 null）。 */
  draft: DecorationDraft | null;
  /** 当前编辑输入对应的签名；与 draft.signature 不同则说明旧预览失效。 */
  signature: string;
}

export interface DecorationDraft {
  signature: string;
  solve: DecorationSolveResult;
  verify: DecorationVerifyResult | null;
  /** 只有 solved 且 verify.ok 才能一键应用。 */
  applicable: boolean;
  /** known：正常结果；stale：输入已变、旧预览作废。 */
  state: 'known' | 'stale';
  message: string;
}

export function createDefaultDecorationWorkspace(): DecorationWorkspace {
  return {
    layerId: null,
    candidates: defaultDecorationCandidates(),
    region: { x: 0, y: 0, w: 3, h: 6 },
    boundary: { top: null, right: null, bottom: null, left: null },
    locks: {},
    budget: 20000,
    draft: null,
    signature: '',
  };
}

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error' | 'ok';
}

interface PanGesture {
  kind: 'pan';
  pointerId: number;
  startX: number;
  startY: number;
  offX: number;
  offY: number;
}

interface StrokeGesture {
  kind: 'stroke';
  pointerId: number;
  layerId: string;
  tool: 'brush' | 'erase';
  tx: StrokeTransaction;
  lastCell: GridPoint;
}

interface RectGesture {
  kind: 'rect';
  pointerId: number;
  start: GridPoint;
  current: GridPoint;
}

type Gesture = PanGesture | StrokeGesture | RectGesture;

export interface ProjectMeta {
  id: string;
  name: string;
  savedAt: string;
}

const DEFAULT_VIEW: ViewTransform = { scale: 30, offsetX: 160, offsetY: 120 };

export class EditorStore {
  model!: SceneModel;
  history = new HistoryStack();
  stats: RenderStats = createEmptyStats('chunks');
  renderer = new ChunkRenderer(this.stats);
  storage: ProjectStorage = createDefaultStorage();

  atlas: AtlasSource | null = null;
  atlasBundle: DefaultAtlasBundle | null = null;

  tool: ToolId = 'brush';
  activeTerrainId = 'dirt';
  brushRadius = 0;
  renderMode: 'chunks' | 'direct' = 'chunks';

  view: ViewTransform = { ...DEFAULT_VIEW };
  viewSize = { w: 1280, h: 800 };

  activeLayerId = 'layer-road-main';
  selected: CellRef | null = null;
  hover: GridPoint | null = null;
  spacePan = false;

  modal: ModalKind = null;
  projectList: ProjectMeta[] = [];
  autosaveMeta: ProjectMeta | null = null;
  toast: Toast | null = null;
  /** 装饰花墙工作区（固定贴片装饰层 / 边色约束 / 预览与校验）。 */
  decoration: DecorationWorkspace = createDefaultDecorationWorkspace();

  ready = false;
  initError: string | null = null;
  /** 最近一次批量操作标记的脏块数（供状态栏/统计提示）。 */
  lastDirtyMarked = 0;

  version = 0;
  private listeners = new Set<() => void>();
  private gesture: Gesture | null = null;
  rectDraft: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private toastId = 0;
  private lastStatsEmit = 0;

  // ---- React 订阅 ----
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = (): number => this.version;

  /** 当前是否处于平移手势（供画布光标样式）。 */
  get panning(): boolean {
    return this.gesture?.kind === 'pan';
  }

  emit(): void {
    this.version += 1;
    for (const fn of this.listeners) fn();
  }

  showToast(text: string, kind: Toast['kind'] = 'info'): void {
    this.toast = { id: ++this.toastId, text, kind };
    this.emit();
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toast = null;
      this.emit();
    }, 3200);
  }

  setModal(m: ModalKind): void {
    this.modal = m;
    this.emit();
    if (m === 'projects') void this.refreshProjectList();
    if (m === 'decoration') this.openDecorationWorkspace();
  }

  // ---- 图层种类 ----

  /** 由各装饰层汇聚工程级“装饰候选库”（重开/撤销后恢复边色来源的集中记录）。 */
  syncDecorationRegistry(): void {
    if (!this.model) return;
    this.model.data.decorations = collectDecorationRegistry(this.model.data.layers);
  }

  layerKindOf(layerId: string): 'terrain' | 'decoration' | null {
    const l = this.model?.getLayer(layerId);
    return l ? layerKind(l) : null;
  }

  isTerrainLayer(layerId: string): boolean {
    return this.layerKindOf(layerId) === 'terrain';
  }

  /** 新建固定贴片装饰层（携带默认演示候选），并设为活动层。 */
  addDecorationLayer(): void {
    const l = this.model.addDecorationLayer('装饰花墙', defaultDecorationCandidates());
    this.activeLayerId = l.id;
    this.emit();
    this.scheduleAutosave();
    this.showToast('已新增固定贴片装饰层（含默认演示候选）', 'ok');
  }

  /** rAF 循环每帧调用：更新 fps 并以 ~4Hz 把统计推给 React 面板。 */
  frameTick(nowMs: number, fps: number): void {
    this.stats.fps = fps;
    if (nowMs - this.lastStatsEmit > 250) {
      this.lastStatsEmit = nowMs;
      this.emit();
    }
  }

  // ---- 初始化 / 工程装载 ----

  async init(): Promise<void> {
    try {
      // 1) 优先恢复上次自动保存（验证“关闭后重开”）。
      const auto = await this.storage.load(AUTOSAVE_ID).catch(() => null);
      if (auto && auto.data) {
        await this.loadProject(auto.data, undefined, { silent: true });
        this.autosaveMeta = { id: auto.id, name: auto.name, savedAt: auto.savedAt };
        this.showToast(`已恢复上次自动保存的工程：${auto.name}`, 'ok');
      } else {
        // 2) 首次启动：生成内置图集 + 跨块验证演示工程。
        const bundle = createDefaultAtlas();
        this.atlasBundle = bundle;
        const demo = createDemoProject(bundle);
        this.loadProjectData(demo, { image: bundle.canvas, info: bundle.info }, { fit: true });
        this.scheduleAutosave();
      }
      this.ready = true;
      await this.refreshProjectList();
      this.emit();
    } catch (e) {
      this.initError = (e as Error).message;
      this.ready = true;
      this.emit();
    }
  }

  /** 从存储/文件载入工程：异步重建图集图像。 */
  async loadProject(
    data: ProjectData,
    atlasOverride?: AtlasSource,
    opts: { silent?: boolean } = {},
  ): Promise<void> {
    let atlas: AtlasSource | undefined = atlasOverride;
    if (!atlas) {
      const img = await loadImageFromDataUrl(data.atlas.dataUrl);
      atlas = { image: img, info: data.atlas };
    }
    this.loadProjectData(data, atlas, { fit: true });
    if (!opts.silent) this.showToast(`已打开工程：${data.name}`, 'ok');
    this.scheduleAutosave();
  }

  private loadProjectData(
    data: ProjectData,
    atlas: AtlasSource,
    opts: { fit?: boolean } = {},
  ): void {
    this.model = new SceneModel(data);
    this.atlas = atlas;
    this.history.clear();
    this.renderer.reset();
    Object.assign(this.stats, createEmptyStats(this.renderMode));
    this.selected = null;
    this.hover = null;
    this.gesture = null;
    this.rectDraft = null;
    // 装饰工作区：绑定工程中已有的固定贴片装饰层（没有则清空层绑定，应用时再新建）。
    const deco = data.layers.find((l) => layerKind(l) === 'decoration') ?? null;
    this.decoration = createDefaultDecorationWorkspace();
    if (deco) {
      this.decoration.layerId = deco.id;
      this.decoration.candidates = (deco.decorations ?? []).map((d) => ({ ...d, edges: { ...d.edges } }));
    }
    this.syncDecorationRegistry();
    // 活动图层默认取最顶层可见图层。
    const visibleTop = [...data.layers].reverse().find((l) => l.visible);
    this.activeLayerId = visibleTop?.id ?? data.layers[data.layers.length - 1]?.id ?? '';
    if (opts.fit !== false) this.fitView();
    this.emit();
  }

  /** 新建空白工程（沿用内置虚构图集与全部地形定义）。 */
  newBlankProject(): void {
    const bundle = createDefaultAtlas();
    this.atlasBundle = bundle;
    const now = new Date().toISOString();
    const data: ProjectData = {
      format: 'ortho-tile-scene',
      formatVersion: 1,
      id: uid('project'),
      name: '未命名场景',
      createdAt: now,
      updatedAt: now,
      atlas: bundle.info,
      terrains: bundle.terrains.map((t) => ({ ...t, mapping: [...t.mapping] })),
      layers: [{ id: uid('layer'), name: '图层 1', visible: true, opacity: 1, cells: {} }],
    };
    this.loadProjectData(data, { image: bundle.canvas, info: bundle.info }, { fit: true });
    this.setModal(null);
    this.scheduleAutosave();
    this.showToast('已新建空白工程（内置图集与 4 种地形可用）', 'ok');
  }

  /** 重新载入内置跨块验证演示工程。 */
  loadDemoProject(): void {
    const bundle = createDefaultAtlas();
    this.atlasBundle = bundle;
    const demo = createDemoProject(bundle);
    this.loadProjectData(demo, { image: bundle.canvas, info: bundle.info }, { fit: true });
    this.setModal(null);
    this.scheduleAutosave();
    this.showToast('已载入跨块验证工程：含跨块拐弯、边界擦除点与跨层验证层', 'ok');
  }

  async refreshProjectList(): Promise<void> {
    try {
      const records = await this.storage.list();
      this.projectList = records
        .filter((r) => r.id !== AUTOSAVE_ID)
        .map((r) => ({ id: r.id, name: r.name, savedAt: r.savedAt }));
      const auto = records.find((r) => r.id === AUTOSAVE_ID);
      this.autosaveMeta = auto ? { id: auto.id, name: auto.name, savedAt: auto.savedAt } : null;
      this.emit();
    } catch {
      // 存储不可用时列表保持为空。
    }
  }

  // ---- 持久化 ----

  async saveNamed(name?: string): Promise<void> {
    if (!this.model) return;
    const finalName = (name ?? this.model.data.name).trim() || '未命名场景';
    this.model.data.name = finalName;
    const record: ProjectRecord = {
      id: this.model.id,
      name: finalName,
      savedAt: new Date().toISOString(),
      data: this.model.data,
    };
    try {
      await this.storage.save(record);
      await this.refreshProjectList();
      this.scheduleAutosave();
      this.showToast(`已保存到 IndexedDB：${finalName}（图集随工程保存）`, 'ok');
    } catch (e) {
      this.showToast(`保存失败: ${(e as Error).message}`, 'error');
    }
  }

  async openRecord(id: string): Promise<void> {
    const rec = await this.storage.load(id);
    if (!rec) {
      this.showToast('记录不存在或已被删除', 'error');
      return;
    }
    try {
      await this.loadProject(rec.data);
      this.setModal(null);
    } catch (e) {
      this.showToast(`打开失败: ${(e as Error).message}`, 'error');
    }
  }

  async deleteRecord(id: string): Promise<void> {
    await this.storage.remove(id);
    await this.refreshProjectList();
    this.showToast('已删除工程记录', 'info');
  }

  exportJson(): void {
    if (!this.model) return;
    const text = serializeProject(this.model.data);
    const safe = this.model.data.name.replace(/[^\w一-龥-]+/g, '_') || 'scene';
    downloadTextFile(`${safe}.tileproj.json`, text);
    this.showToast('已导出 JSON（含地形身份、16 项映射与图集 dataURL）', 'ok');
  }

  async importJsonFile(file: File): Promise<void> {
    try {
      const text = await file.text();
      const data = parseProjectFile(text);
      await this.loadProject(data);
      this.setModal(null);
      this.showToast(`已导入工程：${data.name}`, 'ok');
    } catch (e) {
      this.showToast(`导入失败: ${(e as Error).message}`, 'error');
    }
  }

  private scheduleAutosave(): void {
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    this.autosaveTimer = setTimeout(() => {
      void this.flushAutosave();
    }, 900);
  }

  private async flushAutosave(): Promise<void> {
    if (!this.model) return;
    const record: ProjectRecord = {
      id: AUTOSAVE_ID,
      name: this.model.data.name,
      savedAt: new Date().toISOString(),
      data: this.model.data,
    };
    try {
      await this.storage.save(record);
      this.autosaveMeta = { id: AUTOSAVE_ID, name: record.name, savedAt: record.savedAt };
    } catch {
      // 自动保存失败不打断编辑；手动保存仍会报错提示。
    }
  }

  // ---- 视图 ----

  setViewSize(w: number, h: number): void {
    this.viewSize.w = w;
    this.viewSize.h = h;
  }

  fitView(bounds?: { minX: number; minY: number; maxX: number; maxY: number } | null): void {
    const b = bounds ?? this.model?.contentBounds() ?? demoViewFallback();
    if (!b) return;
    const padCells = 6;
    const bw = b.maxX - b.minX + 1 + padCells * 2;
    const bh = b.maxY - b.minY + 1 + padCells * 2;
    const { w, h } = this.viewSize;
    const scale = Math.max(4, Math.min(96, Math.min(w / bw, h / bh)));
    const centerWorldX = (b.minX + b.maxX + 1) / 2;
    const centerWorldY = (b.minY + b.maxY + 1) / 2;
    this.view = {
      scale,
      offsetX: w / 2 - centerWorldX * scale,
      offsetY: h / 2 - centerWorldY * scale,
    };
    this.emit();
  }

  zoomBy(factor: number, sx?: number, sy?: number): void {
    const x = sx ?? this.viewSize.w / 2;
    const y = sy ?? this.viewSize.h / 2;
    this.view = zoomAt(this.view, x, y, factor);
    this.emit();
  }

  resetView(): void {
    this.fitView();
  }

  /** 把指定格居中到视口（检查器按钮）。 */
  centerOnCell(x: number, y: number): void {
    const { w, h } = this.viewSize;
    this.view = {
      ...this.view,
      offsetX: w / 2 - (x + 0.5) * this.view.scale,
      offsetY: h / 2 - (y + 0.5) * this.view.scale,
    };
    this.emit();
  }

  onWheel(e: WheelEvent): void {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const factor = Math.exp(-e.deltaY * 0.0015);
    this.view = zoomAt(this.view, sx, sy, factor);
    this.emit();
  }

  // ---- 工具与选择 ----

  setTool(t: ToolId): void {
    this.tool = t;
    this.emit();
  }

  setActiveTerrain(id: string): void {
    this.activeTerrainId = id;
    if (this.tool === 'pick') this.tool = 'brush';
    this.emit();
  }

  setBrushRadius(r: number): void {
    this.brushRadius = r;
    this.emit();
  }

  setRenderMode(m: 'chunks' | 'direct'): void {
    this.renderMode = m;
    this.stats.mode = m;
    // 切到直绘再切回块模式时，块缓存仍在；切模式不丢正确性。
    this.emit();
  }

  setActiveLayer(id: string): void {
    this.activeLayerId = id;
    this.emit();
  }

  setSpacePan(v: boolean): void {
    this.spacePan = v;
    this.emit();
  }

  selectCell(ref: CellRef | null): void {
    this.selected = ref;
    this.emit();
  }

  // ---- 图层操作 ----

  addLayer(): void {
    const l = this.model.addLayer(`图层 ${this.model.data.layers.length + 1}`);
    this.activeLayerId = l.id;
    this.emit();
    this.scheduleAutosave();
  }

  removeLayer(id: string): void {
    const idx = this.model.data.layers.findIndex((l) => l.id === id);
    this.model.removeLayer(id);
    this.renderer.dropLayer(id);
    if (this.activeLayerId === id) {
      const next = this.model.data.layers[Math.max(0, idx - 1)] ?? this.model.data.layers[0];
      this.activeLayerId = next?.id ?? '';
    }
    if (this.selected?.layerId === id) this.selected = null;
    this.emit();
    this.scheduleAutosave();
  }

  moveLayer(id: string, delta: -1 | 1): void {
    if (this.model.moveLayer(id, delta)) {
      this.emit();
      this.scheduleAutosave();
    }
  }

  duplicateLayer(id: string): void {
    const copy = this.model.duplicateLayer(id);
    if (copy) {
      this.activeLayerId = copy.id;
      this.emit();
      this.scheduleAutosave();
    }
  }

  toggleLayerVisible(id: string): void {
    const l = this.model.getLayer(id);
    if (!l) return;
    l.visible = !l.visible;
    this.emit();
    this.scheduleAutosave();
  }

  setLayerOpacity(id: string, opacity: number): void {
    const l = this.model.getLayer(id);
    if (!l) return;
    l.opacity = Math.min(1, Math.max(0, opacity));
    this.emit();
    this.scheduleAutosave();
  }

  renameLayer(id: string, name: string): void {
    const l = this.model.getLayer(id);
    if (!l || !name.trim()) return;
    l.name = name.trim();
    this.emit();
    this.scheduleAutosave();
  }

  // ---- 地形 / 映射 / 图集 ----

  setMappingEntry(terrainId: string, mask: number, atlasIndex: number): void {
    if (this.model.setMappingEntry(terrainId, mask, atlasIndex)) {
      // 映射变更追到引用块：只有重建引用该地形的块才能用上新索引。
      const hit = this.renderer.invalidateTerrainMapping(terrainId);
      this.lastDirtyMarked = hit.length;
      this.emit();
      this.scheduleAutosave();
    }
  }

  async uploadAtlas(
    file: File,
    grid: { cols: number; rows: number; tileSize: number },
  ): Promise<void> {
    if (!Number.isInteger(grid.cols) || grid.cols <= 0 ||
        !Number.isInteger(grid.rows) || grid.rows <= 0 ||
        !Number.isInteger(grid.tileSize) || grid.tileSize <= 0) {
      throw new Error('图集网格列数/行数/单片像素必须是正整数');
    }
    const dataUrl = await readFileAsDataUrl(file);
    const img = await loadImageFromDataUrl(dataUrl);
    // 校验图像实际尺寸与网格一致（允许 1px 误差以防个别编码器 padding）。
    const expectW = grid.cols * grid.tileSize;
    const expectH = grid.rows * grid.tileSize;
    if (Math.abs(img.naturalWidth - expectW) > 2 || Math.abs(img.naturalHeight - expectH) > 2) {
      throw new Error(
        `图像尺寸 ${img.naturalWidth}×${img.naturalHeight} 与网格 ${grid.cols}×${grid.rows}、单片 ${grid.tileSize}（应为 ${expectW}×${expectH}）不一致`,
      );
    }
    const info = {
      name: file.name || 'uploaded-atlas.png',
      cols: grid.cols,
      rows: grid.rows,
      tileSize: grid.tileSize,
      dataUrl,
    };
    const total = grid.cols * grid.rows;
    for (const t of this.model.data.terrains) {
      for (const idx of t.mapping) {
        if (idx < 0 || idx >= total) {
          throw new Error(`映射索引 ${idx} 超出新图集 ${grid.cols}×${grid.rows}=${total} 格，请先在映射编辑器中修正`);
        }
      }
    }
    this.model.replaceAtlas(info);
    this.atlas = { image: img, info };
    this.atlasBundle = null;
    this.renderer.invalidateAll();
    this.emit();
    this.scheduleAutosave();
    this.showToast(`图集已替换：${grid.cols}×${grid.rows} 格、单片 ${grid.tileSize}px；全部引用块已失效重建`, 'ok');
  }

  restoreDefaultAtlas(): void {
    const bundle = createDefaultAtlas();
    this.atlasBundle = bundle;
    this.model.replaceAtlas(bundle.info);
    this.atlas = { image: bundle.canvas, info: bundle.info };
    this.renderer.invalidateAll();
    this.emit();
    this.scheduleAutosave();
    this.showToast('已恢复内置虚构图集（16×4，4 地形完整映射）', 'ok');
  }

  resetTerrainMapping(terrainId: string): void {
    const defaultRow: Record<string, number> = { grass: 0, dirt: 1, stone: 2, water: 3 };
    const row = defaultRow[terrainId];
    const t = this.model.getTerrain(terrainId);
    if (!t) return;
    t.mapping = Array.from({ length: 16 }, (_, m) => (row !== undefined ? row * 16 + m : m));
    this.renderer.invalidateTerrainMapping(terrainId);
    this.emit();
    this.scheduleAutosave();
  }

  resetStats(): void {
    Object.assign(this.stats, createEmptyStats(this.renderMode));
    this.renderer.reset();
    this.emit();
  }

  // ---- 撤销 / 重做 ----

  undo(): void {
    const entry = this.history.popUndo();
    if (!entry) return;
    this.model.applyChanges(entry.changes, 'undo');
    this.restorePoolSnapshots(entry.poolSnapshots, 'undo');
    this.syncDecorationRegistry();
    this.invalidateChanges(entry.changes);
    this.emit();
    this.scheduleAutosave();
  }

  redo(): void {
    const entry = this.history.popRedo();
    if (!entry) return;
    this.model.applyChanges(entry.changes, 'redo');
    this.restorePoolSnapshots(entry.poolSnapshots, 'redo');
    this.syncDecorationRegistry();
    this.invalidateChanges(entry.changes);
    this.emit();
    this.scheduleAutosave();
  }

  /** 撤销/重做时连同装饰候选池一起回滚（保证“可撤销整次生成”）。 */
  private restorePoolSnapshots(
    snaps: PoolSnapshot[] | undefined,
    direction: 'undo' | 'redo',
  ): void {
    if (!snaps) return;
    for (const s of snaps) {
      this.model.applyDecorationPoolSnapshot(s.layerId, direction === 'undo' ? s.before : s.after);
    }
  }

  private invalidateChanges(changes: ReadonlyArray<{ layerId: string; x: number; y: number }>): void {
    const byLayer = new Map<string, GridPoint[]>();
    for (const c of changes) {
      const arr = byLayer.get(c.layerId) ?? [];
      arr.push({ x: c.x, y: c.y });
      byLayer.set(c.layerId, arr);
    }
    let total = 0;
    for (const [layerId, pts] of byLayer) {
      const keys = affectedChunkKeys(layerId, pts);
      this.renderer.markDirty(keys);
      total += keys.size;
    }
    this.lastDirtyMarked = total;
  }

  // ---- 指针交互（CanvasStage 把 DOM 事件换算成 CSS 像素坐标后调用） ----

  private cellAt(sx: number, sy: number): GridPoint {
    return screenToCell(sx, sy, this.view);
  }

  pointerDown(e: PointerEvent, rect: DOMRect): void {
    if (!this.ready || !this.model || !this.atlas) return;
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const cell = this.cellAt(sx, sy);
    this.hover = cell;

    const wantPan = e.button === 1 || e.button === 2 || this.spacePan || this.tool === 'pan';
    if (wantPan) {
      this.gesture = {
        kind: 'pan',
        pointerId: e.pointerId,
        startX: sx,
        startY: sy,
        offX: this.view.offsetX,
        offY: this.view.offsetY,
      };
      e.preventDefault();
      return;
    }
    if (e.button !== 0) return;

    if (this.tool === 'inspect') {
      this.selectCell(this.resolveInspectCell(cell));
      return;
    }
    if (this.tool === 'pick') {
      this.pickAt(cell);
      return;
    }

    if (this.tool === 'brush' || this.tool === 'erase') {
      const layerId = this.activeLayerId;
      if (!this.model.getLayer(layerId)) {
        this.showToast('请先选择一个存在的图层', 'error');
        return;
      }
      if (this.layerKindOf(layerId) === 'decoration') {
        // 普通地形笔绝不写入装饰层：装饰层格是“候选 id”，必须经边色约束生成器一次落定。
        this.showToast('固定贴片装饰层不接受地形笔/擦除；请用「装饰花墙」生成器，或切到地形层', 'error');
        return;
      }
      const tx = new StrokeTransaction(this.tool === 'erase' ? '擦除笔划' : '地形笔笔划');
      const g: StrokeGesture = { kind: 'stroke', pointerId: e.pointerId, layerId, tool: this.tool, tx, lastCell: cell };
      this.gesture = g;
      this.applyStrokeSegment(g, null, cell);
      return;
    }

    if (this.tool === 'rect') {
      this.gesture = { kind: 'rect', pointerId: e.pointerId, start: cell, current: cell };
      this.rectDraft = { x0: cell.x, y0: cell.y, x1: cell.x, y1: cell.y };
      this.emit();
    }
  }

  pointerMove(e: PointerEvent, rect: DOMRect): void {
    if (!this.model) return;
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const cell = this.cellAt(sx, sy);
    this.hover = cell;
    const g = this.gesture;

    if (!g) {
      // 仅悬停：坐标读数由 React 订阅刷新。
      this.emit();
      return;
    }
    if (g.pointerId !== e.pointerId) return;

    if (g.kind === 'pan') {
      this.view.offsetX = g.offX + (sx - g.startX);
      this.view.offsetY = g.offY + (sy - g.startY);
      this.emit();
      return;
    }
    if (g.kind === 'stroke') {
      if (cell.x === g.lastCell.x && cell.y === g.lastCell.y) return;
      this.applyStrokeSegment(g, g.lastCell, cell);
      g.lastCell = cell;
      return;
    }
    if (g.kind === 'rect') {
      g.current = cell;
      this.rectDraft = { x0: g.start.x, y0: g.start.y, x1: cell.x, y1: cell.y };
      this.emit();
    }
  }

  pointerUp(e: PointerEvent): void {
    const g = this.gesture;
    if (!g || g.pointerId !== e.pointerId) return;
    this.gesture = null;

    if (g.kind === 'pan') return;

    if (g.kind === 'stroke') {
      if (!g.tx.isEmpty()) {
        this.history.push({ label: g.tx.label, changes: g.tx.changes, layerIds: Array.from(g.tx.layerIds) });
        this.showToast(`${g.tx.label}：${g.tx.size} 格（可 Ctrl+Z 一次撤销整条）`, 'ok');
      }
      this.emit();
      this.scheduleAutosave();
      return;
    }

    if (g.kind === 'rect') {
      this.rectDraft = null;
      if (this.layerKindOf(this.activeLayerId) === 'decoration') {
        this.showToast('固定贴片装饰层不接受矩形填充/擦除；请用「装饰花墙」生成器', 'error');
        this.emit();
        return;
      }
      const target = this.tool === 'erase' ? null : this.activeTerrainId;
      const targets = planRect(g.start, g.current, target);
      const changes = this.model.commitBatch(this.activeLayerId, targets);
      if (changes.length > 0) {
        this.invalidateChanges(changes);
        this.history.push({
          label: this.tool === 'erase' ? '矩形擦除' : '矩形填充',
          changes,
          layerIds: [this.activeLayerId],
        });
        this.showToast(`矩形${this.tool === 'erase' ? '擦除' : '填充'}：${changes.length} 格`, 'ok');
      }
      this.emit();
      this.scheduleAutosave();
    }
  }

  /** 指针取消：笔划按已落内容入栈（保证模型与历史一致），矩形草稿丢弃。 */
  pointerCancel(e: PointerEvent): void {
    const g = this.gesture;
    if (!g || g.pointerId !== e.pointerId) return;
    this.gesture = null;
    if (g.kind === 'stroke' && !g.tx.isEmpty()) {
      this.history.push({ label: g.tx.label, changes: g.tx.changes, layerIds: Array.from(g.tx.layerIds) });
    }
    this.rectDraft = null;
    this.emit();
    this.scheduleAutosave();
  }

  private applyStrokeSegment(g: StrokeGesture, prev: GridPoint | null, cur: GridPoint): void {
    const target = g.tool === 'erase' ? null : this.activeTerrainId;
    const targets = planStrokeSegment(prev, cur, this.brushRadius, target);
    const changes = this.model.commitBatch(g.layerId, targets);
    if (changes.length === 0) return;
    g.tx.addChanges(changes);
    this.invalidateChanges(changes);
    this.emit();
  }

  /** 检查工具：优先活动层该格；否则取最顶层可见层中有内容的格；再否则活动层空格。 */
  private resolveInspectCell(cell: GridPoint): CellRef {
    const active = this.activeLayerId;
    if (this.model.getCell(active, cell.x, cell.y) !== null) {
      return { layerId: active, x: cell.x, y: cell.y };
    }
    const topDown = [...this.model.data.layers].reverse();
    for (const l of topDown) {
      if (l.visible && l.cells[`${cell.x},${cell.y}`] !== undefined) {
        this.activeLayerId = l.id;
        return { layerId: l.id, x: cell.x, y: cell.y };
      }
    }
    return { layerId: active, x: cell.x, y: cell.y };
  }

  private pickAt(cell: GridPoint): void {
    for (const l of [...this.model.data.layers].reverse()) {
      const tid = l.cells[`${cell.x},${cell.y}`];
      if (!tid) continue;
      if (layerKind(l) === 'decoration') {
        // 装饰层拾取：把候选设为生成器锁定候选，并打开装饰工作区（不当作地形笔）。
        const cand = (l.decorations ?? []).find((d) => d.id === tid);
        this.activeLayerId = l.id;
        this.decoration.layerId = l.id;
        this.decoration.candidates = (l.decorations ?? []).map((d) => ({ ...d, edges: { ...d.edges } }));
        this.decoration.locks[`${cell.x},${cell.y}`] = tid;
        this.tool = 'inspect';
        this.setModal('decoration');
        this.showToast(`拾取装饰候选：${cand?.name ?? tid}，已锁到 (${cell.x}, ${cell.y})`, 'ok');
        return;
      }
      this.activeLayerId = l.id;
      this.activeTerrainId = tid;
      this.tool = 'brush';
      const t = this.model.getTerrain(tid);
      this.showToast(`拾取地形：${t?.name ?? tid}（图层 ${l.name}），已切回地形笔`, 'ok');
      this.emit();
      return;
    }
    this.showToast('该格没有地形，无法拾取', 'error');
  }

  // ---- 装饰花墙工作区（固定贴片装饰层 + 边色约束） ----

  /** 取当前装饰工作区输入的签名（改候选/边界/锁定后旧预览立即失效的判定依据）。 */
  private decorationCurrentSignature(): string {
    return decorationSignature({
      region: this.decoration.region,
      boundary: this.decoration.boundary,
      locks: this.decoration.locks,
      candidates: this.decoration.candidates,
    });
  }

  /** 任一输入变化后调用：把已有草稿标记为 stale（失效），但不丢弃其统计，便于对照。 */
  private invalidateDecorationPreview(): void {
    const sig = this.decorationCurrentSignature();
    this.decoration.signature = sig;
    const d = this.decoration.draft;
    if (d && d.signature !== sig) {
      this.decoration.draft = {
        ...d,
        state: 'stale',
        applicable: false,
        message: `输入已变化，旧预览失效（签名不一致）。请重新求解。${d.solve.status === 'solved' ? '' : ''}`,
      };
    }
  }

  /** 打开装饰工作区：仅在尚未绑定装饰层时，用工程里的装饰层候选初始化（不覆盖进行中的编辑）。 */
  openDecorationWorkspace(): void {
    if (!this.model) return;
    const deco = this.model.findDecorationLayer();
    if (deco && !this.decoration.layerId) {
      this.decoration.layerId = deco.id;
      this.decoration.candidates = (deco.decorations ?? []).map((d) => ({ ...d, edges: { ...d.edges } }));
    } else if (deco && this.decoration.layerId && !this.model.getLayer(this.decoration.layerId)) {
      // 工作区记录的层已不存在（被删除）：重新绑定到现有装饰层。
      this.decoration.layerId = deco.id;
      this.decoration.candidates = (deco.decorations ?? []).map((d) => ({ ...d, edges: { ...d.edges } }));
    }
    this.invalidateDecorationPreview();
    this.emit();
  }

  setDecorationRegion(region: { x: number; y: number; w: number; h: number }): void {
    this.decoration.region = { ...region };
    this.invalidateDecorationPreview();
    this.emit();
  }

  setDecorationBoundary(boundary: DecorationBoundary): void {
    this.decoration.boundary = { ...boundary };
    this.invalidateDecorationPreview();
    this.emit();
  }

  setDecorationBudget(budget: number): void {
    this.decoration.budget = Math.max(1, Math.floor(budget));
    // 预算不改变约束本身，但会让结果不同；为稳妥起见旧预览也视为失效。
    this.invalidateDecorationPreview();
    this.emit();
  }

  /** 锁定/解锁某格（candidateId=null 表示解锁）。 */
  setDecorationLock(cell: string, candidateId: string | null): void {
    if (candidateId === null) delete this.decoration.locks[cell];
    else this.decoration.locks[cell] = candidateId;
    this.invalidateDecorationPreview();
    this.emit();
  }

  clearDecorationLocks(): void {
    this.decoration.locks = {};
    this.invalidateDecorationPreview();
    this.emit();
  }

  /** 候选编辑（新增/更新/删除），每次改动都会让旧预览失效。 */
  addDecorationCandidate(def: { name: string; atlasIndex: number; edges: DecorationTileDef['edges'] }): DecorationTileDef {
    const existing = new Set(this.decoration.candidates.map((d) => d.id));
    let id = uid('deco');
    while (existing.has(id)) id = uid('deco');
    const cand: DecorationTileDef = { id, name: def.name, atlasIndex: def.atlasIndex, edges: { ...def.edges } };
    this.decoration.candidates.push(cand);
    this.invalidateDecorationPreview();
    this.emit();
    return cand;
  }

  updateDecorationCandidate(id: string, patch: Partial<Omit<DecorationTileDef, 'id'>>): void {
    const c = this.decoration.candidates.find((d) => d.id === id);
    if (!c) return;
    if (patch.name !== undefined) c.name = patch.name;
    if (patch.atlasIndex !== undefined) c.atlasIndex = patch.atlasIndex;
    if (patch.edges !== undefined) c.edges = { ...patch.edges };
    this.invalidateDecorationPreview();
    this.emit();
  }

  removeDecorationCandidate(id: string): void {
    const i = this.decoration.candidates.findIndex((d) => d.id === id);
    if (i < 0) return;
    this.decoration.candidates.splice(i, 1);
    // 删除候选后，指向它的锁定自动失效。
    for (const key of Object.keys(this.decoration.locks)) {
      if (this.decoration.locks[key] === id) delete this.decoration.locks[key];
    }
    this.invalidateDecorationPreview();
    this.emit();
  }

  /** 载入演示候选：两张外观 × 四姿态。 */
  loadDemoDecorationCandidates(): void {
    this.decoration.candidates = defaultDecorationCandidates();
    this.decoration.locks = {};
    this.invalidateDecorationPreview();
    this.emit();
  }

  /** 载入题面 2×2 验收候选（A/B），并把区域设为 2×2。 */
  loadTwoByTwoPreset(): void {
    this.decoration.candidates = buildTwoByTwoCandidates();
    this.decoration.region = { x: 0, y: 0, w: 2, h: 2 };
    this.decoration.locks = {};
    this.invalidateDecorationPreview();
    this.emit();
    this.showToast('已载入 2×2 验收候选 A/B；可锁定左上为 A 再求解', 'ok');
  }

  /** 载入长条 + 末端锁定演示（1×6）：上边界锁 B、末格 (0,5) 锁 endcapA（上=A）—— 必然不相容。 */
  loadStripPreset(): void {
    this.decoration.candidates = buildStripCandidates();
    this.decoration.region = buildStripRegion();
    this.decoration.boundary = { top: 'B', right: null, bottom: null, left: null };
    this.decoration.locks = { '0,5': 'endcapA' };
    this.invalidateDecorationPreview();
    this.emit();
    this.showToast('已载入长条演示：1×6，上边界锁 B、末格 (0,5) 锁 endcapA（上=A）；求解可见末端约束的传播与失败', 'ok');
  }

  /** 求解当前工作区（不写入正式层），结果写入草稿。 */
  runDecorationSolve(): DecorationDraft {
    const ws = this.decoration;
    const sig = this.decorationCurrentSignature();
    ws.signature = sig;
    const input: DecorationConstraintInput = {
      region: ws.region,
      boundary: ws.boundary,
      locks: ws.locks,
      candidates: ws.candidates,
    };
    const solve = solveDecoration(input, { budget: ws.budget });
    let verify: DecorationVerifyResult | null = null;
    let applicable = false;
    let message = solve.message;
    if (solve.status === 'solved' && solve.assignment) {
      verify = verifyDecorationAssignment(input, solve.assignment);
      applicable = verify.ok;
      message = verify.ok
        ? `已解出 ${solve.stats.cells} 格，独立逐边检查 ${verify.pairs.length} 对 + ${verify.boundaryChecks.length} 条边界全部通过，可一次应用`
        : `求解器给出了铺排，但独立检查未通过：${verify.conflicts[0] ?? '未知原因'}`;
    }
    const draft: DecorationDraft = {
      signature: sig,
      solve,
      verify,
      applicable,
      state: 'known',
      message,
    };
    ws.draft = draft;
    this.emit();
    return draft;
  }

  /** 清空当前草稿（不影响正式层）。 */
  discardDecorationDraft(): void {
    this.decoration.draft = null;
    this.emit();
  }

  /** 当前草稿是否可一键应用（必须是未失效、已解出且独立检查通过）。 */
  canApplyDecoration(): boolean {
    const d = this.decoration.draft;
    return !!(d && d.state === 'known' && d.applicable && d.signature === this.decorationCurrentSignature());
  }

  /**
   * 一次应用：把草稿整段写入固定贴片装饰层，作为单条可撤销历史。
   * 只有 solved + 独立检查通过才允许；若目标装饰层不存在则新建（候选池随之一并建立）。
   * 预算不足/无解/失效时拒绝写入，保留草案，绝不把半面墙涂进正式层。
   */
  applyDecorationGeneration(): boolean {
    if (!this.model) return false;
    const ws = this.decoration;
    const draft = ws.draft;
    if (!draft || draft.state !== 'known' || !draft.applicable || !draft.solve.assignment || !draft.verify?.ok) {
      this.showToast('当前没有可应用的完整铺排（未解出/未通过独立检查/预览已失效）', 'error');
      return false;
    }
    const sig = this.decorationCurrentSignature();
    if (sig !== draft.signature) {
      this.showToast('输入自上次求解后已变化，旧预览已失效，请重新求解', 'error');
      return false;
    }

    // 目标层：已有装饰层则复用其 id；否则新建（候选池随后整体写入）。
    let targetLayerId: string = ws.layerId ?? '';
    let layer = targetLayerId ? this.model.getLayer(targetLayerId) : undefined;
    if (!layer || layerKind(layer) !== 'decoration') {
      const created = this.model.addDecorationLayer('装饰花墙', ws.candidates);
      targetLayerId = created.id;
      ws.layerId = created.id;
    }

    // 只写入区域内的格；每格恰好一个候选 id。
    const targets = new Map<string, string | null>();
    for (const [key, cid] of Object.entries(draft.solve.assignment)) {
      targets.set(key, cid);
    }
    const { changes, poolBefore, poolAfter } = this.model.applyDecorationGeneration(targetLayerId, targets, ws.candidates);
    const poolSnapshots: PoolSnapshot[] =
      poolBefore && poolAfter ? [{ layerId: targetLayerId, before: poolBefore, after: poolAfter }] : [];
    if (changes.length > 0) {
      this.invalidateChanges(changes);
      this.history.push({
        label: '装饰花墙生成',
        changes,
        layerIds: [targetLayerId],
        poolSnapshots,
      });
    }
    this.syncDecorationRegistry();
    // 应用后把工作区候选同步为“已落库的池”，避免下次打开时出现未落库的差异。
    ws.candidates = (this.model.getLayer(targetLayerId)?.decorations ?? []).map((d) => ({ ...d, edges: { ...d.edges } }));
    ws.draft = null;
    this.activeLayerId = targetLayerId;
    this.modal = null;
    this.emit();
    this.scheduleAutosave();
    this.showToast(`已一次应用 ${changes.length} 格到固定贴片装饰层（单条历史，可整次撤销）`, 'ok');
    return true;
  }

  /** 只读地取当前工程里的装饰层（工作区展示用）。 */
  currentDecorationLayer() {
    return this.decoration.layerId ? this.model?.getLayer(this.decoration.layerId) ?? null : null;
  }

  // ---- 帧渲染 ----

  renderFrame(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    if (!this.model || !this.atlas) return;
    this.renderer.renderFrame(ctx, w, h, this.model.data, this.atlas, this.view, this.renderMode);
  }

  /** 统计面板用：当前选中格的派生信息。 */
  inspectSelected(): {
    ref: CellRef;
    kind: 'terrain' | 'decoration';
    terrainId: string | null;
    terrainName: string | null;
    mask: number | null;
    atlasIndex: number | null;
    col: number | null;
    row: number | null;
    /** 装饰层专用：候选边色与图集贴片是否存在。 */
    decorationEdges?: { top: string; right: string; bottom: string; left: string } | null;
  } | null {
    const ref = this.selected;
    if (!ref || !this.model) return null;
    const layer = this.model.getLayer(ref.layerId);
    if (!layer) return null;
    const kind = layerKind(layer);
    const cid = layer.cells[`${ref.x},${ref.y}`] ?? null;
    if (!cid) {
      return { ref, kind, terrainId: null, terrainName: null, mask: null, atlasIndex: null, col: null, row: null };
    }
    if (kind === 'decoration') {
      const cand = (layer.decorations ?? []).find((d) => d.id === cid);
      if (!cand || !this.atlas) {
        return {
          ref,
          kind,
          terrainId: cid,
          terrainName: cand?.name ?? null,
          mask: null,
          atlasIndex: cand?.atlasIndex ?? null,
          col: null,
          row: null,
          decorationEdges: cand?.edges ?? null,
        };
      }
      return {
        ref,
        kind,
        terrainId: cid,
        terrainName: cand.name,
        mask: null,
        atlasIndex: cand.atlasIndex,
        col: cand.atlasIndex % this.atlas.info.cols,
        row: Math.floor(cand.atlasIndex / this.atlas.info.cols),
        decorationEdges: { ...cand.edges },
      };
    }
    const terrain = this.model.getTerrain(cid);
    if (!terrain || !this.atlas) {
      return { ref, kind, terrainId: cid, terrainName: null, mask: null, atlasIndex: null, col: null, row: null };
    }
    const mask = computeMask(layer, ref.x, ref.y, cid);
    const index = atlasIndexFor(terrain, mask);
    return {
      ref,
      kind,
      terrainId: cid,
      terrainName: terrain.name,
      mask,
      atlasIndex: index,
      col: index % this.atlas.info.cols,
      row: Math.floor(index / this.atlas.info.cols),
    };
  }
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}

function demoViewFallback(): { minX: number; minY: number; maxX: number; maxY: number } {
  return { minX: -48, minY: -36, maxX: 47, maxY: 35 };
}

/** 应用级单例。 */
export const editorStore = new EditorStore();

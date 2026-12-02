// 场景模型：持有 ProjectData，所有格写入都经过批量提交。
// 模型只保存地形身份；接头掩码在渲染/检查时由 masks.computeMask 现算。

import type {
  CellChange,
  DecorationTileDef,
  LayerData,
  LayerKind,
  ProjectData,
  RegionRect,
  TerrainDef,
} from './types';
import { cellKey, parseCellKey } from './coords';

let uidCounter = 0;
/** 生成工程/图层 id；优先用平台 crypto，测试环境回退计数器。 */
export function uid(prefix = 'id'): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') {
    return `${prefix}_${c.randomUUID()}`;
  }
  uidCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${uidCounter}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** 图层种类（旧工程缺省按地形层处理）。 */
export function layerKind(layer: Pick<LayerData, 'kind'>): LayerKind {
  return layer.kind === 'decoration' ? 'decoration' : 'terrain';
}

export function createLayer(name: string, cells: Record<string, string> = {}): LayerData {
  return { id: uid('layer'), name, visible: true, opacity: 1, cells };
}

/** 新建一张固定贴片装饰层（携带自己的候选池，不与地形映射共用）。 */
export function createDecorationLayer(
  name: string,
  decorations: DecorationTileDef[],
  cells: Record<string, string> = {},
): LayerData {
  return {
    id: uid('layer'),
    name,
    visible: true,
    opacity: 1,
    cells,
    kind: 'decoration',
    decorations: decorations.map((d) => ({ ...d, edges: { ...d.edges } })),
  };
}

export class SceneModel {
  data: ProjectData;

  constructor(data: ProjectData) {
    this.data = data;
  }

  get id(): string {
    return this.data.id;
  }

  getLayer(layerId: string): LayerData | undefined {
    return this.data.layers.find((l) => l.id === layerId);
  }

  requireLayer(layerId: string): LayerData {
    const layer = this.getLayer(layerId);
    if (!layer) throw new Error(`图层不存在: ${layerId}`);
    return layer;
  }

  getTerrain(terrainId: string): TerrainDef | undefined {
    return this.data.terrains.find((t) => t.id === terrainId);
  }

  /** 读取某层某格的地形身份（不存在返回 null）。 */
  getCell(layerId: string, x: number, y: number): string | null {
    return this.requireLayer(layerId).cells[cellKey(x, y)] ?? null;
  }

  /**
   * 批量提交最终格集合。
   * @param targets key -> 地形身份或 null（擦除）
   * @returns 实际发生变化的 CellChange 列表（用于撤销栈与脏块规划）
   *
   * 先对整个集合做 diff（形成最终结果），再统一写入；
   * 调用方随后应使用 affectedChunkKeys(layerId, changes 坐标) 刷新块。
   */
  commitBatch(
    layerId: string,
    targets: Map<string, string | null>,
  ): CellChange[] {
    const layer = this.requireLayer(layerId);
    const changes: CellChange[] = [];
    for (const [key, after] of targets) {
      const { x, y } = parseCellKey(key);
      const before = layer.cells[key] ?? null;
      if (before === after) continue;
      if (after === null) {
        delete layer.cells[key];
      } else {
        layer.cells[key] = after;
      }
      changes.push({ layerId, x, y, before, after });
    }
    if (changes.length > 0) {
      this.data.updatedAt = nowIso();
    }
    return changes;
  }

  /** 按变更记录反向应用（撤销）或正向重放（重做）。 */
  applyChanges(changes: ReadonlyArray<CellChange>, direction: 'undo' | 'redo'): void {
    for (const ch of changes) {
      const layer = this.requireLayer(ch.layerId);
      const value = direction === 'undo' ? ch.before : ch.after;
      const key = cellKey(ch.x, ch.y);
      if (value === null) delete layer.cells[key];
      else layer.cells[key] = value;
    }
    if (changes.length > 0) this.data.updatedAt = nowIso();
  }

  // ---- 图层结构操作 ----

  addLayer(name: string): LayerData {
    const layer = createLayer(name);
    this.data.layers.push(layer);
    this.data.updatedAt = nowIso();
    return layer;
  }

  /** 新增固定贴片装饰层（独立候选池，不参与地形掩码）。 */
  addDecorationLayer(name: string, decorations: DecorationTileDef[]): LayerData {
    const layer = createDecorationLayer(name, decorations);
    this.data.layers.push(layer);
    this.data.updatedAt = nowIso();
    return layer;
  }

  /** 找一张已有的固定贴片装饰层（用于“整套生成写入新增层”时复用）。 */
  findDecorationLayer(): LayerData | null {
    return this.data.layers.find((l) => layerKind(l) === 'decoration') ?? null;
  }

  // ---- 装饰候选池 ----

  /** 取得装饰层候选池（不存在则按空数组处理，便于安全读取）。 */
  getDecorationPool(layerId: string): DecorationTileDef[] {
    const layer = this.requireLayer(layerId);
    return layer.decorations ?? [];
  }

  getDecorationCandidate(layerId: string, candidateId: string): DecorationTileDef | undefined {
    return (this.requireLayer(layerId).decorations ?? []).find((d) => d.id === candidateId);
  }

  /** 覆盖装饰层候选池；若传空数组则视为清空（不允许仍有格引用被删候选由调用方保证）。 */
  setDecorationPool(layerId: string, decorations: DecorationTileDef[]): void {
    const layer = this.requireLayer(layerId);
    layer.decorations = decorations.map((d) => ({ ...d, edges: { ...d.edges } }));
    this.data.updatedAt = nowIso();
  }

  addDecorationCandidate(layerId: string, def: Omit<DecorationTileDef, 'id'> & { id?: string }): DecorationTileDef {
    const layer = this.requireLayer(layerId);
    const pool = layer.decorations ?? (layer.decorations = []);
    const existing = new Set(pool.map((d) => d.id));
    let id = def.id ?? uid('deco');
    while (existing.has(id)) id = uid('deco');
    const candidate: DecorationTileDef = {
      id,
      name: def.name,
      atlasIndex: def.atlasIndex,
      edges: { ...def.edges },
    };
    pool.push(candidate);
    this.data.updatedAt = nowIso();
    return candidate;
  }

  /** 更新候选（换图集贴片或改边色）；id 不可变。返回是否命中。 */
  updateDecorationCandidate(
    layerId: string,
    candidateId: string,
    patch: Partial<Omit<DecorationTileDef, 'id'>>,
  ): boolean {
    const c = this.getDecorationCandidate(layerId, candidateId);
    if (!c) return false;
    if (patch.name !== undefined) c.name = patch.name;
    if (patch.atlasIndex !== undefined) c.atlasIndex = patch.atlasIndex;
    if (patch.edges !== undefined) c.edges = { ...patch.edges };
    this.data.updatedAt = nowIso();
    return true;
  }

  /** 删除候选；若仍有格引用，则先一并清空这些格（避免出现悬空引用）。 */
  removeDecorationCandidate(layerId: string, candidateId: string): { removedCells: number } {
    const layer = this.requireLayer(layerId);
    const pool = layer.decorations ?? [];
    const idx = pool.findIndex((d) => d.id === candidateId);
    if (idx < 0) return { removedCells: 0 };
    pool.splice(idx, 1);
    let removedCells = 0;
    for (const key of Object.keys(layer.cells)) {
      if (layer.cells[key] === candidateId) {
        delete layer.cells[key];
        removedCells += 1;
      }
    }
    this.data.updatedAt = nowIso();
    return { removedCells };
  }

  /**
   * 一次性应用一次“整套生成”：写入区域每格候选，同时可能替换/新增候选池（去重后的完整池）。
   *
   * 关键约束（对应“可撤销整次生成 / 重开恢复装饰贴片身份与边色来源”）：
   *  - 以一条历史记录覆盖本次生成的全部格变化；
   *  - 若本次生成必须把新候选写进池，则把「生成前候选池」与「生成后候选池」一并快照进历史，
   *    撤销时连候选池一起回滚；
   *  - 只写固定贴片候选 id 进格数据，绝不写合成图片，重开工程可直接恢复每个候选的身份/边色/图集贴片。
   */
  applyDecorationGeneration(
    layerId: string,
    targets: Map<string, string | null>,
    afterPool: DecorationTileDef[],
  ): { changes: CellChange[]; poolBefore: DecorationTileDef[] | null; poolAfter: DecorationTileDef[] | null } {
    const layer = this.requireLayer(layerId);
    const poolBefore = layer.decorations ? layer.decorations.map((d) => ({ ...d, edges: { ...d.edges } })) : null;
    // 仅当池内容确实发生变化时才把池快照塞进历史，避免无谓回滚。
    const poolChanged =
      !poolBefore ||
      poolBefore.length !== afterPool.length ||
      poolBefore.some((d, i) => {
        const n = afterPool[i];
        return (
          !n ||
          d.id !== n.id ||
          d.name !== n.name ||
          d.atlasIndex !== n.atlasIndex ||
          d.edges.top !== n.edges.top ||
          d.edges.right !== n.edges.right ||
          d.edges.bottom !== n.edges.bottom ||
          d.edges.left !== n.edges.left
        );
      });
    if (poolChanged) {
      layer.decorations = afterPool.map((d) => ({ ...d, edges: { ...d.edges } }));
    }
    const changes = this.commitBatch(layerId, targets);
    return {
      changes,
      poolBefore: poolChanged ? poolBefore : null,
      poolAfter: poolChanged ? afterPool.map((d) => ({ ...d, edges: { ...d.edges } })) : null,
    };
  }

  /** 应用 history 中记录的候选池快照（undo 用 poolBefore，redo 用 poolAfter）。 */
  applyDecorationPoolSnapshot(layerId: string, pool: DecorationTileDef[] | null): void {
    if (pool === null) return;
    const layer = this.requireLayer(layerId);
    layer.decorations = pool.map((d) => ({ ...d, edges: { ...d.edges } }));
    this.data.updatedAt = nowIso();
  }

  removeLayer(layerId: string): void {
    const i = this.data.layers.findIndex((l) => l.id === layerId);
    if (i < 0) return;
    this.data.layers.splice(i, 1);
    this.data.updatedAt = nowIso();
  }

  /** 移动图层顺序；delta=-1 向底层（数组前移），+1 向顶层。 */
  moveLayer(layerId: string, delta: -1 | 1): boolean {
    const i = this.data.layers.findIndex((l) => l.id === layerId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= this.data.layers.length) return false;
    const [l] = this.data.layers.splice(i, 1);
    this.data.layers.splice(j, 0, l);
    this.data.updatedAt = nowIso();
    return true;
  }

  duplicateLayer(layerId: string): LayerData | null {
    const src = this.getLayer(layerId);
    if (!src) return null;
    const copy: LayerData = {
      ...src,
      id: uid('layer'),
      name: `${src.name} 副本`,
      cells: { ...src.cells },
    };
    // 装饰层复制候选池时必须深拷贝，避免两份图层共享同一批候选对象。
    if (src.decorations) {
      copy.decorations = src.decorations.map((d) => ({ ...d, edges: { ...d.edges } }));
    }
    const i = this.data.layers.indexOf(src);
    this.data.layers.splice(i + 1, 0, copy);
    this.data.updatedAt = nowIso();
    return copy;
  }

  // ---- 地形 / 映射 ----

  addTerrain(def: TerrainDef): void {
    this.data.terrains.push(def);
    this.data.updatedAt = nowIso();
  }

  /** 修改某个掩码位对应的图集索引；返回是否命中。 */
  setMappingEntry(terrainId: string, mask: number, atlasIndex: number): boolean {
    const t = this.getTerrain(terrainId);
    if (!t || mask < 0 || mask > 15) return false;
    t.mapping[mask] = atlasIndex;
    this.data.updatedAt = nowIso();
    return true;
  }

  /** 替换整个图集（元信息 + dataURL）。 */
  replaceAtlas(atlas: ProjectData['atlas']): void {
    this.data.atlas = atlas;
    this.data.updatedAt = nowIso();
  }

  // ---- 范围与统计 ----

  /** 所有图层全部格的整数包围盒（不存在时返回 null）。 */
  contentBounds(): { minX: number; minY: number; maxX: number; maxY: number } | null {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const layer of this.data.layers) {
      for (const key of Object.keys(layer.cells)) {
        const { x, y } = parseCellKey(key);
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    if (!Number.isFinite(minX)) return null;
    return { minX, minY, maxX, maxY };
  }

  /** 把用户给的矩形归一化为 w/h 正整数形式。 */
  static normalizeRect(r: { x: number; y: number; w: number; h: number }): RegionRect | null {
    const w = Math.floor(r.w);
    const h = Math.floor(r.h);
    if (!Number.isInteger(r.x) || !Number.isInteger(r.y) || w <= 0 || h <= 0) return null;
    return { x: r.x, y: r.y, w, h };
  }

  cellCount(): number {
    return this.data.layers.reduce((n, l) => n + Object.keys(l.cells).length, 0);
  }
}

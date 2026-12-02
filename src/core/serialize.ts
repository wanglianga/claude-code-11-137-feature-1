// 工程 JSON 序列化 / 反序列化与校验。
// 编辑来源只有：图层格 -> 地形身份、地形的 16 项映射表、图集资源。
// 绝不在格数据里保存“当前接头索引/掩码”——那些是渲染期派生值。

import type {
  AtlasInfo,
  DecorationTileDef,
  LayerData,
  LayerKind,
  ProjectData,
  TerrainDef,
} from './types';
import { validateMapping } from './masks';
import { uid } from './model';

export const PROJECT_FORMAT = 'ortho-tile-scene';
export const PROJECT_FORMAT_VERSION = 1;

/** 序列化为可下载 / 可导入的 .tileproj.json 文本。 */
export function serializeProject(data: ProjectData): string {
  // 深拷贝并剔除任何可能误入的派生字段（本模型类型上也不存在，这里做运行时防护）。
  const plain = {
    format: PROJECT_FORMAT,
    formatVersion: PROJECT_FORMAT_VERSION,
    id: data.id,
    name: data.name,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    atlas: { ...data.atlas },
    terrains: data.terrains.map((t) => ({
      id: t.id,
      name: t.name,
      color: t.color,
      mapping: [...t.mapping],
    })),
    layers: data.layers.map((l) => {
      const kind: LayerKind = l.kind === 'decoration' ? 'decoration' : 'terrain';
      const out: Record<string, unknown> = {
        id: l.id,
        name: l.name,
        visible: l.visible,
        opacity: l.opacity,
        kind,
        cells: { ...l.cells },
      };
      // 装饰层必须把候选池（含边色与图集贴片索引）随工程保存，
      // 这样重开时恢复的是“可再编辑的候选身份”，而不是一张失去含义的合成图。
      if (kind === 'decoration') {
        out.decorations = (l.decorations ?? []).map((d) => ({
          id: d.id,
          name: d.name,
          atlasIndex: d.atlasIndex,
          edges: { ...d.edges },
        }));
      }
      return out;
    }),
  };
  return JSON.stringify(plain, null, 2);
}

/** 汇聚各装饰层候选，得到工程级“装饰候选库”（同 id 去重，保留首次定义）。 */
export function collectDecorationRegistry(layers: LayerData[]): DecorationTileDef[] {
  const map = new Map<string, DecorationTileDef>();
  for (const l of layers) {
    if (l.kind !== 'decoration') continue;
    for (const d of l.decorations ?? []) {
      if (!map.has(d.id)) map.set(d.id, { ...d, edges: { ...d.edges } });
    }
  }
  return Array.from(map.values());
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function expectFiniteInt(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v)) {
    throw new Error(`字段 ${name} 必须是整数，实际: ${String(v)}`);
  }
  return v;
}

/** 边色标签：非空字符串（惯例为单字符）；缺失或非法直接拒绝，避免“无标签”的墙上出现不明接缝。 */
function readColorLabel(v: unknown, name: string): string {
  if (typeof v !== 'string' || v.trim() === '') {
    throw new Error(`字段 ${name} 必须是非空字符串（边色标签）`);
  }
  const t = v.trim();
  if (t.length > 8) throw new Error(`字段 ${name} 的边色标签过长: ${t}`);
  return t;
}

/** 严格解析并校验工程文件；失败时抛出带中文说明的 Error。 */
export function parseProjectFile(text: string): ProjectData {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new Error(`JSON 解析失败: ${(e as Error).message}`);
  }
  if (!isPlainObject(raw)) throw new Error('工程文件根节点必须是对象');
  if (raw.format !== PROJECT_FORMAT) {
    throw new Error(`不是本编辑器的工程文件（format=${String(raw.format)}）`);
  }
  if (raw.formatVersion !== PROJECT_FORMAT_VERSION) {
    throw new Error(`不支持的工程版本: ${String(raw.formatVersion)}`);
  }

  // ---- 图集 ----
  if (!isPlainObject(raw.atlas)) throw new Error('缺少 atlas 图集信息');
  const a = raw.atlas;
  const atlas: AtlasInfo = {
    name: typeof a.name === 'string' ? a.name : 'imported-atlas.png',
    cols: expectFiniteInt(a.cols, 'atlas.cols'),
    rows: expectFiniteInt(a.rows, 'atlas.rows'),
    tileSize: expectFiniteInt(a.tileSize, 'atlas.tileSize'),
    dataUrl: typeof a.dataUrl === 'string' && a.dataUrl.startsWith('data:image/')
      ? a.dataUrl
      : (typeof a.dataUrl === 'string' && a.dataUrl.length > 0 ? a.dataUrl : ''),
  };
  if (atlas.cols <= 0 || atlas.rows <= 0 || atlas.tileSize <= 0) {
    throw new Error('图集 cols/rows/tileSize 必须为正整数');
  }
  const atlasTileCount = atlas.cols * atlas.rows;
  if (!atlas.dataUrl) throw new Error('图集缺少 dataUrl 图像数据（原图集必须随工程保存）');

  // ---- 地形与 16 项映射 ----
  if (!Array.isArray(raw.terrains) || raw.terrains.length === 0) {
    throw new Error('terrains 必须是非空数组');
  }
  const terrains: TerrainDef[] = [];
  const terrainIds = new Set<string>();
  for (let i = 0; i < raw.terrains.length; i++) {
    const t = raw.terrains[i];
    if (!isPlainObject(t)) throw new Error(`terrains[${i}] 必须是对象`);
    const id = typeof t.id === 'string' && t.id ? t.id : uid('terrain');
    if (terrainIds.has(id)) throw new Error(`地形 id 重复: ${id}`);
    terrainIds.add(id);
    if (!validateMapping(t.mapping)) {
      throw new Error(`地形 ${id} 的 mapping 必须是长度 16 的非负整数数组`);
    }
    for (const idx of t.mapping) {
      if (idx >= atlasTileCount) {
        throw new Error(
          `地形 ${id} 的映射索引 ${idx} 超出图集范围（共 ${atlasTileCount} 格）；请修正映射或图集`,
        );
      }
    }
    terrains.push({
      id,
      name: typeof t.name === 'string' && t.name ? t.name : id,
      color: typeof t.color === 'string' ? t.color : '#888888',
      mapping: [...t.mapping],
    });
  }

  // ---- 图层与格 ----
  if (!Array.isArray(raw.layers) || raw.layers.length === 0) {
    throw new Error('layers 必须是非空数组');
  }
  const layers: LayerData[] = [];
  const layerIds = new Set<string>();
  for (let i = 0; i < raw.layers.length; i++) {
    const l = raw.layers[i];
    if (!isPlainObject(l)) throw new Error(`layers[${i}] 必须是对象`);
    const id = typeof l.id === 'string' && l.id ? l.id : uid('layer');
    if (layerIds.has(id)) throw new Error(`图层 id 重复: ${id}`);
    layerIds.add(id);
    if (!isPlainObject(l.cells)) throw new Error(`图层 ${id} 缺少 cells 对象`);
   // 缺省按地形层；显式写了非法 kind 时视为地形层（保持向后兼容）。
    const kind: LayerKind = l.kind === 'decoration' ? 'decoration' : 'terrain';

    // 装饰层候选池（仅装饰层解析；地形层即使带了也丢弃，防止污染掩码语义）。
    let decorations: DecorationTileDef[] | undefined;
    let candidateIds: Set<string> | null = null;

    if (kind === 'decoration') {
      if (l.decorations !== undefined && !Array.isArray(l.decorations)) {
        throw new Error(`装饰层 ${id} 的 decorations 必须是数组`);
      }
      const pool: DecorationTileDef[] = [];
      const candIds = new Set<string>();
      const rawPool = Array.isArray(l.decorations) ? l.decorations : [];
      for (let j = 0; j < rawPool.length; j++) {
        const d = rawPool[j];
        if (!isPlainObject(d)) throw new Error(`装饰层 ${id} 的候选 [${j}] 必须是对象`);
        const cid = typeof d.id === 'string' && d.id ? d.id : uid('deco');
        if (candIds.has(cid)) throw new Error(`装饰层 ${id} 候选 id 重复: ${cid}`);
        candIds.add(cid);
        const atlasIndex = expectFiniteInt(d.atlasIndex, `decorations[${j}].atlasIndex`);
        if (atlasIndex < 0 || atlasIndex >= atlasTileCount) {
          throw new Error(`装饰层 ${id} 候选 ${cid} 的图集索引 ${atlasIndex} 超出范围（共 ${atlasTileCount} 格）`);
        }
        if (!isPlainObject(d.edges)) throw new Error(`装饰层 ${id} 候选 ${cid} 缺少 edges`);
        const edges = {
          top: readColorLabel(d.edges.top, `decorations[${j}].edges.top`),
          right: readColorLabel(d.edges.right, `decorations[${j}].edges.right`),
          bottom: readColorLabel(d.edges.bottom, `decorations[${j}].edges.bottom`),
          left: readColorLabel(d.edges.left, `decorations[${j}].edges.left`),
        };
        pool.push({
          id: cid,
          name: typeof d.name === 'string' && d.name ? d.name : cid,
          atlasIndex,
          edges,
        });
      }
      decorations = pool;
      candidateIds = candIds;
    }

    const cells: Record<string, string> = {};
    for (const [key, tid] of Object.entries(l.cells)) {
      // 键必须是整数坐标 "x,y"（允许负号）。
      const m = /^(-?\d+),(-?\d+)$/.exec(key);
      if (!m) throw new Error(`图层 ${id} 存在非法格键: ${key}`);
      const x = Number(m[1]);
      const y = Number(m[2]);
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) {
        throw new Error(`图层 ${id} 格坐标超出安全整数范围: ${key}`);
      }
      if (typeof tid !== 'string' || !(candidateIds ? candidateIds.has(tid) : terrainIds.has(tid))) {
        const expected = candidateIds ? '装饰候选' : '地形';
        throw new Error(`图层 ${id} 的格 ${key} 引用了不存在的${expected}: ${String(tid)}`);
      }
      cells[`${x},${y}`] = tid; // 规范化键
    }
    const opacity = typeof l.opacity === 'number' && Number.isFinite(l.opacity)
      ? Math.min(1, Math.max(0, l.opacity))
      : 1;
    const layer: LayerData = {
      id,
      name: typeof l.name === 'string' && l.name ? l.name : `图层 ${i + 1}`,
      visible: typeof l.visible === 'boolean' ? l.visible : true,
      opacity,
      cells,
      kind,
    };
    if (kind === 'decoration') layer.decorations = decorations ?? [];
    layers.push(layer);
  }

  return {
    format: PROJECT_FORMAT,
    formatVersion: PROJECT_FORMAT_VERSION,
    id: typeof raw.id === 'string' && raw.id ? raw.id : uid('project'),
    name: typeof raw.name === 'string' && raw.name ? raw.name : '未命名场景',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date(0).toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
    atlas,
    terrains,
    layers,
    decorations: collectDecorationRegistry(layers),
  };
}

/** 触发浏览器下载文本文件。 */
export function downloadTextFile(filename: string, text: string, mime = 'application/json'): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

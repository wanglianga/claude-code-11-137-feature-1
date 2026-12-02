// 工程 JSON 序列化 / 反序列化与校验。
// 编辑来源只有：图层格 -> 地形身份、地形的 16 项映射表、图集资源。
// 绝不在格数据里保存“当前接头索引/掩码”——那些是渲染期派生值。

import type { AtlasInfo, LayerData, ProjectData, TerrainDef } from './types';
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
    layers: data.layers.map((l) => ({
      id: l.id,
      name: l.name,
      visible: l.visible,
      opacity: l.opacity,
      cells: { ...l.cells },
    })),
  };
  return JSON.stringify(plain, null, 2);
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
      if (typeof tid !== 'string' || !terrainIds.has(tid)) {
        throw new Error(`图层 ${id} 的格 ${key} 引用了不存在的地形: ${String(tid)}`);
      }
      cells[`${x},${y}`] = tid; // 规范化键
    }
    const opacity = typeof l.opacity === 'number' && Number.isFinite(l.opacity)
      ? Math.min(1, Math.max(0, l.opacity))
      : 1;
    layers.push({
      id,
      name: typeof l.name === 'string' && l.name ? l.name : `图层 ${i + 1}`,
      visible: typeof l.visible === 'boolean' ? l.visible : true,
      opacity,
      cells,
    });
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

// 正交瓦片编辑器的核心数据模型。
// 关键约定：
//  - 地图坐标为可负整数格坐标；cell (x,y) 占据世界矩形 [x,x+1) × [y,y+1)，y 向下为正。
//  - 图层数组顺序即渲染顺序：index 0 为最底层，数组靠后为上层。
//  - 单元只保存“地形身份”(terrainId)；当前接头掩码与图集索引永远是派生值，不入库。

export type TerrainId = string;
export type LayerId = string;

/** 工具标识 */
export type ToolId = 'brush' | 'rect' | 'erase' | 'pick' | 'inspect' | 'pan';

/**
 * 图层种类：
 *  - terrain：父任务的地形层，格内保存地形身份，贴片索引由 16 掩码映射派生；
 *  - decoration：固定贴片装饰层，格内保存“装饰候选 id”，贴片索引直接来自候选定义，
 *    绝不参与地形掩码计算，也不冒充 terrain 层的 mapping。
 * 缺省字段（旧工程）一律按 'terrain' 处理。
 */
export type LayerKind = 'terrain' | 'decoration';

/** 装饰贴片四条边的颜色标签（上、右、下、左）。 */
export interface DecorationEdges {
  top: string;
  right: string;
  bottom: string;
  left: string;
}

/**
 * 装饰图集候选：一张固定贴片 + 四条边色标签。
 * 姿态（旋转 / 镜像）不会自动派生；作者要用的每个姿态都必须作为独立候选列在池中。
 */
export interface DecorationTileDef {
  id: string;
  name: string;
  /** 图集行优先贴片索引（固定贴片，不按掩码求索引）。 */
  atlasIndex: number;
  edges: DecorationEdges;
}

/** 一种地形的完整 16 项映射：mapping[mask] = 图集行优先贴片索引。 */
export interface TerrainDef {
  id: TerrainId;
  name: string;
  /** 长度必须为 16；下标为邻接掩码和（上=1 右=2 下=4 左=8）。 */
  mapping: number[];
  /** UI 标识色（不参与渲染）。 */
  color: string;
}

/**
 * 一个有序透明图层；cells 的键为 `${x},${y}`。
 *  - terrain 层：值为地形身份（TerrainId）；
 *  - decoration 层：值为该层 decorations 候选池中的候选 id。
 */
export interface LayerData {
  id: LayerId;
  name: string;
  visible: boolean;
  /** 0..1，合成到主画布时的 globalAlpha。 */
  opacity: number;
  cells: Record<string, TerrainId>;
  /** 缺省视为 'terrain'（兼容本题基线工程）。 */
  kind?: LayerKind;
  /** 装饰层的固定贴片候选池（kind='decoration' 时使用）。 */
  decorations?: DecorationTileDef[];
}

/** 图集元信息 + 原始 PNG dataURL（图集随工程一起保存）。 */
export interface AtlasInfo {
  name: string;
  /** 图集网格列数 / 行数（所有贴片同尺寸正方形）。 */
  cols: number;
  rows: number;
  /** 源图集单片边长（像素）。 */
  tileSize: number;
  /** 原始图集 PNG 的 dataURL，保存/重开时据此重建图像。 */
  dataUrl: string;
}

/** 可序列化的工程文件（IndexedDB 记录与 .tileproj.json 同构）。 */
export interface ProjectData {
  format: 'ortho-tile-scene';
  formatVersion: 1;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  atlas: AtlasInfo;
  terrains: TerrainDef[];
  layers: LayerData[];
  /**
   * 可选的“装饰候选库”：把不同装饰层里出现过的候选 id → 定义集中记一份，
   * 便于跨层复用与重开恢复边色来源。每次序列化时由装饰层汇聚生成（见 serialize.ts）。
   */
  decorations?: DecorationTileDef[];
}

export interface CellRef {
  layerId: LayerId;
  x: number;
  y: number;
}

/** 单个格的一次值变化；before/after 为 null 表示该格在该层不存在（空）。 */
export interface CellChange {
  layerId: LayerId;
  x: number;
  y: number;
  before: TerrainId | null;
  after: TerrainId | null;
}

/** 用户指定的导出格矩形（含起点，宽高均为正整数格数）。 */
export interface RegionRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RenderStats {
  mode: 'chunks' | 'direct';
  /** 本帧可见格数量（视口内、所有图层中存在的格去重前的绘制候选数）。 */
  frameVisibleCells: number;
  /** 本帧对图集的 drawImage 贴片次数。 */
  frameTileBlits: number;
  /** 累计贴片绘制次数（块重建内绘制 + 直绘）。 */
  tileBlitsTotal: number;
  /** 累计块重建次数。 */
  chunkRebuildsTotal: number;
  /** 本帧实际重建的块数（编辑后下一帧可见）。 */
  chunkRebuildsLastAction: number;
  /** 当前缓存中的块画布数。 */
  chunksCached: number;
  /** 本帧合成时实际 blit 的缓存块数。 */
  chunksDrawnFrame: number;
  /** 本帧从缓存块画布取用的像素总数（块原生像素）。 */
  retainedPixelsFrame: number;
  /** 累计从缓存块复用的像素数。 */
  retainedPixelsTotal: number;
  /** 累计重建块时重绘的块原生像素数。 */
  rebuiltPixelsTotal: number;
  fps: number;
}

export function createEmptyStats(mode: 'chunks' | 'direct'): RenderStats {
  return {
    mode,
    frameVisibleCells: 0,
    frameTileBlits: 0,
    tileBlitsTotal: 0,
    chunkRebuildsTotal: 0,
    chunkRebuildsLastAction: 0,
    chunksCached: 0,
    chunksDrawnFrame: 0,
    retainedPixelsFrame: 0,
    retainedPixelsTotal: 0,
    rebuiltPixelsTotal: 0,
    fps: 0,
  };
}

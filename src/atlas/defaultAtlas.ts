// 内置“虚构地形”图集：纯代码绘制的同尺寸正方形贴片网格。
// 布局固定为 16 列 × 4 行，单片 32px；每一行是一种地形的完整 16 掩码变体，
// 行内列号恰好等于掩码和，因此默认 mapping[mask] = row*16 + mask（identityMapping）。
// 绘制出的变体严格按掩码连接方向伸臂：相邻同类格拼合后，转弯/接头自然连续；
// 掩码缺少的方向不画到边，擦除邻格后重算掩码就会换成“封头/拐角”贴片。

import type { AtlasInfo, DecorationTileDef, TerrainDef } from '../core/types';
import { bresenhamLine } from '../core/ops';
import { uid, nowIso } from '../core/model';

export const ATLAS_TILE = 32;
export const ATLAS_COLS = 16;
export const ATLAS_ROWS = 4;

export interface DefaultAtlasBundle {
  canvas: HTMLCanvasElement;
  info: AtlasInfo;
  terrains: TerrainDef[];
}

/** 确定性随机（同一个掩码每次画出同样的贴片，便于逐格核对）。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Palette {
  base: string;
  baseDark: string;
  edge: string;
  specks: string[];
}

const PALETTES: Record<string, Palette> = {
  grass: {
    base: '#5ea84e',
    baseDark: '#4c8f3e',
    edge: '#3c7331',
    specks: ['#6cbb5a', '#4a8a3c', '#7cc968', '#3f7a34', '#8ed47a'],
  },
  dirt: {
    base: '#b0824f',
    baseDark: '#9a6f40',
    edge: '#74502c',
    specks: ['#c39a63', '#96683c', '#7d5530', '#d8b57e', '#8a5f36'],
  },
  stone: {
    base: '#9aa3ad',
    baseDark: '#87909b',
    edge: '#5f6872',
    specks: ['#aab3bd', '#98a2ad', '#b6bfc9', '#7e8791'],
  },
  water: {
    base: '#3f7fb9',
    baseDark: '#356ea3',
    edge: '#23507c',
    specks: ['#5b97d1', '#79b0e0', '#2f6699', '#9cc8ec'],
  },
};

const TERRAIN_META = [
  { id: 'grass', name: '青草地', color: '#5ea84e' },
  { id: 'dirt', name: '泥土路', color: '#b0824f' },
  { id: 'stone', name: '石板路', color: '#9aa3ad' },
  { id: 'water', name: '河水', color: '#3f7fb9' },
] as const;

/** 构造某掩码对应的连通形状路径（中心圆 + 朝各连接方向的臂）。 */
function connectedPath(mask: number, halfW: number, centerR: number, overshoot: number): Path2D {
  const T = ATLAS_TILE;
  const C = T / 2;
  const p = new Path2D();
  p.arc(C, C, centerR, 0, Math.PI * 2);
  if (mask & 1) p.rect(C - halfW, -overshoot, halfW * 2, C + overshoot); // 上
  if (mask & 2) p.rect(C - overshoot, C - halfW, T + overshoot, halfW * 2); // 右
  if (mask & 4) p.rect(C - halfW, C - overshoot, halfW * 2, T + overshoot); // 下
  if (mask & 8) p.rect(-overshoot, C - halfW, C + overshoot, halfW * 2); // 左
  return p;
}

function paintGrassTile(ctx: CanvasRenderingContext2D, mask: number, seed: number): void {
  const T = ATLAS_TILE;
  const rnd = mulberry32(seed * 7919 + mask * 131 + 17);
  const grad = ctx.createLinearGradient(0, 0, 0, T);
  grad.addColorStop(0, PALETTES.grass.base);
  grad.addColorStop(1, PALETTES.grass.baseDark);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, T, T);
  // 草叶：确定性散布的短笔画。
  for (let i = 0; i < 64; i++) {
    const x = rnd() * T;
    const y = rnd() * T;
    const len = 2 + rnd() * 3;
    ctx.strokeStyle = PALETTES.grass.specks[Math.floor(rnd() * PALETTES.grass.specks.length)];
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rnd() - 0.5) * 2, y - len);
    ctx.stroke();
  }
  // 零星小花。
  for (let i = 0; i < 3; i++) {
    if (rnd() > 0.55) {
      const x = 3 + rnd() * (T - 6);
      const y = 3 + rnd() * (T - 6);
      ctx.fillStyle = rnd() > 0.5 ? '#f2e6a0' : '#f4f4f0';
      ctx.fillRect(x, y, 1.6, 1.6);
    }
  }
}

function paintDirtTexture(ctx: CanvasRenderingContext2D, mask: number, seed: number): void {
  const rnd = mulberry32(seed * 104729 + mask * 977 + 5);
  for (let i = 0; i < 30; i++) {
    const x = rnd() * ATLAS_TILE;
    const y = rnd() * ATLAS_TILE;
    const r = 0.6 + rnd() * 1.5;
    ctx.fillStyle = PALETTES.dirt.specks[Math.floor(rnd() * PALETTES.dirt.specks.length)];
    ctx.beginPath();
    ctx.ellipse(x, y, r * 1.3, r, rnd() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  // 几块小石子。
  for (let i = 0; i < 4; i++) {
    const x = 4 + rnd() * (ATLAS_TILE - 8);
    const y = 4 + rnd() * (ATLAS_TILE - 8);
    ctx.fillStyle = '#8d8578';
    ctx.beginPath();
    ctx.ellipse(x, y, 1.8, 1.4, rnd() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.beginPath();
    ctx.ellipse(x - 0.4, y - 0.5, 0.7, 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

function paintStoneTexture(ctx: CanvasRenderingContext2D, mask: number, seed: number): void {
  const rnd = mulberry32(seed * 15485863 + mask * 31 + 11);
  // 鹅卵石网格（交错排列），裁剪由调用方保证。
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 5; col++) {
      const gx = 3 + col * 7 + (row % 2) * 3.2 + (rnd() - 0.5) * 1.2;
      const gy = 3 + row * 7 + (rnd() - 0.5) * 1.2;
      const w = 6.4 + rnd() * 1.4;
      const h = 5.4 + rnd() * 1.2;
      ctx.fillStyle = PALETTES.stone.specks[Math.floor(rnd() * PALETTES.stone.specks.length)];
      ctx.strokeStyle = PALETTES.stone.edge;
      ctx.lineWidth = 1;
      roundRect(ctx, gx - w / 2, gy - h / 2, w, h, 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      roundRect(ctx, gx - w / 2 + 1, gy - h / 2 + 0.8, w - 2, 1.4, 0.7);
      ctx.fill();
    }
  }
}

function paintWaterTexture(ctx: CanvasRenderingContext2D, mask: number, seed: number): void {
  const rnd = mulberry32(seed * 32452843 + mask * 6151 + 23);
  ctx.strokeStyle = 'rgba(255,255,255,0.38)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 4; i++) {
    const y = 6 + i * 7 + rnd() * 2;
    const x0 = 2 + rnd() * 6;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.quadraticCurveTo(x0 + 5, y - 2.4, x0 + 10, y);
    ctx.quadraticCurveTo(x0 + 15, y + 2.4, x0 + 22 + rnd() * 4, y);
    ctx.stroke();
  }
  for (let i = 0; i < 10; i++) {
    ctx.fillStyle = PALETTES.water.specks[Math.floor(rnd() * 3)];
    ctx.fillRect(rnd() * ATLAS_TILE, rnd() * ATLAS_TILE, 1.5, 1.5);
  }
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** 绘制一种“连通型”地形（泥土/石板/水）的单个掩码变体到本地 32×32 坐标系。 */
function paintConnectedTerrain(
  ctx: CanvasRenderingContext2D,
  terrainId: string,
  mask: number,
): void {
  const pal = PALETTES[terrainId] ?? PALETTES.dirt;
  const T = ATLAS_TILE;

  if (terrainId === 'grass') {
    paintGrassTile(ctx, mask, TERRAIN_META.findIndex((t) => t.id === terrainId) + 1);
    return;
  }

  // mask=15：四向全连，整块铺满（路口/广场内部），避免角隙。
  if (mask === 15) {
    const grad = ctx.createLinearGradient(0, 0, T, T);
    grad.addColorStop(0, pal.base);
    grad.addColorStop(1, pal.baseDark);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, T, T);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, T, T);
    ctx.clip();
    if (terrainId === 'dirt') paintDirtTexture(ctx, mask, 2);
    else if (terrainId === 'stone') paintStoneTexture(ctx, mask, 3);
    else paintWaterTexture(ctx, mask, 4);
    ctx.restore();
    return;
  }

  // mask=0：孤立贴片，画一个不触及任何边的小圆斑（断头/孤格）。
  if (mask === 0) {
    ctx.fillStyle = pal.edge;
    ctx.beginPath();
    ctx.ellipse(16, 16, 11, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = pal.base;
    ctx.beginPath();
    ctx.ellipse(16, 16, 8.6, 7.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(16, 16, 8.6, 7.6, 0, 0, Math.PI * 2);
    ctx.clip();
    if (terrainId === 'dirt') paintDirtTexture(ctx, mask, 2);
    else if (terrainId === 'stone') paintStoneTexture(ctx, mask, 3);
    else paintWaterTexture(ctx, mask, 4);
    ctx.restore();
    return;
  }

  // 常规接头：先画外描边形状（扩张），再画主色形状，最后在主形状内贴纹理。
  const outline = connectedPath(mask, 11.5, 12.5, 2);
  ctx.fillStyle = pal.edge;
  ctx.fill(outline);

  const inner = connectedPath(mask, 9, 10, 0);
  const grad = ctx.createLinearGradient(0, 0, T, T);
  grad.addColorStop(0, pal.base);
  grad.addColorStop(1, pal.baseDark);
  ctx.fillStyle = grad;
  ctx.fill(inner);

  ctx.save();
  ctx.clip(inner);
  if (terrainId === 'dirt') paintDirtTexture(ctx, mask, 2);
  else if (terrainId === 'stone') paintStoneTexture(ctx, mask, 3);
  else paintWaterTexture(ctx, mask, 4);
  ctx.restore();
}

/** 生成默认图集（canvas + 元信息 + 4 个地形的完整 16 项映射）。 */
export function createDefaultAtlas(): DefaultAtlasBundle {
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_COLS * ATLAS_TILE;
  canvas.height = ATLAS_ROWS * ATLAS_TILE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建 2D canvas 上下文');
  ctx.imageSmoothingEnabled = false;

  const terrains: TerrainDef[] = TERRAIN_META.map((meta, row) => {
    for (let mask = 0; mask < 16; mask++) {
      const ox = (mask % ATLAS_COLS) * ATLAS_TILE;
      const oy = row * ATLAS_TILE;
      ctx.save();
      // 严格裁剪到本贴片方格，防止过伸笔画污染相邻图集格。
      ctx.beginPath();
      ctx.rect(ox, oy, ATLAS_TILE, ATLAS_TILE);
      ctx.clip();
      ctx.translate(ox, oy);
      paintConnectedTerrain(ctx, meta.id, mask);
      ctx.restore();
    }
    return {
      id: meta.id,
      name: meta.name,
      color: meta.color,
      // 默认布局：行内列号 == 掩码和。
      mapping: Array.from({ length: 16 }, (_, mask) => row * ATLAS_COLS + mask),
    };
  });

  const dataUrl = canvas.toDataURL('image/png');
  const info: AtlasInfo = {
    name: 'fictional-terrain-atlas.png',
    cols: ATLAS_COLS,
    rows: ATLAS_ROWS,
    tileSize: ATLAS_TILE,
    dataUrl,
  };
  return { canvas, info, terrains };
}

/** 从 dataURL 加载为图像元素（用于重开工程 / 导入 JSON / 上传图集）。 */
export function loadImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图集图像加载失败'));
    img.src = dataUrl;
  });
}

/** 供测试 / 自检使用：不依赖 document 的映射断言辅助（映射本身在 terrains 中）。 */
export function defaultTerrainIds(): string[] {
  return TERRAIN_META.map((t) => t.id);
}

// ---- 演示工程：跨块拐弯 + 边界擦除点 + 跨层同类验证层 ----

import type { ProjectData } from '../core/types';

function paintSegment(cells: Record<string, string>, terrain: string, x0: number, y0: number, x1: number, y1: number): void {
  for (const p of bresenhamLine(x0, y0, x1, y1)) {
    cells[`${p.x},${p.y}`] = terrain;
  }
}

function paintRect(cells: Record<string, string>, terrain: string, x0: number, y0: number, x1: number, y1: number): void {
  for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) {
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) {
      cells[`${x},${y}`] = terrain;
    }
  }
}

/**
 * 构造题目要求的同一工程：
 *  - 负坐标草地基底（x -48..47, y -36..35，跨多个 16 格块）；
 *  - 泥土路网络含多个恰在分块边界上的拐弯 / 十字（如 (16,16) 角点同时邻接三个块）；
 *  - 水塘跨 x=-16 块边界；石板广场 + 不与土路相连的异质石板引道；
 *  - 一个默认隐藏的“跨层同类”验证层（与主干道同坐标重叠的小段泥路）；
 *  - 文档/自检会指定边界格 (0,16) 作为边界擦除演练点。
 */
export function createDemoProject(bundle: DefaultAtlasBundle): ProjectData {
  const now = nowIso();

  // 层 0：草地基底（大矩形，覆盖负坐标与多个块）。
  const grassCells: Record<string, string> = {};
  paintRect(grassCells, 'grass', -48, -36, 47, 35);

  // 层 1：水塘（圆角簇，跨 x=-16 块边界）。
  const waterCells: Record<string, string> = {};
  paintRect(waterCells, 'water', -20, 18, -14, 23);
  delete waterCells['-20,18'];
  delete waterCells['-14,18'];
  delete waterCells['-20,23'];
  delete waterCells['-14,23'];

  // 层 2：石板广场 + 引道（引道末端 (8,-1) 与土路 (8,0) 异质相邻，绝不连接）。
  const stoneCells: Record<string, string> = {};
  paintRect(stoneCells, 'stone', 4, -10, 10, -6);
  paintSegment(stoneCells, 'stone', 8, -6, 8, -1);

  // 层 3：泥土主干道网络（跨块拐弯 / 边界十字 / 断头）。
  const roadCells: Record<string, string> = {};
  paintSegment(roadCells, 'dirt', -40, 0, -2, 0);    // S1 水平西段
  paintSegment(roadCells, 'dirt', -2, 0, -2, 22);     // S2 竖直下，跨 y=16 块界
  paintSegment(roadCells, 'dirt', -2, 16, 20, 16);    // S3 水平，跨 x=0/16 块界
  paintSegment(roadCells, 'dirt', 16, -12, 16, 16);   // S4 竖直，(16,16) 为跨块角
  paintSegment(roadCells, 'dirt', -1, 0, 24, 0);      // S5 水平东段（与 S1 在 -2/-1 相接成 T）
  paintSegment(roadCells, 'dirt', 24, 0, 24, 8);      // S6 右端断头分支
  paintSegment(roadCells, 'dirt', 16, -12, 30, -12);  // S7 顶部横支

  // 层 4：跨层同类验证层（默认隐藏）。与道路层在 (16,0)/(17,0)/(16,-1) 重叠，
  // 但掩码只在本层三格之间计算，绝不会把下层道路当邻居。
  const crossLayerCells: Record<string, string> = {
    '16,0': 'dirt',
    '17,0': 'dirt',
    '16,-1': 'dirt',
  };

  return {
    format: 'ortho-tile-scene',
    formatVersion: 1,
    id: 'demo-crosschunk-verification',
    name: '跨块验证工程（拐弯·边界擦除·反复平移）',
    createdAt: now,
    updatedAt: now,
    atlas: bundle.info,
    terrains: bundle.terrains.map((t) => ({ ...t, mapping: [...t.mapping] })),
    layers: [
      { id: 'layer-grass-base', name: '草地基底', visible: true, opacity: 1, cells: grassCells },
      { id: 'layer-water-pond', name: '河水塘', visible: true, opacity: 0.95, cells: waterCells },
      { id: 'layer-stone-plaza', name: '石板广场', visible: true, opacity: 1, cells: stoneCells },
      { id: 'layer-road-main', name: '泥土主干道', visible: true, opacity: 1, cells: roadCells },
      { id: 'layer-crosscheck', name: '跨层同类验证（默认隐藏）', visible: false, opacity: 1, cells: crossLayerCells },
    ],
  };
}

/** 演示工程建议的初始视图包围盒（内容范围加边距）。 */
export function demoViewBounds(): { minX: number; minY: number; maxX: number; maxY: number } {
  return { minX: -48, minY: -36, maxX: 47, maxY: 35 };
}

// ---- 装饰花墙预设（固定贴片 + 四边色标签；旋转/镜像不自动允许，姿态需独立成候选） ----

/**
 * 8 个演示候选：两张“同边不同外观”的基础图（外观 A / B），
 * 各自提供“原样、左右镜像、上下镜像、上下+左右镜像”四个独立姿态。
 * 注意：这些姿态都是显式列出的候选，而不是在求解时偷偷套用旋转/镜像。
 */
function buildDemoCandidates(): DecorationTileDef[] {
  const defs: Array<{ id: string; name: string; atlasIndex: number; t: string; r: string; b: string; l: string }> = [
    // 外观 A：本应竖接（U=D，L=R）
    { id: 'deco-a', name: '外观A·原样', atlasIndex: 0, t: 'A', r: 'x', b: 'A', l: 'x' },
    { id: 'deco-a-mirror-h', name: '外观A·左右镜像', atlasIndex: 1, t: 'A', r: 'x', b: 'A', l: 'x' },
    { id: 'deco-a-mirror-v', name: '外观A·上下镜像', atlasIndex: 2, t: 'A', r: 'x', b: 'A', l: 'x' },
    { id: 'deco-a-mirror-hv', name: '外观A·上下+左右镜像', atlasIndex: 3, t: 'A', r: 'x', b: 'A', l: 'x' },
    // 外观 B：本应横接（U≠D，L=R）
    { id: 'deco-b', name: '外观B·原样', atlasIndex: 4, t: 'y', r: 'B', b: 'y', l: 'B' },
    { id: 'deco-b-mirror-h', name: '外观B·左右镜像', atlasIndex: 5, t: 'y', r: 'B', b: 'y', l: 'B' },
    { id: 'deco-b-mirror-v', name: '外观B·上下镜像', atlasIndex: 6, t: 'y', r: 'B', b: 'y', l: 'B' },
    { id: 'deco-b-mirror-hv', name: '外观B·上下+左右镜像', atlasIndex: 7, t: 'y', r: 'B', b: 'y', l: 'B' },
  ];
  return defs.map((d) => ({
    id: d.id,
    name: d.name,
    atlasIndex: d.atlasIndex,
    edges: { top: d.t, right: d.r, bottom: d.b, left: d.l },
  }));
}

/**
 * 题面 2×2 验收图的候选：
 *  - A 边色依次为 上0 / 右1 / 下1 / 左0；
 *  - B 边色依次为 上1 / 右0 / 下0 / 左1。
 * 左上锁 A 时，第二行只能是 BA；再锁右上 A 则必然相邻冲突。
 */
export function buildTwoByTwoCandidates(): DecorationTileDef[] {
  return [
    { id: 'A', name: 'A（上0 右1 下1 左0）', atlasIndex: 0, edges: { top: '0', right: '1', bottom: '1', left: '0' } },
    { id: 'B', name: 'B（上1 右0 下0 左1）', atlasIndex: 4, edges: { top: '1', right: '0', bottom: '0', left: '1' } },
  ];
}

/**
 * 题面“长条 + 末端锁定”演示候选（竖向 1×6）：
 *  - 边色 A 提供 3 个外观变体（a1/a2/a3，同边不同外观）；
 *  - 边色 B 提供 3 个外观变体（b1/b2/b3）；
 *  - 末端封顶 endcapA / endcapB 各 1 个，上边分别是 A / B。
 * 每条贴片都只“上下相接”（上=下=自身边色，左右=墙边 L），所以长条可竖着拼满；
 * 关键在末端：把最后一格锁成 endcapA（上=A）并把区域“上边界”锁为 B 时，
 * 传播会从末端一路推到顶端，发现 endcapA 的上边 A 与上边界 B 不相容而失败——
 * 这正是“只在墙末端才发现不相容”的约束。换成 endcapB 即可解。
 */
export function buildStripCandidates(): DecorationTileDef[] {
  const vertical = (id: string, atlasIndex: number, color: string): DecorationTileDef => ({
    id,
    name: `${id}（${color}/${color} 竖接，左右 L）`,
    atlasIndex,
    edges: { top: color, right: 'L', bottom: color, left: 'L' },
  });
  return [
    vertical('a1', 0, 'A'),
    vertical('a2', 1, 'A'),
    vertical('a3', 2, 'A'),
    vertical('b1', 4, 'B'),
    vertical('b2', 5, 'B'),
    vertical('b3', 6, 'B'),
    vertical('endcapA', 8, 'A'),
    vertical('endcapB', 9, 'B'),
  ];
}

/** 长条演示区域（竖向 1 列 × 6 行）。 */
export function buildStripRegion(): { x: number; y: number; w: number; h: number } {
  return { x: 0, y: 0, w: 1, h: 6 };
}

/** 新工程默认带的演示候选（两张外观 × 四姿态）。 */
export function defaultDecorationCandidates(): DecorationTileDef[] {
  return buildDemoCandidates();
}

export { uid, nowIso };

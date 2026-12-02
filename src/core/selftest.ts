// 核心规则自检场景（纯逻辑、无 DOM）。
// 同一份场景被两处执行：`npm test`（node:test + tsx）与应用内“自检”面板，
// 保证验证的是同一套规则，而不是各写各的断言。

import type { AtlasInfo, ProjectData, TerrainDef } from './types';
import { screenToCell, floorCell, chunkCoord, affectedChunkKeys, cellChunkKey } from './coords';
import { computeMask, atlasIndexFor, identityMapping } from './masks';
import { SceneModel } from './model';
import { HistoryStack, StrokeTransaction } from './history';
import { ChunkIndex } from './chunkIndex';
import { planStrokeSegment, planRect } from './ops';
import { serializeProject, parseProjectFile } from './serialize';
import { MemoryStorage } from './storage';
import { createDemoProject } from '../atlas/defaultAtlas';

export interface SelfTestResult {
  id: string;
  name: string;
  ok: boolean;
  detail: string;
}

type Scenario = () => string | void | Promise<string | void>; // 返回补充说明；抛错即失败

function makeFixture(): ProjectData {
  const atlas: AtlasInfo = {
    name: 'test-atlas.png',
    cols: 16,
    rows: 1,
    tileSize: 8,
    dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  };
  const terrains: TerrainDef[] = [
    { id: 'road', name: '测试路', color: '#b0824f', mapping: identityMapping(0) },
    { id: 'grass', name: '测试草', color: '#5ea84e', mapping: Array.from({ length: 16 }, () => 0) },
  ];
  return {
    format: 'ortho-tile-scene',
    formatVersion: 1,
    id: 'fixture',
    name: '测试工程',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    atlas,
    terrains,
    layers: [{ id: 'L1', name: '层一', visible: true, opacity: 1, cells: {} }],
  };
}

const SCENARIOS: Array<{ id: string; name: string; run: Scenario }> = [
  {
    id: 'negative-floor',
    name: '负坐标逆变换向下取整（不能截断到 0 格）',
    run: () => {
      if (floorCell(-0.2) !== -1 || floorCell(-1.0) !== -1 || floorCell(0.2) !== 0) {
        throw new Error('floorCell 基础取整错误');
      }
      // 视图 offsetX=100、scale=28：屏幕 x=95 对应世界 -0.178…
      const view = { scale: 28, offsetX: 100, offsetY: 200 };
      const c = screenToCell(95, 196, view);
      if (c.x !== -1 || c.y !== -1) {
        throw new Error(`负侧落格错误: ${JSON.stringify(c)}（截断写法会得到 0,0）`);
      }
      const c2 = screenToCell(100, 200, view);
      if (c2.x !== 0 || c2.y !== 0) throw new Error('原点落格错误');
      // 大块负坐标分块
      if (chunkCoord(-1) !== -1 || chunkCoord(-16) !== -1 || chunkCoord(-17) !== -2) {
        throw new Error('负坐标分块错误');
      }
      return 'floor(-0.178)=-1；(-1,-1) 属于块 (-1,-1)';
    },
  },
  {
    id: 'mask-bit-order',
    name: '掩码位权 上1/右2/下4/左8 与 16 项映射',
    run: () => {
      const model = new SceneModel(makeFixture());
      const L = 'L1';
      const targets = new Map<string, string | null>();
      // 中心取负坐标 (-5,-5)，四邻齐备。
      const cx = -5;
      const cy = -5;
      for (const [x, y] of [
        [cx, cy],
        [cx, cy - 1],
        [cx + 1, cy],
        [cx, cy + 1],
        [cx - 1, cy],
      ]) {
        targets.set(`${x},${y}`, 'road');
      }
      model.commitBatch(L, targets);
      const layer = model.requireLayer(L);
      if (computeMask(layer, cx, cy, 'road') !== 15) throw new Error('四邻掩码应为 15');
      // 逐个擦除方向，验证位权。
      const erase = (x: number, y: number) =>
        model.commitBatch(L, new Map([[`${x},${y}`, null]]));
      erase(cx, cy - 1); // 去上 -> 14
      if (computeMask(layer, cx, cy, 'road') !== 14) throw new Error('去掉上(1) 后应为 14');
      erase(cx + 1, cy); // 去右 -> 12 (8+4)
      if (computeMask(layer, cx, cy, 'road') !== 12) throw new Error('去上右后应为 12');
      erase(cx, cy + 1); // 去下 -> 8（只剩左）
      if (computeMask(layer, cx, cy, 'road') !== 8) throw new Error('只剩左应为 8');
      erase(cx - 1, cy); // 全空邻 -> 0
      if (computeMask(layer, cx, cy, 'road') !== 0) throw new Error('无同类邻应为 0');
      const t = model.getTerrain('road')!;
      if (atlasIndexFor(t, 6) !== 6) throw new Error('默认映射 mask=6 -> index=6');
      return '15→14→12→8→0 位权全部正确；mapping 长度 16';
    },
  },
  {
    id: 'different-terrain-no-connect',
    name: '空格与不同地形身份都不连接',
    run: () => {
      const model = new SceneModel(makeFixture());
      model.commitBatch('L1', new Map([
        ['0,0', 'road'],
        ['0,-1', 'grass'], // 上方是不同地形
        ['1,0', 'grass'], // 右方不同地形
      ]));
      const layer = model.requireLayer('L1');
      const m = computeMask(layer, 0, 0, 'road');
      if (m !== 0) throw new Error(`road 与 grass 相邻不应连，掩码=${m}`);
      if (computeMask(layer, 0, -1, 'grass') !== 0) throw new Error('grass 同样不应连 road');
      return '异质相邻掩码为 0';
    },
  },
  {
    id: 'cross-layer-isolation',
    name: '跨图层的同类格不算邻居（有序透明图层各自求接头）',
    run: () => {
      const data = makeFixture();
      data.layers.push({ id: 'L2', name: '层二', visible: true, opacity: 1, cells: {} });
      const model = new SceneModel(data);
      model.commitBatch('L1', new Map([['0,0', 'road'], ['0,-1', 'road']]));
      model.commitBatch('L2', new Map([['0,0', 'road'], ['1,0', 'road']]));
      const m1 = computeMask(model.requireLayer('L1'), 0, 0, 'road');
      const m2 = computeMask(model.requireLayer('L2'), 0, 0, 'road');
      if (m1 !== 1) throw new Error(`L1 中心只连上(1)，实际 ${m1}`);
      if (m2 !== 2) throw new Error(`L2 中心只连右(2)，实际 ${m2}`);
      return `同坐标重叠的两层 road 各自掩码 ${m1}/${m2}，互不串连`;
    },
  },
  {
    id: 'batch-final-set',
    name: '批量操作先形成最终格集合再统一提交',
    run: () => {
      const plan = planRect({ x: -3, y: -3 }, { x: 1, y: 2 }, 'road');
      if (plan.size !== 5 * 6) throw new Error(`矩形格数应为 30，实际 ${plan.size}`);
      const model = new SceneModel(makeFixture());
      const changes = model.commitBatch('L1', plan);
      if (changes.length !== 30) throw new Error(`首次提交变化数应为 30，实际 ${changes.length}`);
      // 重复提交相同集合 -> 0 变化（集合语义、幂等）。
      const again = model.commitBatch('L1', plan);
      if (again.length !== 0) throw new Error('相同目标重复提交不应产生变化');
      // 笔划段规划去重。
      const seg = planStrokeSegment({ x: 0, y: 0 }, { x: 4, y: 0 }, 0, 'road');
      if (seg.size !== 5) throw new Error(`直线段应为 5 格，实际 ${seg.size}`);
      return '矩形 30 格一次性提交；重复提交幂等；笔划线段无断点';
    },
  },
  {
    id: 'stroke-undo-recompute',
    name: '撤销整条笔划：恢复地形身份并重新求接头（非恢复像素）',
    run: () => {
      const model = new SceneModel(makeFixture());
      const history = new HistoryStack();
      // 预放一个永久格 (0,1)；笔划在 y=0 横画 -2..2，包含 (0,0)。
      model.commitBatch('L1', new Map([['0,1', 'road']]));
      const tx = new StrokeTransaction('地形笔笔划');
      let prev: { x: number; y: number } | null = null;
      for (const x of [-2, -1, 0, 1, 2]) {
        const cur = { x, y: 0 };
        const targets = planStrokeSegment(prev, cur, 0, 'road');
        const changes = model.commitBatch('L1', targets);
        tx.addChanges(changes);
        prev = cur;
      }
      if (tx.size !== 5) throw new Error(`整条笔划应合并为 5 个格变化，实际 ${tx.size}`);
      history.push({ label: tx.label, changes: tx.changes, layerIds: Array.from(tx.layerIds) });
      const layer = model.requireLayer('L1');
      if (computeMask(layer, 0, 1, 'road') !== 1) {
        throw new Error('笔划后永久格 (0,1) 应向上连上 (0,0)，掩码=1');
      }
      // 撤销整条笔划（一条历史）。
      const entry = history.popUndo();
      if (!entry) throw new Error('撤销栈为空');
      model.applyChanges(entry.changes, 'undo');
      for (const x of [-2, -1, 0, 1, 2]) {
        if (layer.cells[`${x},0`] !== undefined) throw new Error(`撤销后 (${x},0) 应清空`);
      }
      if (computeMask(layer, 0, 1, 'road') !== 0) {
        throw new Error('撤销后 (0,1) 的接头必须重新算为 0（旧接头不得残留）');
      }
      // 重做恢复。
      const redo = history.popRedo();
      if (!redo) throw new Error('重做栈为空');
      model.applyChanges(redo.changes, 'redo');
      if (layer.cells['0,0'] !== 'road') throw new Error('重做后笔划格应恢复');
      if (computeMask(layer, 0, 1, 'road') !== 1) throw new Error('重做后接头应恢复为 1');
      return '5 格笔划 = 1 条历史；撤销后相邻格掩码 1→0，重做 0→1';
    },
  },
  {
    id: 'boundary-chunk-invalidation',
    name: '跨块边界擦除：变化格+四邻所在块全部进脏集合',
    run: () => {
      const layerId = 'layer-road-main';
      // 边界格 (0,16)：自身在块 (0,1)，左邻 (-1,16) 在块 (-1,1)，上邻 (0,15) 在块 (0,0)。
      const keys = affectedChunkKeys(layerId, [{ x: 0, y: 16 }]);
      const expected = [
        cellChunkKey(layerId, 0, 16),   // 0,1
        cellChunkKey(layerId, -1, 16),  // -1,1
        cellChunkKey(layerId, 1, 16),   // 0,1
        cellChunkKey(layerId, 0, 15),   // 0,0
        cellChunkKey(layerId, 0, 17),   // 0,1
      ];
      for (const k of expected) if (!keys.has(k)) throw new Error(`缺少应失效块 ${k}`);
      return `脏块集合含 ${keys.size} 个键，覆盖跨块左邻与上下邻`;
    },
  },
  {
    id: 'chunk-ref-tracking',
    name: '映射变更精确追到引用块；旧块账本可被失效',
    run: () => {
      const idx = new ChunkIndex();
      idx.markRebuilt('L@0,0', new Set(['road', 'grass']), 512);
      idx.markRebuilt('L@1,0', new Set(['stone']), 512);
      const hit = idx.markTerrainDirty('road');
      if (hit.length !== 1 || hit[0] !== 'L@0,0') throw new Error('只有引用 road 的块应被标记');
      if (!idx.isDirty('L@0,0') || idx.isDirty('L@1,0')) throw new Error('脏状态错误');
      // 模拟边界擦除后账本标记，重建前旧画布仍在缓存但 isDirty=true（渲染器必须重建而非复用）。
      idx.markDirty(affectedChunkKeys('L', [{ x: 0, y: 16 }]));
      if (!idx.dirtyKeys().includes('L@0,1')) throw new Error('边界块未标脏');
      return '映射失效命中 1/2 引用块；边界擦除脏键正确';
    },
  },
  {
    id: 'mapping-change-derived',
    name: '画完再换映射：格身份不变，派生图集索引立即改变',
    run: () => {
      const model = new SceneModel(makeFixture());
      model.commitBatch('L1', new Map([['0,0', 'road'], ['1,0', 'road']]));
      const t = model.getTerrain('road')!;
      const layer = model.requireLayer('L1');
      const maskAt0 = computeMask(layer, 0, 0, 'road'); // 只连右 -> 2
      if (atlasIndexFor(t, maskAt0) !== 2) throw new Error('换映射前应取索引 2');
      model.setMappingEntry('road', 2, 11); // 把 mask=2 改指向图集第 11 格
      if (atlasIndexFor(t, 2) !== 11) throw new Error('映射修改未生效');
      if (atlasIndexFor(t, 6) !== 6) throw new Error('其他掩码映射不应受影响');
      // 格数据里仍然只有 terrainId，没有任何索引字段。
      if (layer.cells['0,0'] !== 'road') throw new Error('格身份被破坏');
      return 'mask=2 的真实索引 2→11，格身份与其他映射不变';
    },
  },
  {
    id: 'json-roundtrip',
    name: 'JSON 只存地形/映射/图集与图层身份，往返一致且可校验',
    run: () => {
      const data = makeFixture();
      data.layers[0].cells = { '-1,-2': 'road', '0,0': 'grass', '3,-9': 'road' };
      data.terrains[0].mapping[6] = 15;
      const text = serializeProject(data);
      if (/"mask"\s*:/.test(text) || /atlasIndex/.test(text) || /jointIndex/.test(text)) {
        throw new Error('JSON 中混入了派生接头索引字段');
      }
      const parsed = parseProjectFile(text);
      if (JSON.stringify(parsed.layers[0].cells) !== JSON.stringify(data.layers[0].cells)) {
        throw new Error('格数据往返不一致（含负键）');
      }
      if (parsed.terrains[0].mapping[6] !== 15) throw new Error('映射往返不一致');
      if (parsed.atlas.dataUrl !== data.atlas.dataUrl) throw new Error('图集 dataUrl 未随工程保存');
      // 非法映射 / 越界索引必须被拒绝。
      const bad = JSON.parse(text);
      bad.terrains[0].mapping = [1, 2, 3];
      let rejected = false;
      try { parseProjectFile(JSON.stringify(bad)); } catch { rejected = true; }
      if (!rejected) throw new Error('长度不足 16 的映射应被拒绝');
      const bad2 = JSON.parse(text);
      bad2.terrains[1].mapping = Array.from({ length: 16 }, () => 999);
      rejected = false;
      try { parseProjectFile(JSON.stringify(bad2)); } catch { rejected = true; }
      if (!rejected) throw new Error('超出图集范围的映射索引应被拒绝');
      return '负键/映射/图集 dataURL 完整往返；两类非法文件均被拒绝';
    },
  },
  {
    id: 'memory-storage',
    name: 'IndexedDB 同构存储接口的内存实现可保存/重开/删除',
    run: async () => {
      const storage = new MemoryStorage();
      const data = makeFixture();
      await storage.save({ id: 'p1', name: '甲', savedAt: '2026-12-02T00:00:00.000Z', data });
      const list = await storage.list();
      if (list.length !== 1 || list[0].name !== '甲') throw new Error('列表错误');
      const loaded = await storage.load('p1');
      if (!loaded || loaded.data.layers[0].id !== 'L1') throw new Error('读取失败');
      await storage.remove('p1');
      if ((await storage.list()).length !== 0) throw new Error('删除失败');
      return 'save/list/load/remove 全部通过';
    },
  },
  {
    id: 'demo-boundary-erase',
    name: '演示工程：跨块拐弯网络在边界格擦除后邻格掩码同步更新',
    run: () => {
      // 用合成 bundle（只需要 info/terrains）构建与浏览器同一份演示工程。
      const bundle = {
        canvas: null as unknown as HTMLCanvasElement,
        info: {
          name: 'fictional-terrain-atlas.png',
          cols: 16,
          rows: 4,
          tileSize: 32,
          dataUrl: 'data:image/png;base64,AAAA',
        },
        terrains: [
          { id: 'grass', name: '青草地', color: '#5ea84e', mapping: Array.from({ length: 16 }, (_, m) => m) },
          { id: 'dirt', name: '泥土路', color: '#b0824f', mapping: Array.from({ length: 16 }, (_, m) => 16 + m) },
          { id: 'stone', name: '石板路', color: '#9aa3ad', mapping: Array.from({ length: 16 }, (_, m) => 32 + m) },
          { id: 'water', name: '河水', color: '#3f7fb9', mapping: Array.from({ length: 16 }, (_, m) => 48 + m) },
        ],
      };
      const project = createDemoProject(bundle);
      const model = new SceneModel(project);
      const road = model.requireLayer('layer-road-main');
      // 擦除前：边界格 (0,16) 左右都是土路 -> 掩码 10。
      if (road.cells['0,16'] !== 'dirt') throw new Error('演示工程缺少边界格 (0,16)');
      if (computeMask(road, 0, 16, 'dirt') !== 10) {
        throw new Error(`(0,16) 擦除前应为水平直连掩码 10，实际 ${computeMask(road, 0, 16, 'dirt')}`);
      }
      const changes = model.commitBatch('layer-road-main', new Map([['0,16', null]]));
      if (changes.length !== 1) throw new Error('应只擦除 1 格');
      // 左邻 (-1,16) 原本 10（左-2 与右 0），擦后只剩左 -> 8；
      // 右邻 (1,16) 原本 10（左 0 与右 2），擦后只剩右 -> 2。
      const mL = computeMask(road, -1, 16, 'dirt');
      const mR = computeMask(road, 1, 16, 'dirt');
      if (mL !== 8) throw new Error(`擦除后左邻 (-1,16) 应只剩左连掩码 8，实际 ${mL}`);
      if (mR !== 2) throw new Error(`擦除后右邻 (1,16) 应只剩右连掩码 2，实际 ${mR}`);
      // 失效块必须覆盖两个邻格所在块，渲染器重建后旧接头不会盖回。
      const keys = affectedChunkKeys('layer-road-main', changes.map((c) => ({ x: c.x, y: c.y })));
      const index = new ChunkIndex();
      for (const k of ['layer-road-main@-1,1', 'layer-road-main@0,1', 'layer-road-main@0,0']) {
        index.markRebuilt(k, new Set(['dirt']), 512);
      }
      index.markDirty(keys);
      for (const k of ['layer-road-main@-1,1', 'layer-road-main@0,1']) {
        if (!index.isDirty(k)) throw new Error(`边界邻块 ${k} 未标脏，旧块可能盖回新接头`);
      }
      // 演示工程整体结构断言。
      if (project.terrains.length !== 4) throw new Error('应有 4 种地形');
      for (const t of project.terrains) {
        if (t.mapping.length !== 16 || t.mapping.some((i) => i < 0 || i >= 64)) {
          throw new Error(`地形 ${t.id} 的 16 项映射不完整或越界`);
        }
      }
      const cross = model.requireLayer('layer-crosscheck');
      if (cross.visible) throw new Error('跨层验证层应默认隐藏');
      return '擦除 (0,16) 后邻格掩码 10→8/2，跨块脏键齐备；演示工程 4×16 映射完整';
    },
  },
];

/** 执行全部纯逻辑自检，返回逐条结果（异步场景会被等待）。 */
export async function runCoreSelfTests(): Promise<SelfTestResult[]> {
  const results: SelfTestResult[] = [];
  for (const s of SCENARIOS) {
    try {
      const detail = (await s.run()) ?? '通过';
      results.push({ id: s.id, name: s.name, ok: true, detail: String(detail) });
    } catch (e) {
      results.push({
        id: s.id,
        name: s.name,
        ok: false,
        detail: `失败: ${(e as Error).message}`,
      });
    }
  }
  return results;
}

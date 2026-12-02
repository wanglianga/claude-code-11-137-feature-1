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
import { serializeProject, parseProjectFile, collectDecorationRegistry } from './serialize';
import { MemoryStorage } from './storage';
import { createDemoProject } from '../atlas/defaultAtlas';
import {
  buildStripCandidates,
  buildStripRegion,
  buildTwoByTwoCandidates,
  defaultDecorationCandidates,
} from '../atlas/defaultAtlas';
import { createDecorationLayer, layerKind } from './model';
import { solveDecoration, verifyDecorationAssignment, decorationSignature } from './decorations';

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
  {
    id: 'deco-2x2-ab-ba',
    name: '装饰 2×2：左上锁 A 生成 AB/BA 两行，逐边独立检查通过',
    run: () => {
      const candidates = buildTwoByTwoCandidates();
      const region = { x: 0, y: 0, w: 2, h: 2 };
      const boundary = { top: null, right: null, bottom: null, left: null };
      const locks = { '0,0': 'A' };
      const solve = solveDecoration({ region, boundary, locks, candidates });
      if (solve.status !== 'solved' || !solve.assignment) {
        throw new Error(`左上锁 A 应可解，实际 ${solve.status}: ${solve.message}`);
      }
      const row0 = `${solve.assignment['0,0']}${solve.assignment['1,0']}`;
      const row1 = `${solve.assignment['0,1']}${solve.assignment['1,1']}`;
      if (row0 !== 'AB' || row1 !== 'BA') {
        throw new Error(`应生成 AB 与 BA 两行，实际 ${row0} / ${row1}`);
      }
      const verify = verifyDecorationAssignment({ region, boundary, locks, candidates }, solve.assignment);
      if (!verify.ok) throw new Error(`独立逐边检查应通过：${verify.conflicts[0] ?? '未知'}`);
      if (verify.pairs.length !== 4) throw new Error(`2×2 应有 4 对相邻边，实际 ${verify.pairs.length}`);
      if (!verify.pairs.every((p) => p.ok)) throw new Error('存在相邻相对边不同色');
      return `2×2 = AB / BA；独立检查 ${verify.pairs.length} 对相邻边全部同色`;
    },
  },
  {
    id: 'deco-2x2-conflict',
    name: '装饰 2×2：再锁右上 A 应指出相邻冲突且穷尽判定无解',
    run: () => {
      const candidates = buildTwoByTwoCandidates();
      const region = { x: 0, y: 0, w: 2, h: 2 };
      const boundary = { top: null, right: null, bottom: null, left: null };
      const locks = { '0,0': 'A', '1,0': 'A' };
      const solve = solveDecoration({ region, boundary, locks, candidates });
      if (solve.status !== 'unsatisfiable') throw new Error(`应判无解，实际 ${solve.status}`);
      if (!solve.exhaustive) throw new Error('无解结论必须来自穷尽搜索');
      if (solve.assignment !== null) throw new Error('无解时不应给出铺排');
      // 诊断：应能落到“相邻冲突/空域”而非泛泛失败。
      const hasConflict = solve.trace.some((t) => t.kind === 'conflict') || solve.stats.conflicts > 0;
      if (!hasConflict) throw new Error('应指出相邻冲突（空域/冲突日志）');
      return `右上锁 A 后穷尽无解，冲突 ${solve.stats.conflicts} 次：${solve.message}`;
    },
  },
  {
    id: 'deco-strip-end-constraint',
    name: '装饰长条：末端锁定不相容，传播沿边推到最后才发现失败并记录分支/删项/存量',
    run: () => {
      const candidates = buildStripCandidates();
      const region = buildStripRegion();
      const locks = { '0,5': 'endcapA' };
      const boundary = { top: 'B', right: null, bottom: null, left: null };
      const solve = solveDecoration({ region, boundary, locks, candidates });
      if (solve.status !== 'unsatisfiable') throw new Error(`末端不相容应无解，实际 ${solve.status}`);
      if (!solve.exhaustive) throw new Error('应穷尽判定无解');
      // 传播确实删除了项，并产生了候选存量快照。
      if (solve.stats.removedItems <= 0) throw new Error('应记录传播删项');
      const hasStock = solve.trace.some((t) => t.kind === 'inventory');
      if (!hasStock) throw new Error('应记录候选存量快照');
      // 末端约束：至少有一处传播说明来自“上边界 B”。
      const mentionsBoundary = solve.trace.some(
        (t) => t.kind === 'propagate' && t.note.includes('边界锁色'),
      );
      if (!mentionsBoundary) throw new Error('末端约束应传播到上边界并记录');
      // 兼容解：末端换 endcapB 即可。
      const ok = solveDecoration({ region, boundary, locks: { '0,5': 'endcapB' }, candidates });
      if (ok.status !== 'solved') throw new Error(`末端换 endcapB 应可解，实际 ${ok.status}`);
      return `末端 endcapA 与上边界 B 不相容：传播删项 ${solve.stats.removedItems}，分支 ${solve.stats.branchTrials}，存量快照 ${solve.trace.filter((t) => t.kind === 'inventory').length}；换成 endcapB 可解`;
    },
  },
  {
    id: 'deco-budget-draft',
    name: '装饰预算不足：保留草案与未完成，不给正式结果、不冒充已解',
    run: () => {
      // 大区域 + 多候选，极小预算，制造中断。
      const candidates = defaultDecorationCandidates(); // 8 个候选
      const region = { x: 0, y: 0, w: 12, h: 12 };
      const boundary = { top: null, right: null, bottom: null, left: null };
      const solve = solveDecoration({ region, boundary, locks: {}, candidates }, { budget: 3 });
      if (solve.status !== 'budget-exhausted') throw new Error(`极小预算应 budget-exhausted，实际 ${solve.status}`);
      if (solve.assignment !== null) throw new Error('预算耗尽不应给出完整 assignment');
      if (solve.exhaustive) throw new Error('预算耗尽不等于穷尽，不能声称无解');
      if (!solve.budgetExhausted) throw new Error('budgetExhausted 标记缺失');
      // 草案：要么为空要么只含单值格，且绝不含区域全部格（未完成）。
      const draft = solve.draft ?? {};
      if (Object.keys(draft).length >= 12 * 12) throw new Error('预算耗尽的草案不应凑满整块区域');
      return `预算 ${solve.stats.budget} 用尽（work ${solve.stats.work}）：草案 ${Object.keys(draft).length} 格，未完成、未冒充解`;
    },
  },
  {
    id: 'deco-signature-invalidate',
    name: '改候选/边界/锁定后签名变化（旧预览应失效）',
    run: () => {
      const candidates = buildTwoByTwoCandidates();
      const base = {
        region: { x: 0, y: 0, w: 2, h: 2 },
        boundary: { top: null, right: null, bottom: null, left: null },
        locks: { '0,0': 'A' },
        candidates,
      };
      const s0 = decorationSignature(base);
      const s1 = decorationSignature({ ...base, locks: { '0,0': 'A', '1,0': 'A' } });
      const s2 = decorationSignature({ ...base, boundary: { ...base.boundary, top: '0' } });
      const s3 = decorationSignature({
        ...base,
        candidates: candidates.map((c) => (c.id === 'A' ? { ...c, edges: { ...c.edges, top: '9' } } : c)),
      });
      if (s0 === s1 || s0 === s2 || s0 === s3) throw new Error('改锁定/边界/候选应改变签名');
      if (decorationSignature(base) !== s0) throw new Error('相同输入签名应稳定');
      return '锁定/边界/候选三种改动均改变签名，相同输入签名稳定';
    },
  },
  {
    id: 'deco-serialize-roundtrip',
    name: '装饰层随工程保存：重开恢复候选身份与边色，而非合成图片；地形层不受影响',
    run: () => {
      const data = makeFixture();
      // 自带一个地形格，证明装饰层不污染地形层。
      data.layers[0].cells = { '5,5': 'road' };
      const candidates = buildTwoByTwoCandidates();
      const deco = createDecorationLayer('花墙', candidates, {});
      data.layers.push(deco);
      const model = new SceneModel(data);
      const region = { x: 0, y: 0, w: 2, h: 2 };
      const boundary = { top: null, right: null, bottom: null, left: null };
      const locks = { '0,0': 'A' };
      const solve = solveDecoration({ region, boundary, locks, candidates });
      const targets = new Map(Object.entries(solve.assignment!));
      model.applyDecorationGeneration(deco.id, targets, candidates);
      data.decorations = collectDecorationRegistry(model.data.layers);

      const text = serializeProject(model.data);
      const parsed = parseProjectFile(text);
      const pLayer = parsed.layers.find((l) => l.id === deco.id)!;
      if (layerKind(pLayer) !== 'decoration') throw new Error('重开后应恢复为装饰层');
      if (!pLayer.decorations || pLayer.decorations.length !== 2) throw new Error('候选池未随工程恢复');
      const A = pLayer.decorations.find((d) => d.id === 'A')!;
      if (A.edges.top !== '0' || A.edges.right !== '1' || A.edges.bottom !== '1' || A.edges.left !== '0') {
        throw new Error('候选 A 的边色未恢复');
      }
      if (pLayer.cells['0,0'] !== 'A' || pLayer.cells['1,1'] !== 'A') throw new Error('装饰格身份未恢复');
      if (!parsed.decorations || parsed.decorations.length !== 2) throw new Error('工程级装饰候选库未恢复');
      // 地形层不受影响，仍是 road。
      const terrainLayer = parsed.layers.find((l) => l.id === 'L1')!;
      if (terrainLayer.cells['5,5'] !== 'road') throw new Error('地形层格被污染');
      // 非法装饰格（引用不存在候选）应被拒绝。
      const bad = JSON.parse(text);
      const badLayer = bad.layers.find((l: { id: string }) => l.id === deco.id);
      badLayer.cells['0,1'] = 'ZZZ';
      let rejected = false;
      try { parseProjectFile(JSON.stringify(bad)); } catch { rejected = true; }
      if (!rejected) throw new Error('引用不存在候选的装饰格应被拒绝');
      return '装饰候选 id/边色/图集索引完整往返；地形层不受影响；非法装饰引用被拒绝';
    },
  },
  {
    id: 'deco-render-fixed-index',
    name: '装饰层按固定贴片索引渲染，不参与地形掩码（renderRegion 跳过 mapping）',
    run: () => {
      // 用 1×1 最小假图集即可验证：装饰层贴片索引 = 候选 atlasIndex。
      const data = makeFixture();
      data.atlas = {
        name: 't', cols: 16, rows: 4, tileSize: 8,
        dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      };
      const cands = buildTwoByTwoCandidates(); // A -> atlas 0, B -> atlas 4
      const deco = createDecorationLayer('d', cands, { '0,0': 'B', '1,0': 'A' });
      data.layers.push(deco);
      const terrain = { id: 'dirt', name: 'd', color: '#000', mapping: Array.from({ length: 16 }, () => 0) };
      data.terrains.push(terrain);
      // 解析层里的 decoration 贴片索引来源应为候选固定索引，与邻居是否同号无关。
      const model = new SceneModel(data);
      const pool = model.getDecorationPool(deco.id);
      if (pool.find((d) => d.id === 'A')!.atlasIndex !== 0) throw new Error('候选 A 索引应固定为 0');
      if (pool.find((d) => d.id === 'B')!.atlasIndex !== 4) throw new Error('候选 B 索引应固定为 4');
      // 两个相邻装饰格即使“同边色”也不走掩码：cells 里只有候选 id。
      if (deco.cells['0,0'] !== 'B' || deco.cells['1,0'] !== 'A') throw new Error('装饰格身份错误');
      // renderRegion 的类型契约：装饰层格产出 mask=-1（表示不适用掩码）。
      // 注意：Node 测试环境无 canvas，这里只断言数据/候选层逻辑；像素级渲染在浏览器自检中覆盖。
      return '装饰候选固定 atlasIndex（A=0/B=4）；格只存候选 id，不以掩码求索引';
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

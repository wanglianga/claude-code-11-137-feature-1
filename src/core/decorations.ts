// 装饰花墙：按“边色标签”做相邻约束的固定贴片铺排求解器 + 独立逐边检查器。
//
// 规则回顾（对应题面）：
//  - 每个装饰候选是一张固定贴片，携带 上/右/下/左 四条边色标签；
//  - 旋转 / 镜像不会自动允许，作者要用的姿态必须作为独立候选列在池中；
//  - 区域每格恰选一张候选；相邻两格的相对边必须同色；
//  - 区域边界可指定边色或不限制；作者可把部分格锁死到某张候选。
//
// 求解策略（开发者选择）：全格保留“候选域”，沿边传播删除不相容项，分支失败时用
// 可回退记录（trail）恢复所有被删项。相对“只留当前已铺格、遇矛盾退到最近未试候选”
// 的朴素回溯，这里在每次赋值后都做弧一致性传播，能提前把末端约束传播到远处，
// 减少“同边不同外观的组合反复试一遍”的末端失败；但局部域非空并不代表整体可铺，
// 仍必须继续搜索（并可能穷尽或撞预算），绝不在域非空时冒称有解。
//
// 本模块纯逻辑、无 DOM，可直接被 node:test 执行。

import type { DecorationTileDef, RegionRect } from './types';
import { cellKey } from './coords';

export type EdgeSide = 'top' | 'right' | 'bottom' | 'left';

export const EDGE_SIDES: readonly EdgeSide[] = ['top', 'right', 'bottom', 'left'];

export const EDGE_SIDE_LABEL: Record<EdgeSide, string> = {
  top: '上',
  right: '右',
  bottom: '下',
  left: '左',
};

export const EDGE_SIDE_SHORT: Record<EdgeSide, 'U' | 'R' | 'D' | 'L'> = {
  top: 'U',
  right: 'R',
  bottom: 'D',
  left: 'L',
};

/** 区域四条外边界：null 表示不限制（该侧贴片边色任意）。 */
export interface DecorationBoundary {
  top: string | null;
  right: string | null;
  bottom: string | null;
  left: string | null;
}

export function unrestrictedBoundary(): DecorationBoundary {
  return { top: null, right: null, bottom: null, left: null };
}

interface DirSpec {
  side: EdgeSide;
  opp: EdgeSide;
  dx: number;
  dy: number;
}

/** 顺序固定为 上、右、下、左。 */
const DIRS: readonly DirSpec[] = [
  { side: 'top', opp: 'bottom', dx: 0, dy: -1 },
  { side: 'right', opp: 'left', dx: 1, dy: 0 },
  { side: 'bottom', opp: 'top', dx: 0, dy: 1 },
  { side: 'left', opp: 'right', dx: -1, dy: 0 },
];

export interface DecorationConstraintInput {
  region: RegionRect;
  /** 边界：四侧各为边色标签或不限制（null）。 */
  boundary: DecorationBoundary;
  /** 锁定格：cellKey -> 候选 id。 */
  locks: Record<string, string>;
  /** 本次可用的候选池（旋转/镜像必须作为独立候选出现）。 */
  candidates: DecorationTileDef[];
}

export interface DecorationSolveOptions {
  /** 工作预算（候选删除 + 分支尝试各计 1）。0 或负数视为极小预算。 */
  budget?: number;
  /** 追踪日志最多保留多少条（默认 600）。 */
  maxTrace?: number;
}

export type DecorationSolveStatus = 'solved' | 'unsatisfiable' | 'budget-exhausted' | 'invalid';

export type DecorationTraceEntry =
  | {
      kind: 'branch';
      seq: number;
      depth: number;
      cell: string;
      candidate: string;
      domainSize: number;
    }
  | {
      kind: 'propagate';
      seq: number;
      depth: number;
      cell: string;
      removed: string[];
      note: string;
      remaining: number;
    }
  | {
      kind: 'conflict';
      seq: number;
      depth: number;
      cell: string;
      note: string;
    }
  | {
      kind: 'inventory';
      seq: number;
      depth: number;
      assigned: number;
      totalRemaining: number;
      minDomain: number;
      maxDomain: number;
    };

/** 写入追踪日志时的输入（seq 由记录器分配）。 */
type TraceInput =
  | Omit<Extract<DecorationTraceEntry, { kind: 'branch' }>, 'seq'>
  | Omit<Extract<DecorationTraceEntry, { kind: 'propagate' }>, 'seq'>
  | Omit<Extract<DecorationTraceEntry, { kind: 'conflict' }>, 'seq'>
  | Omit<Extract<DecorationTraceEntry, { kind: 'inventory' }>, 'seq'>;

export interface DecorationSolveStats {
  cells: number;
  /** 分支尝试总次数（试过的“候选 x 格”组合）。 */
  branchTrials: number;
  /** 搜索节点数（进入一次递归）。 */
  nodes: number;
  /** 传播删项总次数。 */
  removedItems: number;
  /** 因空域失败次数（含分支失败与根冲突）。 */
  conflicts: number;
  maxDepth: number;
  /** 运行时按预算累计的工作量。 */
  work: number;
  budget: number;
  /** 结束时仍保留下来的候选总数（跨所有格）。 */
  remainingCandidates: number;
  /** 每格最终候选数的最小/最大。 */
  minDomain: number;
  maxDomain: number;
  elapsedMs: number;
}

export interface DecorationDomainSnapshot {
  cell: string;
  x: number;
  y: number;
  assigned: string | null;
  domain: string[];
}

export interface DecorationSolveResult {
  status: DecorationSolveStatus;
  /** 仅 status='solved' 时为覆盖区域内每格的完整映射。 */
  assignment: Record<string, string> | null;
  /** 预算耗尽时保留的“当前草案”：已定格的单值格（未完成时只含单值格）。 */
  draft: Record<string, string> | null;
  /** 结束时的每格候选域（求解成功时为单值；预算耗尽时为最深进度快照）。 */
  domains: DecorationDomainSnapshot[];
  /** 失败/无解时的说明（无解只在搜索穷尽后给出）。 */
  message: string;
  /** 是否已经穷尽搜索（无解结论只在 exhaustive=true 时成立）。 */
  exhaustive: boolean;
  /** 预算是否触发中断。 */
  budgetExhausted: boolean;
  stats: DecorationSolveStats;
  trace: DecorationTraceEntry[];
  traceTruncated: boolean;
  /** 解出时由独立检查器再验一次的逐边结果（见 verifyDecorationAssignment）。 */
}

interface CellInfo {
  i: number;
  x: number;
  y: number;
  key: string;
}

const INF = Number.POSITIVE_INFINITY;

/** 校验候选池与输入的基本合法性；返回错误说明或 null。 */
function validateInput(input: DecorationConstraintInput): string | null {
  const { region, candidates, boundary } = input;
  if (!Number.isInteger(region.x) || !Number.isInteger(region.y)) return '区域起点必须是整数格';
  if (!Number.isInteger(region.w) || !Number.isInteger(region.h) || region.w <= 0 || region.h <= 0) {
    return '区域宽高必须是正整数';
  }
  if (region.w * region.h > 65536) {
    return `区域过大（${region.w}×${region.h}=${region.w * region.h} 格），请分片生成（上限 65536 格）`;
  }
  if (!Array.isArray(candidates) || candidates.length === 0) return '候选池为空，无法铺排';
  const ids = new Set<string>();
  for (const c of candidates) {
    if (!c || typeof c.id !== 'string' || !c.id) return '存在缺少 id 的候选';
    if (ids.has(c.id)) return `候选 id 重复: ${c.id}`;
    ids.add(c.id);
    for (const side of EDGE_SIDES) {
      if (typeof c.edges?.[side] !== 'string' || c.edges[side] === '') {
        return `候选 ${c.id} 缺少 ${EDGE_SIDE_LABEL[side]} 边色标签`;
      }
    }
  }
  for (const side of EDGE_SIDES) {
    const v = boundary[side];
    if (v !== null && (typeof v !== 'string' || v === '')) return `边界 ${EDGE_SIDE_LABEL[side]} 必须是不限制或非空边色`;
  }
  return null;
}

/** 由输入生成稳定指纹，供“改候选 / 边界 / 锁定后旧预览失效”。 */
export function decorationSignature(input: DecorationConstraintInput): string {
  const cands = input.candidates.map((c) => ({
    id: c.id,
    a: c.atlasIndex,
    t: c.edges.top,
    r: c.edges.right,
    b: c.edges.bottom,
    l: c.edges.left,
  }));
  const locks = Object.keys(input.locks)
    .sort()
    .map((k) => `${k}=${input.locks[k]}`);
  return JSON.stringify({
    region: [input.region.x, input.region.y, input.region.w, input.region.h],
    boundary: [input.boundary.top, input.boundary.right, input.boundary.bottom, input.boundary.left],
    locks,
    cands,
  });
}

/**
 * 求解装饰铺排。返回草稿/域/追踪/统计；不做任何写入。
 * 只有 status='solved' 才应交给独立检查器二次验证并应用。
 */
export function solveDecoration(
  input: DecorationConstraintInput,
  options: DecorationSolveOptions = {},
): DecorationSolveResult {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const invalid = validateInput(input);
  if (invalid) {
    return emptyResult('invalid', invalid, started);
  }
  const budget = Number.isFinite(options.budget) && (options.budget as number) > 0 ? Math.floor(options.budget as number) : 2_000_000;
  const maxTrace = Math.max(0, Math.floor(options.maxTrace ?? 600));

  const { region, boundary, locks, candidates } = input;
  const byId = new Map<string, DecorationTileDef>();
  for (const c of candidates) byId.set(c.id, c);

  // 建立格索引与四邻（越界侧记录边界）。
  const cells: CellInfo[] = [];
  const index = new Map<string, number>();
  for (let y = region.y; y < region.y + region.h; y++) {
    for (let x = region.x; x < region.x + region.w; x++) {
      const key = cellKey(x, y);
      index.set(key, cells.length);
      cells.push({ i: cells.length, x, y, key });
    }
  }
  const n = cells.length;
  const nbr: number[][] = Array.from({ length: n }, () => new Array(DIRS.length).fill(-1));
  for (let i = 0; i < n; i++) {
    const c = cells[i];
    for (let d = 0; d < DIRS.length; d++) {
      const j = index.get(cellKey(c.x + DIRS[d].dx, c.y + DIRS[d].dy));
      nbr[i][d] = j === undefined ? -1 : j;
    }
  }

  // 候选域（Set 保持候选池顺序，便于确定性分支）。
  const domains: Set<string>[] = Array.from({ length: n }, () => new Set(candidates.map((c) => c.id)));
  const trail: Array<{ i: number; cand: string }> = [];
  const trace: DecorationTraceEntry[] = [];
  let traceTruncated = false;
  let seq = 0;
  const record = (entry: TraceInput): void => {
    if (trace.length >= maxTrace) {
      traceTruncated = true;
      return;
    }
    trace.push({ ...entry, seq: seq++ });
  };

  const stats = {
    branchTrials: 0,
    nodes: 0,
    removedItems: 0,
    conflicts: 0,
    maxDepth: 0,
    work: 0,
  };
  let aborted = false;
  let assignment: Record<string, string> | null = null;
  let lastConflict = '';
  let rootConflict = '';

  interface BestSnap {
    count: number;
    depth: number;
    singles: Record<string, string>;
    domains: Record<string, string[]>;
    totalRemaining: number;
  }
  const best: BestSnap = {
    count: -1,
    depth: -1,
    singles: {},
    domains: {},
    totalRemaining: 0,
  };

  const removeItem = (i: number, cand: string): void => {
    if (domains[i].delete(cand)) {
      trail.push({ i, cand });
      stats.removedItems += 1;
      stats.work += 1;
      if (stats.work > budget) aborted = true;
    }
  };

  const setSingle = (i: number, cand: string): void => {
    for (const other of Array.from(domains[i])) {
      if (other !== cand) removeItem(i, other);
    }
  };

  const undoTo = (mark: number): void => {
    while (trail.length > mark) {
      const rec = trail.pop()!;
      domains[rec.i].add(rec.cand);
    }
  };

  interface Counts {
    count: number;
    totalRemaining: number;
    minDomain: number;
    maxDomain: number;
    singles: Record<string, string>;
    doms: Record<string, string[]>;
  }

  const computeCounts = (): Counts => {
    let count = 0;
    let totalRemaining = 0;
    let minDomain = INF;
    let maxDomain = 0;
    const singles: Record<string, string> = {};
    const doms: Record<string, string[]> = {};
    for (let i = 0; i < n; i++) {
      const size = domains[i].size;
      totalRemaining += size;
      if (size < minDomain) minDomain = size;
      if (size > maxDomain) maxDomain = size;
      if (size === 1) {
        const only = domains[i].values().next().value as string;
        singles[cells[i].key] = only;
        count += 1;
      }
      doms[cells[i].key] = Array.from(domains[i]);
    }
    return { count, totalRemaining, minDomain: minDomain === INF ? 0 : minDomain, maxDomain, singles, doms };
  };

  const snapshot = (depth: number): void => {
    const c = computeCounts();
    if (c.count > best.count || (c.count === best.count && depth > best.depth)) {
      best.count = c.count;
      best.depth = depth;
      best.singles = c.singles;
      best.domains = c.doms;
      best.totalRemaining = c.totalRemaining;
    }
    recordInventoryRef(c, depth);
    if (depth > stats.maxDepth) stats.maxDepth = depth;
  };

  const recordInventoryRef = (c: Counts, depth: number): void => {
    if (c.maxDomain > 0) {
      record({
        kind: 'inventory',
        depth,
        assigned: c.count,
        totalRemaining: c.totalRemaining,
        minDomain: c.minDomain,
        maxDomain: c.maxDomain,
      });
    }
  };

  /** 对单格做弧一致性过滤；返回是否为空域。 */
  const filterCell = (i: number): { changed: boolean; empty: boolean } => {
    let changed = false;
    for (let d = 0; d < DIRS.length; d++) {
      if (aborted) break;
      const dir = DIRS[d];
      const j = nbr[i][d];
      let allowed: Set<string> | null;
      let reason = '';
      if (j >= 0) {
        allowed = new Set<string>();
        for (const cid of domains[j]) {
          const c = byId.get(cid)!;
          allowed.add(c.edges[dir.opp]);
        }
        reason = `邻格 ${cells[j].key} 的${EDGE_SIDE_LABEL[dir.opp]}边可提供 {${Array.from(allowed).join(',')}}`;
      } else {
        const bc = boundary[dir.side];
        allowed = bc === null ? null : new Set([bc]);
        reason = bc === null ? '' : `${EDGE_SIDE_LABEL[dir.side]}边界锁色为 ${bc}`;
      }
      if (!allowed) continue;
      const removed: string[] = [];
      for (const cid of Array.from(domains[i])) {
        if (aborted) break;
        const c = byId.get(cid)!;
        if (!allowed.has(c.edges[dir.side])) {
          removeItem(i, cid);
          removed.push(cid);
          changed = true;
        }
      }
      if (removed.length > 0) {
        record({
          kind: 'propagate',
          depth: stats.maxDepth,
          cell: cells[i].key,
          removed,
          note: `${EDGE_SIDE_LABEL[dir.side]}边约束：删除 ${removed.join('、')}（${reason}）`,
          remaining: domains[i].size,
        });
      }
      if (domains[i].size === 0) {
        const note = `${cells[i].key} 的候选域被清空：${reason || '相邻边色无匹配'}`;
        rootConflict ||= note;
        lastConflict = note;
        stats.conflicts += 1;
        record({ kind: 'conflict', depth: stats.maxDepth, cell: cells[i].key, note });
        return { changed, empty: true };
      }
    }
    return { changed, empty: false };
  };

  const propagate = (seed: number[]): boolean => {
    const queue: number[] = [];
    const inQueue = new Array<boolean>(n).fill(false);
    const enqueue = (i: number): void => {
      if (i >= 0 && !inQueue[i]) {
        inQueue[i] = true;
        queue.push(i);
      }
    };
    for (const s of seed) enqueue(s);
    while (queue.length > 0) {
      if (aborted) return false;
      const i = queue.shift()!;
      inQueue[i] = false;
      const res = filterCell(i);
      if (res.empty) return false;
      if (res.changed) {
        enqueue(i);
        for (let d = 0; d < DIRS.length; d++) enqueue(nbr[i][d]);
      }
    }
    return true;
  };

  const search = (depth: number): boolean => {
    if (aborted) return false;
    stats.nodes += 1;
    snapshot(depth);
    if (depth > stats.maxDepth) stats.maxDepth = depth;

    // MRV：最小且 >1 的候选域。
    let pick = -1;
    let pickSize = INF;
    for (let i = 0; i < n; i++) {
      const size = domains[i].size;
      if (size > 1 && size < pickSize) {
        pickSize = size;
        pick = i;
        if (size === 2) break;
      }
    }
    if (pick < 0) {
      // 所有格单值：形成完整铺排。
      const out: Record<string, string> = {};
      for (let i = 0; i < n; i++) out[cells[i].key] = domains[i].values().next().value as string;
      assignment = out;
      return true;
    }

    const mark = trail.length;
    const options = Array.from(domains[pick]);
    for (const cand of options) {
      if (aborted) break;
      if (!domains[pick].has(cand)) continue;
      stats.branchTrials += 1;
      stats.work += 1;
      if (stats.work > budget) {
        aborted = true;
        break;
      }
      record({ kind: 'branch', depth, cell: cells[pick].key, candidate: cand, domainSize: options.length });
      const branchMark = trail.length;
      setSingle(pick, cand);
      let ok = !aborted;
      if (ok) ok = propagate([pick]);
      if (ok && !aborted) {
        if (search(depth + 1)) return true;
      }
      undoTo(branchMark);
    }
    undoTo(mark);
    return false;
  };

  // ---- 根传播：先应用锁定与边界 ----
  let rootOk = true;
  let rootInvalidMessage = '';
  for (const [key, candId] of Object.entries(locks)) {
    const i = index.get(key);
    if (i === undefined) {
      rootOk = false;
      rootInvalidMessage = `锁定格 ${key} 不在区域内`;
      break;
    }
    if (!byId.has(candId)) {
      rootOk = false;
      rootInvalidMessage = `锁定格 ${key} 引用了候选池中不存在的候选 ${candId}`;
      break;
    }
    setSingle(i, candId);
  }

  if (rootOk) {
    rootOk = propagate(cells.map((c) => c.i));
  }

  if (!rootOk) {
    const message = rootInvalidMessage || lastConflict || '初始锁定额与边界互相冲突';
    const c = computeCounts();
    if (c.maxDomain > 0) recordInventoryRef(c, 0);
    return {
      status: 'unsatisfiable',
      assignment: null,
      draft: Object.keys(best.singles).length > 0 ? { ...best.singles } : null,
      domains: buildDomains(cells, domains, locks),
      message,
      exhaustive: true,
      budgetExhausted: false,
      stats: finalizeStats(cells, domains, stats, budget, started),
      trace,
      traceTruncated,
    };
  }

  snapshot(0);
  const found = search(0);

  if (found && assignment) {
    const assigned: Record<string, string> = assignment;
    return {
      status: 'solved',
      assignment: assigned,
      draft: { ...assigned },
      domains: buildDomains(cells, domains, locks),
      message: `解出完整铺排：${n} 格全部定格`,
      exhaustive: false,
      budgetExhausted: false,
      stats: finalizeStats(cells, domains, stats, budget, started),
      trace,
      traceTruncated,
    };
  }

  if (aborted) {
    const draft = Object.keys(best.singles).length > 0 ? { ...best.singles } : null;
    return {
      status: 'budget-exhausted',
      assignment: null,
      draft,
      domains: buildDomainSnapshots(cells, best.domains),
      message: `预算耗尽（work ${stats.work} > ${budget}）：保留当前草案（已定格 ${best.count}/${n}），未完成；不要写入正式层`,
      exhaustive: false,
      budgetExhausted: true,
      stats: finalizeStats(cells, domains, stats, budget, started),
      trace,
      traceTruncated,
    };
  }
  return {
    status: 'unsatisfiable',
    assignment: null,
    draft: Object.keys(best.singles).length > 0 ? { ...best.singles } : null,
    domains: buildDomains(cells, domains, locks),
    message: `已穷尽全部分支，无可行铺排${lastConflict ? `（最后冲突：${lastConflict}）` : ''}`,
    exhaustive: true,
    budgetExhausted: false,
    stats: finalizeStats(cells, domains, stats, budget, started),
    trace,
    traceTruncated,
  };
}

function emptyResult(status: DecorationSolveStatus, message: string, started: number): DecorationSolveResult {
  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
  return {
    status,
    assignment: null,
    draft: null,
    domains: [],
    message,
    exhaustive: status === 'unsatisfiable',
    budgetExhausted: false,
    stats: {
      cells: 0,
      branchTrials: 0,
      nodes: 0,
      removedItems: 0,
      conflicts: 0,
      maxDepth: 0,
      work: 0,
      budget: 0,
      remainingCandidates: 0,
      minDomain: 0,
      maxDomain: 0,
      elapsedMs: elapsed,
    },
    trace: [],
    traceTruncated: false,
  };
}

function buildDomains(
  cells: CellInfo[],
  domains: Set<string>[],
  locks: Record<string, string>,
): DecorationDomainSnapshot[] {
  return cells.map((c) => ({
    cell: c.key,
    x: c.x,
    y: c.y,
    assigned: locks[c.key] !== undefined && domains[c.i].has(locks[c.key]) ? locks[c.key] : domains[c.i].size === 1 ? (domains[c.i].values().next().value as string) : null,
    domain: Array.from(domains[c.i]),
  }));
}

function buildDomainSnapshots(cells: CellInfo[], doms: Record<string, string[]>): DecorationDomainSnapshot[] {
  return cells.map((c) => {
    const dom = doms[c.key] ?? [];
    return {
      cell: c.key,
      x: c.x,
      y: c.y,
      assigned: dom.length === 1 ? dom[0] : null,
      domain: dom,
    };
  });
}

function finalizeStats(
  cells: CellInfo[],
  domains: Set<string>[],
  stats: { branchTrials: number; nodes: number; removedItems: number; conflicts: number; maxDepth: number; work: number },
  budget: number,
  started: number,
): DecorationSolveStats {
  let remaining = 0;
  let minDomain = INF;
  let maxDomain = 0;
  for (const d of domains) {
    remaining += d.size;
    if (d.size < minDomain) minDomain = d.size;
    if (d.size > maxDomain) maxDomain = d.size;
  }
  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
  return {
    cells: cells.length,
    branchTrials: stats.branchTrials,
    nodes: stats.nodes,
    removedItems: stats.removedItems,
    conflicts: stats.conflicts,
    maxDepth: stats.maxDepth,
    work: stats.work,
    budget,
    remainingCandidates: remaining,
    minDomain: minDomain === INF ? 0 : minDomain,
    maxDomain,
    elapsedMs: elapsed,
  };
}

// ---------------------------------------------------------------------------
// 独立检查器：只看“实际铺排 + 候选定义 + 锁定 + 边界”，逐边重算，不依赖求解器的域。
// ---------------------------------------------------------------------------

export interface DecorationPairCheck {
  a: string;
  b: string;
  /** 关系：a 在 b 的左/上。 */
  relation: 'right-of' | 'below';
  sideA: EdgeSide;
  sideB: EdgeSide;
  labelA: string;
  labelB: string;
  ok: boolean;
}

export interface DecorationBoundaryCheck {
  cell: string;
  side: EdgeSide;
  label: string;
  required: string | null;
  ok: boolean;
}

export interface DecorationVerifyResult {
  ok: boolean;
  totalCells: number;
  assignedCells: number;
  missingCells: string[];
  extraCells: string[];
  unknownCandidates: string[];
  lockFailures: Array<{ cell: string; expected: string; actual: string | null }>;
  pairs: DecorationPairCheck[];
  boundaryChecks: DecorationBoundaryCheck[];
  conflicts: string[];
}

/**
 * 逐边独立验证。只有返回 ok=true 才能把预览一次性写入正式装饰层。
 * 缺失格、多余格、未知候选、锁定不符、边界不符、任意相邻相对边不同色都会使其失败。
 */
export function verifyDecorationAssignment(
  input: DecorationConstraintInput,
  assignment: Record<string, string>,
): DecorationVerifyResult {
  const { region, boundary, locks, candidates } = input;
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const totalCells = region.w * region.h;
  const missingCells: string[] = [];
  const extraCells: string[] = [];
  const unknownCandidates: string[] = [];
  const conflicts: string[] = [];
  const lockFailures: Array<{ cell: string; expected: string; actual: string | null }> = [];
  const pairs: DecorationPairCheck[] = [];
  const boundaryChecks: DecorationBoundaryCheck[] = [];

  const inRegion = new Set<string>();
  for (let y = region.y; y < region.y + region.h; y++) {
    for (let x = region.x; x < region.x + region.w; x++) inRegion.add(cellKey(x, y));
  }
  for (const key of Object.keys(assignment)) {
    if (!inRegion.has(key)) extraCells.push(key);
  }

  const assignedCount = { n: 0 };
  const validCell = (x: number, y: number): DecorationTileDef | null => {
    const key = cellKey(x, y);
    const cid = assignment[key];
    if (cid === undefined) {
      missingCells.push(key);
      return null;
    }
    assignedCount.n += 1;
    const cand = byId.get(cid);
    if (!cand) {
      unknownCandidates.push(`${key} -> ${cid}`);
      return null;
    }
    return cand;
  };

  // 1) 每格恰好一张、候选存在。
  for (let y = region.y; y < region.y + region.h; y++) {
    for (let x = region.x; x < region.x + region.w; x++) validCell(x, y);
  }

  // 2) 锁定格一致。
  for (const [key, expected] of Object.entries(locks)) {
    const actual = assignment[key] ?? null;
    if (actual !== expected) {
      lockFailures.push({ cell: key, expected, actual });
      conflicts.push(`锁定格 ${key} 要求 ${expected}，实际 ${actual ?? '空'}`);
    }
  }

  // 3) 边界（仅区域内格的外侧）。
  const checkBoundary = (key: string, side: EdgeSide, label: string): void => {
    const required = boundary[side];
    const ok = required === null || required === label;
    boundaryChecks.push({ cell: key, side, label, required, ok });
    if (!ok) conflicts.push(`格 ${key} 的${EDGE_SIDE_LABEL[side]}边界要求 ${required}，实际 ${label}`);
  };
  for (let y = region.y; y < region.y + region.h; y++) {
    for (let x = region.x; x < region.x + region.w; x++) {
      const key = cellKey(x, y);
      const cand = byId.get(assignment[key]);
      if (!cand) continue;
      if (x === region.x) checkBoundary(key, 'left', cand.edges.left);
      if (x === region.x + region.w - 1) checkBoundary(key, 'right', cand.edges.right);
      if (y === region.y) checkBoundary(key, 'top', cand.edges.top);
      if (y === region.y + region.h - 1) checkBoundary(key, 'bottom', cand.edges.bottom);
    }
  }

  // 4) 逐对相邻相对边。
  for (let y = region.y; y < region.y + region.h; y++) {
    for (let x = region.x; x < region.x + region.w; x++) {
      const key = cellKey(x, y);
      const cand = byId.get(assignment[key]);
      if (!cand) continue;
      // 右邻
      if (x + 1 < region.x + region.w) {
        const rightKey = cellKey(x + 1, y);
        const right = byId.get(assignment[rightKey]);
        if (right) {
          const ok = cand.edges.right === right.edges.left;
          pairs.push({
            a: key,
            b: rightKey,
            relation: 'right-of',
            sideA: 'right',
            sideB: 'left',
            labelA: cand.edges.right,
            labelB: right.edges.left,
            ok,
          });
          if (!ok) {
            conflicts.push(`相邻 ${key}.${EDGE_SIDE_LABEL.right}色 ${cand.edges.right} ≠ ${rightKey}.${EDGE_SIDE_LABEL.left}色 ${right.edges.left}`);
          }
        }
      }
      // 下邻
      if (y + 1 < region.y + region.h) {
        const downKey = cellKey(x, y + 1);
        const down = byId.get(assignment[downKey]);
        if (down) {
          const ok = cand.edges.bottom === down.edges.top;
          pairs.push({
            a: key,
            b: downKey,
            relation: 'below',
            sideA: 'bottom',
            sideB: 'top',
            labelA: cand.edges.bottom,
            labelB: down.edges.top,
            ok,
          });
          if (!ok) {
            conflicts.push(`相邻 ${key}.${EDGE_SIDE_LABEL.bottom}色 ${cand.edges.bottom} ≠ ${downKey}.${EDGE_SIDE_LABEL.top}色 ${down.edges.top}`);
          }
        }
      }
    }
  }

  const ok =
    missingCells.length === 0 &&
    extraCells.length === 0 &&
    unknownCandidates.length === 0 &&
    lockFailures.length === 0 &&
    conflicts.length === 0 &&
    pairs.every((p) => p.ok) &&
    boundaryChecks.every((b) => b.ok);

  return {
    ok,
    totalCells,
    assignedCells: assignedCount.n,
    missingCells,
    extraCells,
    unknownCandidates,
    lockFailures,
    pairs,
    boundaryChecks,
    conflicts,
  };
}

import { useMemo, useState } from 'react';
import { useStore } from '../editor/useStore';
import { Modal } from './Modal';
import { Icon } from './Icon';
import { TileThumb } from './TileThumb';
import {
  EDGE_SIDE_LABEL,
  EDGE_SIDES,
  type DecorationBoundary,
  type DecorationTraceEntry,
  type EdgeSide,
} from '../core/decorations';
import type { DecorationTileDef } from '../core/types';

const EDGE_KEYS: Array<keyof Pick<DecorationTileDef['edges'], 'top' | 'right' | 'bottom' | 'left'>> = [
  'top',
  'right',
  'bottom',
  'left',
];

/** 边色标签以单字符为主，用固定色板做色块。 */
function colorOf(label: string): string {
  const palette = ['#5b8cff', '#4cc38a', '#f5a623', '#ef6a6a', '#b48dff', '#3fc9d6', '#e8b34b', '#ff8fc8'];
  let h = 0;
  for (let i = 0; i < label.length; i++) h = (h * 31 + label.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}

function EdgeBadge({ side, label }: { side: EdgeSide; label: string }) {
  return (
    <span className="edge-badge" title={`${EDGE_SIDE_LABEL[side]} = ${label}`}>
      <span className="edge-side">{EDGE_SIDE_LABEL[side]}</span>
      <span className="edge-chip" style={{ background: colorOf(label) }}>{label}</span>
    </span>
  );
}

export function DecorationDialog() {
  const store = useStore();
  const ws = store.decoration;
  const draft = ws.draft;
  const registry = store.model?.data.decorations ?? [];
  const [showPairs, setShowPairs] = useState(true);

  const cols = store.atlas?.info.cols ?? 16;
  const activeTerrainName = store.model?.getTerrain(store.activeTerrainId)?.name ?? '—';

  const candidateById = useMemo(() => new Map(ws.candidates.map((c) => [c.id, c])), [ws.candidates]);

  const boundaryChecks = draft?.verify?.boundaryChecks ?? [];
  const pairs = draft?.verify?.pairs ?? [];
  const pairFailures = pairs.filter((p) => !p.ok);

  const statusColor = (() => {
    if (!draft) return 'var(--text-dim)';
    if (draft.state === 'stale') return 'var(--warn)';
    if (draft.solve.status === 'solved' && draft.applicable) return 'var(--ok)';
    if (draft.solve.status === 'solved') return 'var(--warn)';
    if (draft.solve.status === 'budget-exhausted') return 'var(--warn)';
    return 'var(--error)';
  })();

  const regionCells: Array<{ x: number; y: number; key: string }> = [];
  const safeW = Math.max(0, Math.min(64, Math.floor(ws.region.w)));
  const safeH = Math.max(0, Math.min(64, Math.floor(ws.region.h)));
  for (let y = ws.region.y; y < ws.region.y + safeH; y++) {
    for (let x = ws.region.x; x < ws.region.x + safeW; x++) {
      regionCells.push({ x, y, key: `${x},${y}` });
    }
  }

  const assignment = draft?.solve.assignment ?? draft?.solve.draft ?? null;
  const domainByCell = useMemo(() => {
    const m = new Map<string, { assigned: string | null; domain: string[] }>();
    for (const d of draft?.solve.domains ?? []) m.set(d.cell, { assigned: d.assigned, domain: d.domain });
    return m;
  }, [draft]);

  const setRegionField = (k: 'x' | 'y' | 'w' | 'h', raw: string) => {
    const v = Number(raw);
    if (!Number.isFinite(v)) return;
    const next = { ...ws.region, [k]: Math.round(v) };
    store.setDecorationRegion(next);
  };

  const setBoundaryField = (side: EdgeSide, raw: string) => {
    const next: DecorationBoundary = { ...ws.boundary, [side]: raw.trim() === '' ? null : raw.trim() };
    store.setDecorationBoundary(next);
  };

  const onCellClick = (key: string) => {
    const existing = ws.locks[key];
    if (existing) {
      store.setDecorationLock(key, null);
      return;
    }
    // 用“当前求解草稿里该格的候选（若有）”作为锁定候选；否则不锁。
    const dom = domainByCell.get(key);
    const pick = dom?.assigned ?? dom?.domain[0] ?? ws.candidates[0]?.id;
    if (pick) store.setDecorationLock(key, pick);
  };

  const cycleLock = (key: string, dir: 1 | -1) => {
    if (ws.candidates.length === 0) return;
    const idx = ws.candidates.findIndex((c) => c.id === ws.locks[key]);
    const next = ws.candidates[(idx + dir + ws.candidates.length) % ws.candidates.length];
    store.setDecorationLock(key, next.id);
  };

  const registryCandidates = registry.filter((d) => !ws.candidates.some((c) => c.id === d.id || (c.name === d.name && c.atlasIndex === d.atlasIndex)));

  return (
    <Modal
      title="装饰花墙生成（固定贴片装饰层 · 边色相邻约束）"
      onClose={() => store.setModal(null)}
      wide
      footer={
        <>
          <span style={{ marginRight: 'auto', fontSize: 11.5, color: 'var(--text-faint)' }}>
            区域 {ws.region.w}×{ws.region.h} · 候选 {ws.candidates.length} · 预算 {ws.budget}
            {draft ? ` · 状态 ${draft.state === 'stale' ? '预览已失效' : draft.solve.status}` : ' · 未求解'}
          </span>
          <button className="btn" onClick={() => store.discardDecorationDraft()}>清空草案</button>
          <button className="btn" onClick={() => void store.runDecorationSolve()}>求解并校验</button>
          <button
            className="btn ok"
            disabled={!store.canApplyDecoration()}
            title={store.canApplyDecoration() ? '一次性写入固定贴片装饰层' : '仅在完整解出且独立逐边检查通过后可应用'}
            onClick={() => store.applyDecorationGeneration()}
          >
            <Icon name="check" /> 一次应用
          </button>
        </>
      }
    >
      <div className="deco-layout">
        {/* 左列：候选池 */}
        <div className="deco-col">
          <div className="deco-section-head">
            <span>候选池（旋转/镜像不自动派生，姿态需独立列出）</span>
            <span className="deco-count">{ws.candidates.length}</span>
          </div>
          <div className="deco-cands">
            {ws.candidates.map((c) => {
              const idx = ws.candidates.indexOf(c);
              const usedInRegion = assignment ? Object.values(assignment).includes(c.id) : false;
              return (
                <div key={c.id} className={`deco-cand ${usedInRegion ? 'used' : ''}`}>
                  <TileThumb index={c.atlasIndex} size={34} />
                  <div className="deco-cand-main">
                    <div className="deco-cand-name">{c.name}</div>
                    <div className="deco-cand-id">
                      #{idx} · atlas #{c.atlasIndex}
                    </div>
                    <div className="deco-cand-edges">
                      {EDGE_KEYS.map((side) => (
                        <EdgeBadge key={side} side={side} label={c.edges[side]} />
                      ))}
                    </div>
                    <div className="deco-cand-edit">
                      <input
                        className="num-input tiny"
                        type="number"
                        min={0}
                        title="图集贴片索引"
                        value={c.atlasIndex}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isInteger(v) && v >= 0 && v < cols * (store.atlas?.info.rows ?? 1)) {
                            store.updateDecorationCandidate(c.id, { atlasIndex: v });
                          }
                        }}
                      />
                      {EDGE_KEYS.map((side) => (
                        <input
                          key={side}
                          className="edge-input"
                          maxLength={4}
                          title={`${EDGE_SIDE_LABEL[side]} 边色`}
                          value={c.edges[side]}
                          onChange={(e) => {
                            const v = e.target.value.trim();
                            if (v === '') return;
                            store.updateDecorationCandidate(c.id, { edges: { ...c.edges, [side]: v } });
                          }}
                        />
                      ))}
                      <button className="mini-btn" title="删除候选" onClick={() => store.removeDecorationCandidate(c.id)}>
                        <Icon name="trash" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {ws.candidates.length === 0 && <div className="inspect-empty">候选池为空，请从下方“图集贴片”或“装饰候选库”添加。</div>}
          </div>

          <AddCandidateByIndex cols={cols} />
          {registryCandidates.length > 0 && (
            <div className="deco-registry">
              <div className="deco-section-head"><span>装饰候选库（来自已应用工程）</span></div>
              {registryCandidates.slice(0, 12).map((c) => (
                <button
                  key={c.id}
                  className="btn tiny"
                  title="把该候选加入当前候选池"
                  onClick={() => store.addDecorationCandidate({ name: c.name, atlasIndex: c.atlasIndex, edges: c.edges })}
                >
                  <TileThumb index={c.atlasIndex} size={18} /> {c.name}
                </button>
              ))}
            </div>
          )}

          <div className="deco-presets">
            <button className="btn tiny" onClick={() => store.loadDemoDecorationCandidates()}>演示候选（2 外观×4 姿态）</button>
            <button className="btn tiny" onClick={() => store.loadTwoByTwoPreset()}>2×2 验收 A/B</button>
            <button className="btn tiny" onClick={() => store.loadStripPreset()}>长条+末端锁定</button>
          </div>
        </div>

        {/* 中列：区域 / 边界 / 预算 */}
        <div className="deco-col">
          <div className="deco-section-head"><span>区域与边界</span></div>
          <div className="form-row" style={{ gap: 6 }}>
            <label style={{ minWidth: 'auto' }}>X</label>
            <input className="num-input tiny" type="number" value={ws.region.x} onChange={(e) => setRegionField('x', e.target.value)} />
            <label style={{ minWidth: 'auto' }}>Y</label>
            <input className="num-input tiny" type="number" value={ws.region.y} onChange={(e) => setRegionField('y', e.target.value)} />
            <label style={{ minWidth: 'auto' }}>宽</label>
            <input className="num-input tiny" type="number" min={1} value={ws.region.w} onChange={(e) => setRegionField('w', e.target.value)} />
            <label style={{ minWidth: 'auto' }}>高</label>
            <input className="num-input tiny" type="number" min={1} value={ws.region.h} onChange={(e) => setRegionField('h', e.target.value)} />
          </div>
          <div className="deco-boundary">
            {EDGE_SIDES.map((side) => (
              <div className="deco-boundary-row" key={side}>
                <span className="deco-boundary-side">{EDGE_SIDE_LABEL[side]}边界</span>
                <input
                  className="edge-input"
                  maxLength={4}
                  placeholder="不限制"
                  value={ws.boundary[side] ?? ''}
                  onChange={(e) => setBoundaryField(side, e.target.value)}
                  title="留空=不限制；填边色=该侧贴片边色必须等于它"
                />
                {ws.boundary[side] !== null && (
                  <span className="edge-chip" style={{ background: colorOf(ws.boundary[side] as string) }}>{ws.boundary[side]}</span>
                )}
              </div>
            ))}
          </div>
          <div className="form-row" style={{ gap: 6, marginTop: 8 }}>
            <label style={{ minWidth: 'auto' }}>预算</label>
            <input
              className="num-input tiny"
              type="number"
              min={1}
              value={ws.budget}
              onChange={(e) => store.setDecorationBudget(Number(e.target.value))}
            />
            <button className="btn tiny" onClick={() => store.clearDecorationLocks()}>清空锁定</button>
          </div>

          <div className="deco-section-head" style={{ marginTop: 10 }}>
            <span>区域内格（点击锁定/解锁，右键循环候选）</span>
          </div>
          <div
            className="deco-grid"
            style={{ gridTemplateColumns: `repeat(${Math.max(1, safeW)}, 30px)` }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {regionCells.map((cell) => {
              const locked = ws.locks[cell.key];
              const dom = domainByCell.get(cell.key);
              const assignedId = locked ?? dom?.assigned ?? null;
              const cand = assignedId ? candidateById.get(assignedId) : undefined;
              return (
                <button
                  key={cell.key}
                  className={`deco-cell ${locked ? 'locked' : ''} ${dom && dom.domain.length > 1 ? 'multi' : ''}`}
                  title={`(${cell.x},${cell.y}) ${cand ? cand.name : '未定'}${dom ? ` · 域 ${dom.domain.length}` : ''}`}
                  onClick={() => onCellClick(cell.key)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    cycleLock(cell.key, 1);
                  }}
                >
                  {cand ? (
                    <span className="deco-cell-label" style={{ borderColor: colorOf(cand.edges.top) }}>
                      {cand.id.length > 3 ? cand.id.slice(0, 3) : cand.id}
                    </span>
                  ) : (
                    <span className="deco-cell-label dim">{dom ? dom.domain.length : '·'}</span>
                  )}
                </button>
              );
            })}
          </div>
          <p className="atlas-hint">
            锁定=把该格候选域收成单值；求解后仍非单值的格显示候选数。地图坐标可为负；区域越界也会按坐标计算。
          </p>

          <div className="deco-status" style={{ borderColor: statusColor }}>
            <div className="deco-status-title" style={{ color: statusColor }}>
              {draft
                ? draft.state === 'stale'
                  ? '预览已失效（候选/边界/锁定或预算已变化）'
                  : `求解结果：${draft.solve.status}`
                : '尚未求解'}
            </div>
            {draft && <div className="deco-status-msg">{draft.message}</div>}
            {draft?.solve.status === 'budget-exhausted' && (
              <div className="deco-status-warn">预算不足：仅保留草案与未完成部分，绝不写入正式层。</div>
            )}
            {draft?.solve.status === 'unsatisfiable' && draft.solve.exhaustive && (
              <div className="deco-status-warn">已穷尽搜索判定无解（不是“还没找到”）。</div>
            )}
          </div>
        </div>

        {/* 右列：统计 / 追踪 / 逐边检查 */}
        <div className="deco-col wide">
          <div className="deco-section-head"><span>搜索统计（分支 / 传播删项 / 候选存量）</span></div>
          {draft ? (
            <div className="deco-stats">
              <Stat label="分支尝试" value={draft.solve.stats.branchTrials} />
              <Stat label="传播删项" value={draft.solve.stats.removedItems} />
              <Stat label="冲突/空域" value={draft.solve.stats.conflicts} />
              <Stat label="搜索节点" value={draft.solve.stats.nodes} />
              <Stat label="最大深度" value={draft.solve.stats.maxDepth} />
              <Stat label="剩余候选" value={draft.solve.stats.remainingCandidates} />
              <Stat label="每格域 min/max" value={`${draft.solve.stats.minDomain}/${draft.solve.stats.maxDomain}`} />
              <Stat label="工作量/预算" value={`${draft.solve.stats.work}/${draft.solve.stats.budget}`} />
            </div>
          ) : (
            <p className="atlas-hint">点击「求解并校验」查看分支、传播删项与候选存量。</p>
          )}

          <div className="deco-section-head" style={{ marginTop: 8 }}>
            <span>追踪日志{draft?.solve.traceTruncated ? '（已截断）' : ''}</span>
          </div>
          <div className="deco-trace">
            {(draft?.solve.trace ?? []).length === 0 && <div className="inspect-empty">无日志。</div>}
            {(draft?.solve.trace ?? []).map((t) => (
              <TraceRow key={t.seq} t={t} candidateName={(id) => candidateById.get(id)?.name ?? id} />
            ))}
          </div>

          <div className="deco-section-head" style={{ marginTop: 8 }}>
            <span>逐边独立检查（{pairs.length} 对相邻边 · {boundaryChecks.length} 条边界）</span>
            <button className="mini-btn" title="折叠/展开" onClick={() => setShowPairs((v) => !v)}>
              {showPairs ? '−' : '+'}
            </button>
          </div>
          {draft?.verify ? (
            <>
              <div className={`deco-verify ${draft.verify.ok ? 'ok' : 'bad'}`}>
                {draft.verify.ok
                  ? `逐边检查通过：${pairs.length} 对相邻 + ${boundaryChecks.length} 条边界全部同色，${draft.verify.assignedCells}/${draft.verify.totalCells} 格齐全`
                  : `逐边检查未通过：${pairFailures.length} 对失配，缺失 ${draft.verify.missingCells.length} 格`}
              </div>
              {showPairs && (
                <div className="deco-pairs">
                  {pairs.map((p, i) => (
                    <div key={i} className={`deco-pair ${p.ok ? '' : 'bad'}`}>
                      <span className="mono">{p.a}</span>
                      <span className="edge-chip" style={{ background: colorOf(p.labelA) }}>{p.labelA}</span>
                      <span className="pair-via">{p.relation === 'right-of' ? '右→左' : '下→上'}</span>
                      <span className="edge-chip" style={{ background: colorOf(p.labelB) }}>{p.labelB}</span>
                      <span className="mono">{p.b}</span>
                      <span className={p.ok ? 'pair-ok' : 'pair-bad'}>{p.ok ? '✓' : '✗'}</span>
                    </div>
                  ))}
                  {boundaryChecks.map((b, i) => (
                    <div key={`b${i}`} className={`deco-pair ${b.ok ? '' : 'bad'}`}>
                      <span className="mono">{b.cell}</span>
                      <span className="edge-badge"><span className="edge-side">{EDGE_SIDE_LABEL[b.side]}边界</span></span>
                      <span className="edge-chip" style={{ background: colorOf(b.label) }}>{b.label}</span>
                      {b.required !== null && <span className="pair-via">应为 {b.required}</span>}
                      <span className={b.ok ? 'pair-ok' : 'pair-bad'}>{b.ok ? '✓' : '✗'}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <p className="atlas-hint">只有完整解出后才生成逐边检查表；检查从实际铺排逐边重算，不依赖求解器内部状态。</p>
          )}
          <p className="atlas-hint" style={{ marginTop: 8 }}>
            父任务地形层仍按 16 掩码映射工作，本装饰层用固定贴片索引，两者互不冒充。当前活动地形：{activeTerrainName}。
          </p>
        </div>
      </div>
    </Modal>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="deco-stat">
      <div className="deco-stat-label">{label}</div>
      <div className="deco-stat-value">{value}</div>
    </div>
  );
}

function TraceRow({ t, candidateName }: { t: DecorationTraceEntry; candidateName: (id: string) => string }) {
  if (t.kind === 'branch') {
    return (
      <div className="trace-row branch">
        <span className="trace-kind">分支</span>
        <span className="mono">d{t.depth}</span>
        <span className="mono">{t.cell}</span>
        <span>试 {candidateName(t.candidate)}（域 {t.domainSize}）</span>
      </div>
    );
  }
  if (t.kind === 'propagate') {
    return (
      <div className="trace-row propagate">
        <span className="trace-kind">传播</span>
        <span className="mono">d{t.depth}</span>
        <span className="mono">{t.cell}</span>
        <span>{t.note}，剩 {t.remaining}</span>
      </div>
    );
  }
  if (t.kind === 'conflict') {
    return (
      <div className="trace-row conflict">
        <span className="trace-kind">冲突</span>
        <span className="mono">d{t.depth}</span>
        <span>{t.note}</span>
      </div>
    );
  }
  return (
    <div className="trace-row inventory">
      <span className="trace-kind">存量</span>
      <span className="mono">d{t.depth}</span>
      <span>已定 {t.assigned} · 候选总存量 {t.totalRemaining} · 域 {t.minDomain}..{t.maxDomain}</span>
    </div>
  );
}

/** 直接按图集索引添加候选（同边不同外观的快速录入）。 */
function AddCandidateByIndex({ cols }: { cols: number }) {
  const store = useStore();
  const [atlasIndex, setAtlasIndex] = useState(0);
  const [edges, setEdges] = useState({ top: 'A', right: 'L', bottom: 'A', left: 'L' });
  const [name, setName] = useState('');
  const rows = store.atlas?.info.rows ?? 1;
  const valid = Number.isInteger(atlasIndex) && atlasIndex >= 0 && atlasIndex < cols * rows;
  return (
    <div className="deco-add">
      <div className="deco-section-head"><span>按图集贴片新增候选</span></div>
      <div className="deco-add-row">
        <TileThumb index={valid ? atlasIndex : 0} size={28} />
        <input
          className="num-input tiny"
          type="number"
          min={0}
          value={atlasIndex}
          title="图集索引"
          onChange={(e) => setAtlasIndex(Number(e.target.value))}
        />
        {EDGE_KEYS.map((side) => (
          <input
            key={side}
            className="edge-input"
            maxLength={4}
            title={`${EDGE_SIDE_LABEL[side]} 边色`}
            value={edges[side]}
            onChange={(e) => setEdges((v) => ({ ...v, [side]: e.target.value }))}
          />
        ))}
        <input
          className="text-input tiny"
          placeholder="名称（可选）"
          value={name}
          onChange={(e) => setName(e.target.value)}
          style={{ minWidth: 70 }}
        />
        <button
          className="mini-btn"
          title="加入候选池"
          disabled={!valid || Object.values(edges).some((v) => v.trim() === '')}
          onClick={() => {
            store.addDecorationCandidate({
              name: name.trim() || `候选@${atlasIndex}`,
              atlasIndex,
              edges: { ...edges },
            });
            setName('');
          }}
        >
          <Icon name="plus" />
        </button>
      </div>
      <p className="atlas-hint">每张图集贴片只对应一种姿态；要做旋转/镜像请另占一张图集贴片并单独添加。</p>
    </div>
  );
}

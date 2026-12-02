import { useStore } from '../editor/useStore';
import { TileThumb } from './TileThumb';
import { DIRECTIONS, describeMask } from '../core/masks';

/** 选中格检查器：地形身份、邻接掩码位、真实图集索引（全部为派生值，实时计算）。 */
export function InspectorPanel() {
  const store = useStore();
  const info = store.inspectSelected();
  const layer = info ? store.model?.getLayer(info.ref.layerId) : null;

  return (
    <section className="section">
      <div className="section-head">
        <span>单元格检查器</span>
        {info && (
          <button
            className="mini-btn"
            title="把该格居中到视口"
            onClick={() => store.centerOnCell(info.ref.x, info.ref.y)}
          >
            ⊕
          </button>
        )}
      </div>
      <div className="section-body">
        {!info || !layer ? (
          <div className="inspect-empty">
            选择「检查」工具（快捷键 <code style={codeStyle}>V</code>）后点击画布中的任意格，
            可查看该格所在图层、地形身份、四邻掩码与<strong>真实图集索引</strong>。
            <br /><br />
            提示：掩码只统计<strong>同一图层</strong>内<strong>相同地形身份</strong>的四邻；
            空格与异质地形不连，跨图层不算邻居。固定贴片装饰层则显示候选与四条边色。
          </div>
        ) : info.terrainId === null ? (
          <div className="inspect-empty">
            格 <strong style={{ color: 'var(--text)' }}>({info.ref.x}, {info.ref.y})</strong>
            <br />
            图层「{layer.name}」在该格为空。
            <br />
            点击有地形/装饰的格可查看详情。
          </div>
        ) : info.kind === 'decoration' ? (
          <>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 10 }}>
              {info.atlasIndex !== null && <TileThumb index={info.atlasIndex} size={56} className="inspect-tile" />}
              <div>
                <div style={{ fontWeight: 700, fontSize: 13.5 }}>{info.terrainName ?? info.terrainId}</div>
                <div style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--text-faint)' }}>
                  候选 id: {info.terrainId}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 3 }}>
                  图层：{layer.name}（固定贴片装饰层）
                </div>
                <div style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--text-dim)' }}>
                  坐标：({info.ref.x}, {info.ref.y}) · 图集 #{info.atlasIndex}
                </div>
              </div>
            </div>
            {info.decorationEdges && (
              <div className="inspect-grid">
                <span className="k">上边色</span><span className="v">{info.decorationEdges.top}</span>
                <span className="k">右边色</span><span className="v">{info.decorationEdges.right}</span>
                <span className="k">下边色</span><span className="v">{info.decorationEdges.bottom}</span>
                <span className="k">左边色</span><span className="v">{info.decorationEdges.left}</span>
                <span className="k">贴片来源</span>
                <span className="v" style={{ color: 'var(--ok)' }}>候选定义固定索引（非掩码）</span>
              </div>
            )}
            <p className="atlas-hint" style={{ marginTop: 8 }}>
              装饰层的贴片索引直接来自候选定义，不参与 16 掩码映射；相邻正确性由生成器的边色约束保证。
              地形层的接头规则不受影响。
            </p>
          </>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 10 }}>
              {info.atlasIndex !== null && <TileThumb index={info.atlasIndex} size={56} className="inspect-tile" />}
              <div>
                <div style={{ fontWeight: 700, fontSize: 13.5 }}>{info.terrainName}</div>
                <div style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--text-faint)' }}>
                  id: {info.terrainId}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 3 }}>
                  图层：{layer.name}
                </div>
                <div style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--text-dim)' }}>
                  坐标：({info.ref.x}, {info.ref.y})
                </div>
              </div>
            </div>

            <div className="mask-diagram" aria-label="四邻掩码示意图">
              <span />
              <span className={`mask-cell ${info.mask! & 1 ? 'on' : ''}`} title="上 = 1">↑1</span>
              <span />
              <span className={`mask-cell ${info.mask! & 8 ? 'on' : ''}`} title="左 = 8">←8</span>
              <span className="mask-cell center">格</span>
              <span className={`mask-cell ${info.mask! & 2 ? 'on' : ''}`} title="右 = 2">2→</span>
              <span />
              <span className={`mask-cell ${info.mask! & 4 ? 'on' : ''}`} title="下 = 4">↓4</span>
              <span />
            </div>

            <div className="inspect-grid">
              <span className="k">邻接掩码</span>
              <span className="v">
                {info.mask}（{describeMask(info.mask!)}）
              </span>
              <span className="k">连接方向</span>
              <span className="v">
                {DIRECTIONS.filter((d) => info.mask! & d.bit)
                  .map((d) => `${d.label}·${d.bit}`)
                  .join('、') || '无（孤立贴片）'}
              </span>
              <span className="k">图集索引</span>
              <span className="v">
                #{info.atlasIndex} / 共 {store.atlas ? store.atlas.info.cols * store.atlas.info.rows : '?'}
              </span>
              <span className="k">图集格位</span>
              <span className="v">
                列 {info.col} · 行 {info.row}（行优先）
              </span>
              <span className="k">映射来源</span>
              <span className="v" style={{ color: 'var(--ok)' }}>
                terrains[{info.terrainId}].mapping[{info.mask}]
              </span>
            </div>
            <p className="atlas-hint" style={{ marginTop: 8 }}>
              图集索引是按当前映射表实时派生的；工程 JSON 只保存地形身份与映射，不保存这个接头索引。
            </p>
          </>
        )}
      </div>
    </section>
  );
}

const codeStyle: React.CSSProperties = {
  fontFamily: 'var(--mono)',
  background: 'rgba(0,0,0,.35)',
  padding: '1px 5px',
  borderRadius: 4,
  fontSize: 11,
  color: '#ffd98a',
};

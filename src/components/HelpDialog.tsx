import { useStore } from '../editor/useStore';
import { Modal } from './Modal';

export function HelpDialog() {
  const store = useStore();
  return (
    <Modal title="使用说明与本题验证步骤" onClose={() => store.setModal(null)} wide>
      <div className="help">
        <h3>快速上手</h3>
        <ol>
          <li>顶栏选择工具：<code>V</code> 检查 / <code>B</code> 地形笔 / <code>R</code> 矩形填充 / <code>E</code> 擦除 / <code>I</code> 拾取 / <code>H</code> 平移。</li>
          <li>在左侧「地形与 16 项映射」选择地形；点击 16 个掩码槽之一，再点下方图集贴片即可修改该掩码对应的真实图集索引。</li>
          <li>左键在画布绘制；拖拽笔划整条合并为一次撤销（<code>Ctrl+Z</code>，重做 <code>Ctrl+Shift+Z</code>）。</li>
          <li>右键 / 中键 / 按住空格拖拽平移；滚轮以光标为锚缩放；「适应」按钮或 <code>F</code> 回到全图。</li>
          <li>右侧检查器点击任意格查看地形、邻接掩码位与真实图集索引；统计面板实时显示贴片绘制量、块重建与保留像素。</li>
          <li>「保存」写入 IndexedDB（图集随工程保存）；「导出JSON」得到可再导入的工程文件；「导出PNG」按指定格矩形导出并逐格核对。</li>
        </ol>

        <h3>接头规则（题目硬性约定）</h3>
        <p>
          每个单元只保存<strong>地形身份</strong>。同一图层内，上方同类=1、右=2、下=4、左=8，
          求和得到 0..15 掩码，作为该地形完整 16 项映射的下标取贴片。空格或相邻为不同地形不连；
          另一图层的同类格<strong>不参与</strong>邻居计算。擦除一格后，其四邻掩码立即重算，
          相邻贴片会换成封头/拐角，不会保留指向空格的路口。
        </p>

        <h3>装饰花墙生成（固定贴片装饰层）</h3>
        <p>
          顶栏「装饰花墙」打开生成器。每张候选是<strong>一张固定贴片 + 上/右/下/左四个边色标签</strong>；
          旋转与镜像<strong>不会自动允许</strong>，要用的姿态需作为独立候选列出。区域内每格恰选一张，
          相邻相对边必须同色；四侧边界可指定边色或不限制，部分格可锁定。
          求解采用“全格候选域 + 沿边传播删项 + 可回退分支”，右侧列出分支尝试、传播删项与候选存量；
          只有求解成功且<strong>独立逐边检查</strong>通过才能「一次应用」，写入的是一张独立的
          <strong>固定贴片装饰层</strong>（不参与 16 掩码映射，地形笔仍按原规则工作）。
          预算不足或未穷尽时只保留草案、不写入正式层；应用后整次生成可用 <code>Ctrl+Z</code> 撤销。
        </p>
        <div className="verify-step">
          <strong>装饰验证：</strong>「2×2 验收 A/B」→ 左上锁 A → 求解应得 AB / BA；
          再锁右上 A → 求解应报无解并指出冲突；「长条+末端锁定」→ 求解可见末端约束沿边传播到最后才失败。
          改候选/边界/锁定后预览立即失效；导入导出或刷新后候选边色与每格候选身份完整恢复。
        </div>

        <h3>建议的手工验证路径（与内置自检/Node 测试一一对应）</h3>
        <div className="verify-step">
          <strong>① 负坐标：</strong>载入「跨块验证工程」，缩小后平移到左上角，草地基底延伸到
          <code> x=-48, y=-36</code>；在 <code>(-1,-1)</code> 附近用地形笔绘制，检查器显示坐标为负且掩码正确
          （逆变换用 <code>Math.floor</code>，不会把 -0.2 落到 0 格）。
        </div>
        <div className="verify-step">
          <strong>② 跨层同类不接：</strong>图层面板显示「跨层同类验证（默认隐藏）」层。
          该层在 <code>(16,0)/(17,0)/(16,-1)</code> 有三格泥路，与主干道同坐标重叠；
          用检查器分别查看两层同一格的掩码：道路层为十字/直连，验证层只在自身三格内求接头。
        </div>
        <div className="verify-step">
          <strong>③ 画完再换映射：</strong>选中「泥土路」，把掩码 <code>2</code>（仅右连）槽的映射改指向任意其他图集格
          （或点选图集里另一贴片）；所有对应贴片即时更换，格数据与撤销栈不变。可在统计中看到引用块重建数。
        </div>
        <div className="verify-step">
          <strong>④ 跨块拐弯与边界擦除：</strong>演示工程的 <code>(16,16)</code> 是跨块角点
          （自身块 <code>@1,1</code>，左邻在 <code>@0,1</code>，上邻在 <code>@1,0</code>）；
          边界格 <code>(0,16)</code> 原为水平直连（掩码 10）。用擦除工具点掉它，
          检查器看左邻 <code>(-1,16)</code> 掩码变为 8（只剩左）、右邻 <code>(1,16)</code> 变为 2（只剩右）；
          平移经过该区域，旧块不会盖回新接头（自检含像素级断言）。
        </div>
        <div className="verify-step">
          <strong>⑤ 撤销整条笔划：</strong>用地形笔拖一条穿过多个块的长线，一次 <code>Ctrl+Z</code> 全部恢复；
          撤销恢复的是地形身份，接头随之重算。
        </div>
        <div className="verify-step">
          <strong>⑥ 关闭后重开：</strong>点「保存」命名工程（或直接等待自动保存），刷新/关闭重开页面，
          应用自动恢复自动保存工程；也可在「工程」对话框打开命名记录或导入导出的 JSON。
        </div>
        <div className="verify-step">
          <strong>⑦ 性能对照：</strong>在大片已绘区域反复平移：分块模式下「累计贴片绘制」几乎不增长、
          「累计保留像素」持续增加；切到「逐格直绘」后每帧「本帧贴片绘制」等于可见格数。
          做一次跨块边缘编辑，观察「本帧块重建」只命中相关块（含邻块）。
        </div>

        <h3>自动化验证</h3>
        <p>
          工程内 <code>npm test</code> 使用 Node 22 + tsx 运行 12 组核心场景与附加断言
          （负坐标、位权掩码、异质/跨层不接、批量集合、整笔划撤销重做、跨块脏键、
          引用块失效、换映射派生、JSON 往返与非法文件拒绝、内存存储、演示工程边界擦除）。
          应用内「自检」面板额外执行真实 Canvas 导出逐格核对、分块缓存像素级陈旧性检查与 IndexedDB 往返。
          构建验证：<code>npm run build</code>（tsc 严格类型检查 + Vite 打包）。
        </p>
      </div>
    </Modal>
  );
}

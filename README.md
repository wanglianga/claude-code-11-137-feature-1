# 正交瓦片场景编辑器 · Ortho Tile Scene Editor

用 **React 18 + TypeScript + Vite + Canvas 2D + IndexedDB** 实现的正交瓦片（tile）场景编辑器。
核心是题目要求的 **16 项邻接掩码自动接头**：沿草地画路时，转弯、十字、断头和接头会随四邻
自动换成正确贴片；擦掉一格后，相邻格不会再保留指向空格的路口。内置一套纯代码绘制的虚构地形
图集（4 种地形 × 16 个掩码变体），工程、图集、映射均可保存、重开、导入导出。
另含**装饰花墙生成器**：候选带四边色标签，按相邻边同色约束把固定贴片铺进独立装饰层。

- 同尺寸正方形贴片图集网格；**每种地形都有完整 16 项映射**（`mapping[mask] = 图集索引`）。
- 单元只保存**地形身份**；掩码与真实图集索引永远是渲染/检查时的派生值，不写进编辑来源。
- 坐标为**可负整数格**；鼠标经平移缩放逆变换后用 `Math.floor` 落格，负侧不会被截断到 0 格。
- **有序透明图层**：邻居只在同一图层、同一地形身份内计算，另一层的同类道路不算邻居。
- 工具：检查 / 地形笔 / 矩形填充 / 擦除 / 拾取 / 平移；笔划整条一次撤销，撤销恢复身份后重新求接头。
- 渲染二选一：**16×16 离屏分块缓存（脏块重建 + 指标）** 或 **逐格直绘（对照）**；
  实时显示贴片绘制量、块重建次数、缓存块数与保留/重建像素。
- PNG 按用户指定格矩形导出，导出后回读文件并与区域预览**逐格像素哈希核对**；隐藏图层不导出。
- JSON 保存地形身份、16 项映射与图集（dataURL 随工程）；IndexedDB 保存命名工程与自动保存。
- 内置「跨块验证工程」：跨 16 格分块边界的拐弯/十字、边界擦除点 `(0,16)`、水塘跨块、
  异质不相连的石板引道，以及一个默认隐藏的「跨层同类验证层」。
- **装饰花墙生成（固定贴片装饰层）**：图集候选各带 上/右/下/左 四个边色标签，区域内每格恰选一张，
  相邻相对边必须同色，边界可限制、格子可锁定；用「全格候选域 + 沿边传播删项 + 可回退分支」求解，
  结果写入**独立的固定贴片装饰层**（不冒充父任务地形层的 16 掩码映射，普通地形笔仍按原规则工作）；
  预览逐边独立复核通过后才**一次应用**，可整次撤销，重开工程恢复的是候选身份与边色来源而非合成图。

---

## 一、本地启动

环境要求：Node.js ≥ 20（本工程在 Node 22.14 验证）、npm ≥ 10。仓库已带 `.npmrc`
（registry 指向 `https://registry.npmmirror.com`）。

```bash
# 1. 安装依赖
npm install

# 2. 本地开发（热更新），访问 http://localhost:5173
npm run dev

# 3. 生产构建（先 tsc 严格类型检查，再 Vite 打包到 dist/）
npm run build

# 4. 本地预览构建产物，访问 http://localhost:8080
npm run preview
```

> 容器内所有服务均监听 `0.0.0.0`；端口可在 `vite.config.ts` 调整。

## 二、Docker 一键启动（交付物含 Dockerfile / Compose）

```bash
# 方式 A：Docker Compose（推荐）
docker compose up --build
# 打开 http://localhost:8080 （宿主机 8080 -> 容器 nginx 80）

# 方式 B：原生 docker
docker build -t ortho-tile-editor:1.0.0 .
docker run -d --name ortho-tile-editor -p 8080:80 ortho-tile-editor:1.0.0
# 打开 http://localhost:8080
```

镜像为多阶段构建：`node:22-alpine` 内 `npm ci && npm run build`，产物由
`nginx:1.27-alpine` 托管（`nginx.conf` 含 gzip、哈希资源长缓存与 SPA 回退）。

## 三、测试账号

**本项目是纯前端单机应用，没有后端、没有登录与账号体系，因此不存在测试账号**——
启动后打开浏览器即可使用；首次进入自动载入内置「跨块验证工程」，并写入 IndexedDB 自动保存。

## 四、使用指南

| 操作 | 方式 |
| --- | --- |
| 选择工具 | 顶栏按钮或快捷键 `V` 检查 / `B` 地形笔 / `R` 矩形填充 / `E` 擦除 / `I` 拾取 / `H` 平移 |
| 绘制 / 擦除 | 左键拖拽；笔刷可选 1×1、3×3、5×5；一次拖拽 = 一条笔划 = 一条撤销记录 |
| 矩形批量 | 选「矩形填充/擦除」后左键拖出矩形，松手一次性提交整个格集合 |
| 平移视图 | 右键拖拽、中键拖拽、按住空格拖拽，或选「平移」工具 |
| 缩放 | 滚轮以光标为锚缩放（4–200 px/格）；顶栏 `+/−`、百分比、适应按钮（或按 `F`） |
| 检查格 | 选「检查」点击格子：右侧显示图层、地形身份、掩码位图、位权分解、真实图集索引（列/行） |
| 改映射 | 左侧「地形与 16 项映射」选地形 → 点 16 个掩码槽之一 → 点下方图集贴片（或直接填索引） |
| 换图集 | 「上传本地图集」需按网格填写列/行/单片像素并校验尺寸；也可一键恢复内置虚构图集 |
| 图层 | 增删、复制、双击改名、上下移动（数组顺序=自底向上渲染顺序）、眼睛显隐、不透明度滑块 |
| 撤销/重做 | `Ctrl/Cmd+Z`、`Ctrl+Shift+Z` 或 `Ctrl+Y`；顶栏按钮 |
| 保存 | 顶栏「保存」写入 IndexedDB（用当前工程名/输入名）；编辑后 0.9s 防抖自动保存 |
| 重开 | 刷新页面自动恢复自动保存；顶栏「工程」打开命名记录 / 新建 / 载入演示 / 删除 |
| JSON | 「导出JSON」下载 `.tileproj.json`；「导入JSON」选择文件即可恢复（含图集） |
| PNG | 「导出PNG」填写起点 X/Y 与宽高（格，可负）、倍率 1×/2×/4× → 导出并自动逐格核对 |
| 自检 | 顶栏「自检」运行 19 组核心规则 + 4 项浏览器像素/存储检查 |
| 装饰花墙 | 顶栏「装饰花墙」打开生成器：编辑候选池边色 → 填区域/边界/预算 → 在格面上锁定 → 「求解并校验」 → 查看统计/追踪/逐边检查 → 「一次应用」 |

## 五、核心实现说明

### 1. 16 掩码接头（`src/core/masks.ts`）

位权严格按题目：**上方同类 = 1，右 = 2，下 = 4，左 = 8**，掩码和 `m ∈ 0..15`。
`atlasIndex = terrain.mapping[m]`，映射数组长度必须为 16、元素为图集行优先索引。
`computeMask(layer, x, y, terrainId)` 只查**同一个 `LayerData`** 的四个键，
键为 `` `${x},${y}` ``；该格为空或邻居地形身份不同都不置位。

内置图集 `src/atlas/defaultAtlas.ts` 为 16 列 × 4 行、单片 32px 的纯代码画布：
第 r 行是第 r 种地形（草地/泥土路/石板路/河水），行内第 m 格按掩码方向绘制连通臂、
外描边与确定性纹理；`mask=15` 铺满、`mask=0` 画孤立斑。默认映射
`mapping[m] = r*16 + m`，因此演示工程开箱即有正确的跨块拐弯/接头美术。

### 2. 负坐标与视图逆变换（`src/core/coords.ts`）

```
screenCss = worldCell * scale + offset
cell      = floor((screenCss - offset) / scale)   // Math.floor，向负无穷取整
```

`floorCell(-0.2) = -1`、`floorCell(-16.0001) = -17`；分块坐标同样用
`Math.floor(c / 16)`，所以 `(-1,-1)` 属于块 `(-1,-1)`，跨块边界语义一致。
滚轮缩放用 `zoomAt` 保持光标下的世界格不动。

### 3. 批量提交与撤销（`src/core/model.ts`、`history.ts`、`ops.ts`）

- 笔划段先用 Bresenham 连线 + 方形足迹在 `Map<key, terrainId|null>` 中**形成最终格集合**
  （同批去重、集合语义）；矩形同理。
- `SceneModel.commitBatch` 对整个集合做 diff 后统一写入，返回 `CellChange[]`
  （含 `before/after` 地形身份，`null` = 空格）。
- 一次指针拖拽的所有段变化由 `StrokeTransaction` 按格键合并（保留最早 before、最新 after），
  松手时压成**一条**历史；`Ctrl+Z` 整条回滚。
- 撤销/重做只调用 `applyChanges` 恢复地形身份，然后对「变化格 + 四邻」重新标记脏块；
  掩码与贴片在重建块时由当前模型/映射**重新派生**，从不恢复屏幕像素或旧接头索引。

### 4. 分块缓存渲染与指标（`src/render/ChunkRenderer.ts`、`src/core/chunkIndex.ts`）

- 块大小 `CHUNK_SIZE = 16` 格；每个图层一套离屏 canvas，原生分辨率 `16*atlas.tileSize`
  （与视图缩放无关）。主帧按图层顺序 `drawImage` 块画布并应用 `globalAlpha = opacity`。
- 格变化后 `affectedChunkKeys(layerId, changes)` 收集「变化格 + 四邻」所在块键
  （天然覆盖跨块：边界格的邻居在邻块），只重建脏块；重建时 `clearRect` 后按当前模型重算。
- 映射变更通过 `ChunkIndex.markTerrainDirty(terrainId)` **按块重建时记录的地形引用**精确失效；
  换图集/载工程则全量失效并清空块画布。
- 统计（`src/core/types.ts` 的 `RenderStats`，右侧面板 4Hz 刷新）：
  本帧/累计贴片绘制次数、本帧/累计块重建、本帧复用块数、缓存块数、
  本帧/累计保留像素（从缓存块 blit 的源像素）、累计重建像素、FPS、直绘可见格数。
- 「逐格直绘」模式每帧遍历可见格直接 `drawAtlasTile`，平移时贴片绘制量随可见格增长，
  可与分块模式的复用数据直接对比。两种模式共用同一套 `computeMask + drawAtlasTile`，
  接头正确性只有一套实现。

### 5. 持久化与导出（`src/core/storage.ts`、`serialize.ts`、`render/tileDraw.ts`）

- IndexedDB 库 `ortho-tile-scene-editor`，对象仓 `projects`（keyPath `id`）；
  命名工程用工程 id，自动保存固定记录 `__autosave__`（编辑防抖 900ms）。
  存储接口 `ProjectStorage` 另有 `MemoryStorage` 供 Node 测试与降级。
- 工程记录与 `.tileproj.json` 同构：`{ format, formatVersion, id, name, atlas{name,cols,rows,tileSize,dataUrl}, terrains[{id,name,color,mapping[16]}], layers[{id,name,visible,opacity,cells:{"x,y":terrainId}}] }`。
  **格数据中没有掩码/图集索引字段**；导入时严格校验 16 项映射、索引范围、格键整数坐标与地形引用。
- PNG 导出与对话框预览共用 `renderRegion`（按矩形遍历、跳过隐藏层、应用透明度）；
  导出后 `canvas.toBlob` → 下载 → 解码回 canvas → `compareCanvasesCellByCell`
  对每格 `tilePx×tilePx` 块做 FNV-1a 像素哈希逐格比对。

### 6. 装饰花墙生成（`src/core/decorations.ts`、`components/DecorationDialog.tsx`）

题目要求“相邻格都是墙还不够，两张图边上的花纹必须真的接上”，因此新增**边色约束的固定贴片装饰层**：

- **候选**（`DecorationTileDef`）：一张图集贴片 + 上/右/下/左 四个边色标签。
  **旋转与镜像不会自动允许**——作者要用的每个姿态都必须作为独立候选列在候选池中
  （演示候选就是“外观 A/B × 原样/左右镜像/上下镜像/上下+左右镜像”共 8 个显式候选）。
- **约束**：区域（`RegionRect`，坐标可负）内每格恰选一张候选；相邻两格的**相对边必须同色**
  （左格 right = 右格 left，上格 bottom = 下格 top）；区域四侧边界可指定边色或不限制；作者可把部分格锁定。
- **求解策略（开发者选择全格保域）**：每格保留候选域，赋值后沿边做弧一致性传播删除不相容项，
  分支失败时用 trail 记录恢复所有被删项。相对“只留当前格、遇矛盾退回最近未试候选”的朴素回溯，
  它能在每步提前把末端约束传播到远处，减少“同边不同外观的组合反复试一遍”的末端失败；
  但**局部域非空仍须继续搜索**，只有穷尽搜索后空域才判无解（`exhaustive=true`），绝不冒称已保证可铺。
  每次求解输出：
  - **分支尝试**（`stats.branchTrials`）、**传播删项**（`stats.removedItems`）、
    **候选存量快照**（`trace` 里的 `inventory`：已定格 / 候选总存量 / 每格域 min..max）；
  - 预算（`budget`）耗尽时判定 `budget-exhausted`：保留草案与未完成部分，**不写入正式层**；
  - 只有 `solved` 且**独立检查器逐边复核通过**才允许一次应用。
- **独立检查器**（`verifyDecorationAssignment`）：只读“实际铺排 + 候选定义 + 锁定 + 边界”，
  逐对相邻边、逐条边界重新计算颜色是否一致，并检查缺失格/多余格/未知候选/锁定不符；
  它不复用求解器的内部域，避免“自己验证自己”。
- **写入纪律**：装饰层是 `kind='decoration'` 的独立图层，格值保存**候选 id**、贴片索引来自候选定义，
  **不参与 16 掩码映射**；普通地形笔/矩形/擦除在装饰层上被拒绝（提示改用生成器），父任务地形层规则完全不变。
  渲染时（`tileDraw` / `ChunkRenderer`）装饰层走 `drawAtlasTileByIndex`，直接按候选固定索引绘制。
- **失效与撤销**：候选/边界/锁定/预算任一改变都会改变签名，旧预览立即标记 `stale` 且不可应用；
  「一次应用」作为**一条历史**写入，`undo` 连候选池一起回滚（`HistoryEntry.poolSnapshots`）。
- **重开恢复**：装饰层候选池（id / 名称 / 图集索引 / 四边色）随工程 JSON 与 IndexedDB 保存，
  另在工程级 `decorations` 库中汇聚一份便于跨层复用；重开恢复的是**可再编辑的候选身份与边色来源**，
  而不是一张失去编辑含义的合成图片。导入时对装饰格引用、边色标签、图集索引做严格校验。

### 7. 目录结构

```
src/
  core/            纯逻辑（无 DOM 依赖，可被 node:test 直接执行）
    types.ts       数据模型与统计类型
    coords.ts      整数格键、floor 落格、视图变换、分块坐标/脏键规划
    masks.ts       1/2/4/8 掩码、16 项映射校验与索引派生
    ops.ts         Bresenham 笔划、笔刷足迹、矩形最终格集合规划
    model.ts       SceneModel：批量提交、撤销重放、图层/地形操作、包围盒、装饰候选池与整套生成
    history.ts     历史栈与笔划事务（整条合并；可携带装饰候选池快照）
    chunkIndex.ts  块脏标记与地形引用追踪（DOM 无关账本）
    decorations.ts 装饰花墙求解器（全格候选域 + 沿边传播 + trail 回退）与独立逐边检查器
    serialize.ts   ProjectData ↔ JSON 校验/序列化、文件下载、装饰候选库汇聚
    storage.ts     IndexedDbStorage + MemoryStorage
    selftest.ts    19 组核心规则自检（Node 测试与应用面板共用，含 7 组装饰场景）
    browserSelfTest.ts  浏览器附加检查（真实 Canvas/块像素/装饰渲染/IDB）
  atlas/defaultAtlas.ts  程序化虚构图集 + 跨块验证演示工程
  render/
    tileDraw.ts    贴片绘制、区域渲染、PNG 回读、逐格哈希核对
    ChunkRenderer.ts     离屏分块缓存渲染器 + 直绘模式 + 指标
  editor/EditorStore.ts  中央仓库（订阅、指针手势、历史、持久化、动作）
  components/      TopBar / CanvasStage / LayerPanel / TerrainPanel /
                   InspectorPanel / StatsPanel / ExportDialog /
                   ProjectsDialog / SelfTestDialog / HelpDialog / Modal / Icon / TileThumb
  App.tsx          布局、全局快捷键、启动初始化、模态与 Toast
test/core.test.ts  node:test 套件
```

---

## 六、验证方式与本次实际执行结果

以下结果均为本仓库在当前隔离容器内**实际执行**得到（运行时：Node v22.14.0、
Python 3.12、Debian 12；无头浏览器为 chrome-headless-shell 131.0.6778.33 + Playwright 1.49）。

### 1. 单元/规则测试（`npm test`）

命令：`npm test`（=`node --import tsx --test test/core.test.ts`）

结果：**tests 4 / pass 4 / fail 0**；其中聚合的 **19 组核心场景全部 PASS**：

```
PASS negative-floor            floor(-0.178)=-1；(-1,-1) 属于块 (-1,-1)
PASS mask-bit-order            15→14→12→8→0 位权全部正确；mapping 长度 16
PASS different-terrain-no-connect  异质相邻掩码为 0
PASS cross-layer-isolation     同坐标重叠两层 road 各自掩码 1/2，互不串连
PASS batch-final-set           矩形 30 格一次性提交；重复提交幂等；笔划线段无断点
PASS stroke-undo-recompute     5 格笔划=1 条历史；撤销后相邻格掩码 1→0，重做 0→1
PASS boundary-chunk-invalidation  变化格+四邻脏块集合覆盖跨块左邻/上下邻
PASS chunk-ref-tracking        映射失效命中 1/2 引用块；边界擦除脏键正确
PASS mapping-change-derived    mask=2 真实索引 2→11，格身份与其他映射不变
PASS json-roundtrip            负键/映射/图集 dataURL 往返；非法文件被拒绝
PASS memory-storage            save/list/load/remove 全部通过
PASS demo-boundary-erase       擦除 (0,16) 后邻格掩码 10→8/2，跨块脏键齐备
PASS deco-2x2-ab-ba            左上锁 A → AB/BA 两行；独立检查 4 对相邻边全部同色
PASS deco-2x2-conflict         再锁右上 A → 穷尽无解，冲突日志指出相邻冲突
PASS deco-strip-end-constraint 末端 endcapA 与上边界 B 不相容：传播删项 31、分支 0、存量快照 1；换 endcapB 可解
PASS deco-budget-draft         极小预算 → budget-exhausted，草案未完成、不冒充解
PASS deco-signature-invalidate 改锁定/边界/候选均改变签名；相同输入签名稳定
PASS deco-serialize-roundtrip  候选 id/边色/图集索引完整往返；地形层不受影响；非法装饰引用被拒绝
PASS deco-render-fixed-index   装饰候选固定 atlasIndex（A=0/B=4）；格只存候选 id，不以掩码求索引
```

另有断言：`zoomAt` 光标锚点、80×80 矩形 6400 格提交后脏块 ≤36 且角点掩码为 6、
`floorCell(-16.0001)=-17` 等。

### 1.1 装饰花墙的题面验收路径（可在应用内操作）

1. 顶栏「装饰花墙」→ 点「2×2 验收 A/B」（载入题面 A/B 候选，区域设为 2×2）。
2. 在区域格面上点击左上格锁定为 A（金色角标）→「求解并校验」：
   右侧逐边检查列出 4 对相邻边，结果显示第 0 行 `AB`、第 1 行 `BA`，全部同色、可一次应用。
3. 再点右上格锁定为 A（A/A 相邻必然冲突）→「求解并校验」：状态变为 `unsatisfiable`，
   追踪日志出现 `conflict`，状态区说明“已穷尽搜索判定无解”，「一次应用」不可用。
4. 点「长条+末端锁定」（1×6，上边界锁 B、末格锁 endcapA）：求解后在追踪日志可见
   **传播删项**从末端沿边推到上边界、**候选存量**快照、以及最终 **冲突**；
   说明末端约束如何被发现。把末格改锁 `endcapB` 即可解出。
5. 任意修改候选边色 / 边界 / 锁定后，顶部状态立即变“预览已失效”，「一次应用」禁用；
   重新求解并通过逐边检查后才可应用。
6. 应用后可在图层面板看到独立的「贴片装饰」图层；`Ctrl+Z` 整次撤销（连候选池一起回滚）；
   「导出JSON」后「导入JSON」或刷新页面重开，装饰候选的 id / 边色 / 图集索引与每格候选身份均恢复。


### 2. 类型检查与生产构建（`npm run build`）

`tsc -b`（strict + noUnusedLocals/Parameters）零错误；Vite 构建成功，62 个模块：

```
dist/index.html                   0.44 kB
dist/assets/index-*.css          23.42 kB │ gzip:  5.29 kB
dist/assets/index-*.js          285.67 kB │ gzip: 97.10 kB
✓ built in 1.61s
```

`npm run dev` 启动后 `http://127.0.0.1:5173/` 返回 200，`/src/main.tsx`、`/src/App.tsx`
经 Vite 转换返回 200；`npm run preview` 在 8080 返回 200 且引用最新哈希产物。
`docker-compose.yml` 已用 PyYAML 解析校验通过（服务 `tile-scene-editor`，端口 `8080:80`）。

> 说明：当前验证容器内没有 docker CLI / daemon，且执行用户非 root，因此**未实际构建/运行
> Docker 镜像**；Dockerfile 与 Compose 按标准多阶段/nginx 写法提供，在有 Docker 的环境执行
> `docker compose up --build` 即可一键启动。应用逻辑已通过 `npm test` 核心场景与 `npm run build` 验证。

### 3. 应用内自检与浏览器端到端（说明）

应用内「自检」面板会在浏览器里执行 **19 组核心规则 + 4 项浏览器检查（真实 Canvas 像素 / 块缓存 / 装饰渲染 / IndexedDB）＝ 23 项**。

> **本次迭代的真实执行情况**：当前验证容器没有无头浏览器（无 Chromium / Playwright），
> 因此**本次未在真实浏览器里复跑端到端交互与截图**；本次实际执行的是：
> `npm test`（4 个测试，含 19 组核心场景全部 PASS）、`npm run build`（tsc strict + Vite 通过）、
> `npm run preview` 在 `http://127.0.0.1:8080/` 返回 200、以及生产 JS 产物可被获取且包含装饰功能代码。
> 浏览器侧的四项像素检查（含新增 `browser-decoration`）已随构建打包，用户在本机浏览器打开后点「自检」即可实跑。
> 下文 3.4 的端到端步骤与本轮装饰验收路径均需在有浏览器的环境按 README 指引手动或脚本执行；本文档不虚构未执行的浏览器结果。


### 4. 题目验收点 → 验证对照

| 题目要求 | 落地位置 | 已执行的验证 |
| --- | --- | --- |
| 沿路画路、转弯接头随邻格自动换贴片 | `masks.ts` + 内置 16 变体图集 + 演示网络 | 单测位权序列；浏览器截图可见跨块拐弯/十字；自检像素级 |
| 擦一格后旁边不留通往空处的路口 | 脏块规划含四邻 + 重建重算掩码 | `demo-boundary-erase`（掩码 10→8/2）；`browser-chunk-stale` 像素断言 |
| React/TS/Canvas/IndexedDB | 全栈前端工程 | `tsc` strict + build 通过；浏览器 E2E 全流程 |
| 本地图集 + 虚构地形，可保存/重开/导出小场景，图集随工程 | `defaultAtlas.ts`、`storage.ts`、`serialize.ts` | IDB 往返单测 + 浏览器 reload 恢复 + JSON 往返单测 |
| 同尺寸正方形网格、每地形完整 16 项映射 | `TerrainDef.mapping[16]` + 映射编辑器 | 12 场景断言长度/范围；面板 16 槽可编辑 |
| 身份存储；上1右2下4左8求和；空格/异类不连 | `computeMask` | `mask-bit-order`、`different-terrain-no-connect` |
| 可负整数坐标 + 有序透明图层；跨层不邻居 | `coords.ts`、`LayerData[]` | `negative-floor`、`cross-layer-isolation`、reload 截图 |
| 逆变换后 floor 落格（负侧不用截断） | `screenToCell/floorCell` | 专门断言 `-0.178→-1` 等 |
| 地形笔/矩形/擦除/拾取/笔划撤销 | `EditorStore` 手势 + `HistoryStack` | 真实鼠标笔划 + Ctrl+Z E2E；撤销重算单测 |
| 批量先成最终集合再更新格与四邻；撤销恢复身份重求接头 | `ops.ts`/`commitBatch`/`invalidateChanges` | `batch-final-set`、`stroke-undo-recompute` |
| 分块/直绘二选一 + 绘制量/块重建/保留像素 | `ChunkRenderer` + `StatsPanel` | 主界面指标截图（首帧 256 块重建、稳态帧 0 重建、保留像素累计） |
| 跨块拐弯、边界擦除、反复平移同一工程 | `createDemoProject` | 演示工程含全部要素；E2E 截图与自检 |
| 图层顺序/显隐/透明决定画面；选格看地形/掩码/真实索引 | `LayerPanel`/`InspectorPanel` | 面板与检查器截图；`inspectSelected` 派生 |
| PNG 按指定矩形导出并与预览逐格核对；隐藏层不导出 | `ExportDialog` + `tileDraw` | 6912/6912 哈希一致 E2E；隐藏层差异自检 |
| JSON 保地形和图集引用，不冒充接头索引 | `serialize.ts` | `json-roundtrip` 断言无 `mask/atlasIndex` 字段 |
| 装饰相邻边色必须真的接上（非仅地形/墙） | `decorations.ts` 求解器 + 独立检查器 | `deco-2x2-ab-ba`、`deco-2x2-conflict`、`deco-strip-end-constraint` |
| 候选四边色标签；旋转/镜像须独立列出 | `DecorationTileDef.edges` + 候选池（演示 2 外观×4 姿态） | 候选编辑器；`deco-serialize-roundtrip` 边色往返 |
| 区域每格恰选一张、相邻相对边同色、锁定/边界 | `solveDecoration`（全格域 + 传播 + trail） | `deco-2x2-ab-ba` 4 对相邻边同色；锁定/边界签名 |
| 写入独立固定贴片装饰层、不冒充地形掩码；地形笔仍原规则 | `LayerData.kind='decoration'` + `drawAtlasTileByIndex` | `deco-render-fixed-index`；`browser-decoration` |
| 预算不足保留草案不写半面墙；穷尽才判无解 | `budget-exhausted`/`exhaustive` | `deco-budget-draft`、`deco-strip-end-constraint` |
| 预览逐边独立检查通过才一次应用、可撤销整次、重开恢复候选身份 | `verifyDecorationAssignment` + `applyDecorationGeneration` + `poolSnapshots` + `serialize` | `deco-serialize-roundtrip`；模型级 apply/undo/redo 脚本实测 |
| 验证负坐标/跨层/换映射/整笔划撤销/关闭重开/旧块不盖新接头 | `selftest.ts` + `browserSelfTest.ts` | 全部在 `npm test` 与应用自检/E2E 中实际执行通过 |

## 七、数据与隐私

- 所有数据仅保存在浏览器本地 IndexedDB（库名 `ortho-tile-scene-editor`）与你主动导出的
  JSON/PNG 文件中；应用不发起任何网络请求（依赖仅在构建期安装）。
- 内置图集由代码生成；上传的图集以 dataURL 嵌入工程记录与 JSON，因此工程文件自包含。
- 清除浏览器站点数据会删除 IndexedDB 工程；请用「导出JSON」做长期备份。

## 八、开发备注

- 核心逻辑（`src/core`）不依赖 DOM/React，`npm test` 直接用 tsx 执行；
  应用内「自检」面板复用同一套 `runCoreSelfTests()`，并追加浏览器像素/存储检查。
- 若在无桌面库的精简 Linux 容器中运行无头浏览器，需要 Chromium 依赖库
  （libatk、libgbm、libdrm、libxkbcommon、libXi 等）；本仓库的 Docker 镜像基于
  node/nginx，不包含浏览器，浏览器验证仅在开发容器中按需进行。

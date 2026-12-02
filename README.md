# 正交瓦片场景编辑器 · Ortho Tile Scene Editor

用 **React 18 + TypeScript + Vite + Canvas 2D + IndexedDB** 实现的正交瓦片（tile）场景编辑器。
核心是题目要求的 **16 项邻接掩码自动接头**：沿草地画路时，转弯、十字、断头和接头会随四邻
自动换成正确贴片；擦掉一格后，相邻格不会再保留指向空格的路口。内置一套纯代码绘制的虚构地形
图集（4 种地形 × 16 个掩码变体），工程、图集、映射均可保存、重开、导入导出。

![主界面](docs/screenshots/01-editor.png)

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

![应用内自检 15/15](docs/screenshots/02-selftest.png)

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
| 自检 | 顶栏「自检」运行 12 组核心规则 + 3 项浏览器像素/存储检查，共 15 项 |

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

### 6. 目录结构

```
src/
  core/            纯逻辑（无 DOM 依赖，可被 node:test 直接执行）
    types.ts       数据模型与统计类型
    coords.ts      整数格键、floor 落格、视图变换、分块坐标/脏键规划
    masks.ts       1/2/4/8 掩码、16 项映射校验与索引派生
    ops.ts         Bresenham 笔划、笔刷足迹、矩形最终格集合规划
    model.ts       SceneModel：批量提交、撤销重放、图层/地形操作、包围盒
    history.ts     历史栈与笔划事务（整条合并）
    chunkIndex.ts  块脏标记与地形引用追踪（DOM 无关账本）
    serialize.ts   ProjectData ↔ JSON 校验/序列化、文件下载
    storage.ts     IndexedDbStorage + MemoryStorage
    selftest.ts    12 组核心规则自检（Node 测试与应用面板共用）
    browserSelfTest.ts  浏览器附加检查（真实 Canvas/块像素/IDB）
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

结果：**tests 4 / pass 4 / fail 0**；其中聚合的 12 组核心场景全部 PASS：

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
```

另有断言：`zoomAt` 光标锚点、80×80 矩形 6400 格提交后脏块 ≤36 且角点掩码为 6、
`floorCell(-16.0001)=-17` 等。

### 2. 类型检查与生产构建（`npm run build`）

`tsc -b`（strict + noUnusedLocals/Parameters）零错误；Vite 构建成功，60 个模块：

```
dist/index.html                   0.43 kB
dist/assets/index-*.css          18.13 kB │ gzip:  4.44 kB
dist/assets/index-*.js          237.83 kB │ gzip: 80.51 kB
✓ built
```

`npm run dev` 启动后 `http://127.0.0.1:5173/` 返回 200，`/src/main.tsx`、`/src/App.tsx`
经 Vite 转换返回 200；`npm run preview` 在 8080 返回 200 且引用最新哈希产物。
`docker-compose.yml` 已用 PyYAML 解析校验通过（服务 `tile-scene-editor`，端口 `8080:80`）。

> 说明：当前验证容器内没有 docker CLI / daemon，且执行用户非 root，因此**未实际构建/运行
> Docker 镜像**；Dockerfile 与 Compose 按标准多阶段/nginx 写法提供，在有 Docker 的环境执行
> `docker compose up --build` 即可一键启动。应用本身已通过下方真实浏览器端到端验证。

### 3. 真实浏览器端到端验证（Playwright + headless Chromium）

驱动脚本以 1440×900 打开 `http://127.0.0.1:8080/`（生产构建产物），全程监听
`pageerror` 与 `console.error`，结果 **8/8 步骤通过，pageErrors=0、consoleErrors=0**：

1. **app-boot**：应用就绪，自动载入「跨块验证工程（拐弯·边界擦除·反复平移）」。
2. **inapp-selftest**：打开应用内自检面板，**15/15 全部通过**（核心规则 12/12 +
   浏览器检查 3/3）。浏览器三项为：
   - `browser-export`：真实 Canvas 两次区域渲染逐格一致；覆盖隐藏跨层层的矩形在
     「含隐藏层/排除隐藏层」两种渲染下确实不同；当前工程导出冒烟一致。
   - `browser-chunk-stale`：用真实 `ChunkRenderer` + 真实块画布做像素级验证——
     擦除跨块边界格 `(0,16)` 后，自身块该格 tile 中心 alpha `255→0`，
     跨块左邻 `(-1,16)` tile 右缘 alpha `255→0`（掩码 10→8），
     证明旧块不会盖回新接头，且脏块确实重建。
   - `browser-idb`：独立自检库中保存含图集 dataURL 的记录并读回，图层格数据一致，随后删库。
3. **mouse-stroke-undo-group**：用真实鼠标事件在画布拖出 5 格笔划，
   `history.depth === 1` 且 5 格均为 `dirt`。
4. **undo-whole-stroke**：`Ctrl+Z` 后历史栈归零、5 格全部恢复为空（整条撤销）。
5. **export-cell-verify**：导出默认全内容矩形 `(-48,-36,96×72)`，
   生成 `scene_x-48_y-36_96x72_1x.png`（837.3 KB，下载事件触发），
   回读 PNG 与预览按 32px/格逐格哈希比对：**6912/6912 格完全一致**；
   核对框显示通过，隐藏层未参与渲染。
6. **projects-dialog**：工程库对话框显示 IndexedDB 自动保存记录（含时间与「重开恢复」）。
7. **reopen-from-indexeddb**：`page.reload()` 后应用从 IndexedDB 自动恢复同一工程，
   边界格 `(0,16)` 仍为 `dirt`、跨层验证层仍为隐藏。
8. **no-page-errors**：全程无未捕获异常、无 console error。

证据截图见 `docs/screenshots/`：

| 文件 | 内容 |
| --- | --- |
| `01-editor.png` | 主界面：演示工程渲染、图层、映射编辑器、统计指标 |
| `02-selftest.png` | 应用内自检 15/15 |
| `03-after-paint.png` | 鼠标手绘 5 格笔划后 |
| `04-export-dialog.png` | 导出对话框与区域预览（负坐标矩形） |
| `05-export-verify.png` | PNG 导出后逐格核对 6912/6912 通过 |
| `06-projects.png` | IndexedDB 工程库与自动保存 |
| `07-reopened.png` | 刷新重开后恢复的同一工程 |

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

# 渲染引擎現況與改善計畫

本檔記錄 `src/render/` 的效能基線、已知問題與分階段 TODO。修改渲染架構、合併幾何或調整後處理時同步更新本檔、基線表與 `tools/test/renderbudget.mjs` 的門檻。

## 結論

**最大的單項成本是 draw call 提交：每幀約 8 ms，佔高畫質一幀的六成。**

依據是 Windows Edge（GTX 1050 Ti，1600×900）解除 60 Hz 上限後的實測：

- 低畫質關掉 AO、陰影貼圖降到 1024，一幀仍要 9.3 ms。模擬加場景更新只佔約 1.3 ms，其餘約 8 ms 是提交約 950 次 draw call。這是目前的地板。
- 高畫質一幀 13.1 ms，比低畫質多約 4 ms，來自全解析度 AO 與 4096 陰影貼圖。
- 平常幀率被垂直同步封在 60 fps，所以三種畫質看起來一樣快。高畫質只剩約 3.5 ms 餘裕：p95 幀時間 24 ms，1920×1080 掉到 52 fps。

優先順序因此是：先減少 draw call（階段 1、2），再處理 CPU 尖峰（階段 3），最後是高畫質多出的 4 ms（階段 4）。

## 管線總覽

| 項目 | 現況 | 位置 |
|---|---|---|
| 渲染器 | `WebGLRenderer`，正交等角鏡頭，`NeutralToneMapping` | `renderer.ts`、`camera.ts` |
| 光源 | 1 盞方向光（有陰影）、1 盞半球光、5 盞燈塔 `SpotLight`（白天強度 0） | `renderer.ts` `lighting()`、`environment.ts` |
| 陰影 | 單張 PCF 陰影貼圖（高 4096／中 2048／低 1024），範圍跟著鏡頭、中心對齊整數 texel；鏡頭靜止時隔幀更新 | `renderer.ts` `lighting()`、`frame()` |
| 後處理 | N8AO（同時負責場景繪製）→ OutlinePass → 移軸模糊 → SMAA → OutputPass，半浮點 render target | `renderer.ts` 建構式 |
| 靜態場景 | 建構時以 `flattenStatic()` 依材質合併 | `kit.ts`、`environment.ts` |
| 施工中建築 | 每種構件一個 `InstancedMesh`，`b.version` 變動時整棟重建 | `buildingView.ts` |
| 工人 | 每個身體部位、手持物、工具各一個 `InstancedMesh` | `workers.ts` |
| 車輛機具 | GLB 三級 LOD，未載入時用程序化模型。有座位接點的 GLB 載入後，以工人的身體幾何生成坐姿，將每位乘員合為一個網格並供同型車共用 | `models/vehicleAsset.ts`、`models/workerCrew.ts` |
| 粒子 | 5 個 `Points` 池加雨絲 | `effects.ts` |

防閃爍修補（`renderbudget.mjs` 會檢查它們仍然生效）：

- `THREE.ShaderChunk.shadowmap_pars_fragment` 的 PCF 雜訊改以陰影貼圖 texel 為種子（`renderer.ts` 檔頭）。只改方向光與聚光燈用的 `getShadow()`；點光源的 `getPointShadow()` 沒改，目前沒有用到。
- N8AO 的 `time` uniform 固定為 0、藍雜訊取樣加上鏡頭平移量（`freezeAoNoise()`）。
- 吊繩用螢幕空間帶狀網格 `ScreenRope`（`kit.ts`）。

相依套件注意：`postprocessing` 在 `src` 與 `tools` 沒有任何 import，但 n8ao 的程式會靜態匯入它（peer dependency），**不可移除**。

## 基線量測

量測日期 2026-12-02。

### 幀率（Windows Edge，GTX 1050 Ti，1600×900，預設場景）

`tools/winperf.mjs`，各取 5 秒。

| 畫質 | 一般（60 Hz 封頂） | p95 幀時間 | 解除上限 | 每幀 | draw call |
|---|---|---|---|---|---|
| 高 | 58.9 fps | 24.3 ms | 76.1 fps | 13.1 ms | 1,079 |
| 中 | 56.1 fps | 25.5 ms | 98.6 fps | 10.1 ms | 1,066 |
| 低 | 60.0 fps | 23.2 ms | 108 fps | 9.3 ms | 952 |

- draw call 欄是含陰影 pass 與後處理的移動平均；陰影隔幀更新，所以介於主畫面與主畫面加陰影之間。
- 同一次量測的 CPU 分段：模擬 0.1–0.4 ms、場景更新 0.9 ms。
- 解除上限用 `UNLIMITED=1`（關閉垂直同步與幀率限制）。

### Draw call 分布

`node tools/test/renderbudget.mjs --json`：`?q=high&hour=10&notilt=1`、1280×800、鏡頭預設位置、暫停。兩次執行數字相同。

| 子系統 | draw call | 門檻 | 三角面 | 說明 |
|---|---|---|---|---|
| 車輛機具（21 台） | 343 | 400 | 5.1 萬 | 每台的數字見下表 |
| 環境 | 231 | 250 | 13.0 萬 | 城市建築 144（24 棟 × 6 個材質群組）；其餘 87 是道路、圍籬、場內設施 |
| 材料堆置 | 60 | 85 | 1.1 萬 | 每個堆置區、每種材質各一個合併網格 |
| 施工中建築 | 31 | 45 | 12.3 萬 | 已實例化；外架、模板逐件繪製 |
| 工人 | 16 | 30 | 0.7 萬 | 身體部位加手持物與工具 |
| 粒子、地形 | 6 | 8 | 2.3 萬 | |
| **主畫面合計** | **687** | **800** | **34.5 萬** | |
| 陰影 pass | 639 | 750 | | 多材質網格在陰影 pass 也逐群組繪製 |

- 有更新陰影的一幀實際送出 1,413 次 GL draw call（主畫面 687、陰影 639，其餘是後處理）。
- 材質 280 種（門檻 310）、shader program 51 個（門檻 62）、貼圖 111 張。

每台車的 draw call（含貨物與吊帶）：

| 車種 | draw call | 門檻 | | 車種 | draw call | 門檻 |
|---|---|---|---|---|---|---|
| 泵浦車 | 52 | 58 | | 材料車 | 24 | 28 |
| 移動式吊車 | 30 | 36 | | 堆高機 | 17 | 20 |
| 挖土機 | 27 | 30 | | 傾卸車 | 15 | 17 |
| 裝載機 | 27 | 31 | | 壓路機 | 14 | 17 |
| 塔吊 | 25 | 30 | | 施工電梯 | 9 | 12 |
| 推土機 | 24 | 27 | | 市區車輛 | 6 | 7 |

門檻是基線加上車隊與庫存小幅變動的餘裕。**門檻只降不升**：某個階段完成後，把門檻降到新的數字。

### CPU 端場景更新

無頭瀏覽器、關掉 GPU 提交（`composer.render` 換成空函式）後量 `renderer.partT`，預設場景、1 倍速：

| 項目 | 數值 |
|---|---|
| 場景更新平均 | 1.6 ms／幀 |
| 地形 `computeVertexNormals()` | 每次 2.6 ms，每秒約 5 次 |
| `BuildingView.rebuild()` | 每次 1.4 ms，每秒約 11 次 |

- 數值隨機器負載浮動：12 月 1 日在較忙的機器上，同樣的地形法線重算量到每次 6–9 ms。
- 重建頻率跟模擬速度成正比：12 月 1 日的版本在 16 倍速量到建築每秒重建 23 次。

### 尚未量測

- 1920×1080 與 WSLg 的幀率沒有重新量測，`docs/DEVELOPMENT.md` 效能表該兩列是先前的數字。
- 16 倍速的 CPU 端數字是 12 月 1 日的版本。

## 已知問題

### 效能

| 編號 | 問題 | 位置 |
|---|---|---|
| E1 | 城市建築是背景，卻佔主畫面 21% 的 draw call。每棟是 6 個群組的多材質網格，`flattenStatic()` 會跳過多材質網格；每棟還各有 4 張 256² 的 canvas 貼圖。 | `environment.ts` `cityBuildings()` |
| E2 | 環境裡大量 `mat({...})` 只差顏色，依材質合併後仍剩約 80 個網格。 | `environment.ts` `prop()` 等 |
| E3 | 車輛每台 14–52 個網格。同一關節下不同材質的部件無法合併。 | `public/models/*.glb`、`models/*Asset.ts` |
| E4 | 每台車建立時都先做好程序化備援模型（含 `bakeGrime()`、`freeze()`），即使 GLB 已載入。卡車頻繁進出場，每次都付這筆成本。 | `models/vehicles.ts`、`models/machines.ts` |
| E5 | 堆置區每個儲區、每種材質各一個合併網格，庫存變動時重新合併幾何。 | `storeView.ts` |
| E6 | 地形只要有任何變動就對整張網格重算法線。 | `terrainView.ts` `update()` |
| E7 | 建築任何構件進度變動就整棟重建全部實例；每 4 模擬秒還會為了養護變色再重建一次。`concCol()` 每個混凝土構件配置一個 `Color`。 | `buildingView.ts` `rebuild()` |
| E8 | 5 盞 `SpotLight` 白天強度為 0，仍參與每個像素的光照計算。 | `environment.ts` `prop()` `lightTower` |
| E9 | 有選取物件時 `OutlinePass` 會把場景多畫幾遍。 | `renderer.ts` |
| E10 | 移軸模糊是 25 次取樣的單 pass。 | `renderer.ts` `TiltShift` |
| E11 | 暫停且鏡頭不動時仍以全速重繪。 | `main.ts` `loop()` |
| E12 | 高畫質的全解析度 AO 與 4096 陰影貼圖合計約 4 ms（高、低畫質的幀時間差）。兩者各佔多少還沒分開量。 | `renderer.ts` `setQuality()` |

### 正確性與規範

| 編號 | 問題 | 位置 |
|---|---|---|
| C1 | **渲染層寫入模擬狀態**：`T.dirty = false`。違反 AGENTS.md 的架構邊界（`src/render` 不可修改模擬狀態）。 | `terrainView.ts` `update()` |
| C2 | **實例超量時靜默消失**：不在 `GROW` 名單內的建築實例（混凝土、插筋、外牆板、墊底、隔間、燈具、風管）超過容量就直接丟棄。違反硬性原則 1。 | `buildingView.ts` `rebuild()` 的 `put()` |
| C3 | **工人超過 160 人不畫**（`MAX`）。 | `workers.ts` |
| C4 | `buildCargo()` 換貨時只把舊的合併網格移出群組，不釋放幾何。`StoreView` 自己有釋放；堆高機、吊鉤、材料車的呼叫端沒有。 | `models/vehicles.ts` `buildCargo()` |
| C5 | 讀檔或新工地重建 renderer 時，場景內的幾何、材質、陰影貼圖與各後處理 pass 的 render target 沒有釋放；`kit.ts` 等模組層快取仍綁著舊 renderer 上傳的資源。 | `renderer.ts` `dispose()` |
| C6 | 柵欄桿動畫每幀固定比例逼近目標，速度隨幀率變動，暫停時也照動。 | `environment.ts` `update()` |

## 改善計畫

預估效果是推算值，每個階段完成後以 `renderbudget.mjs` 與 `winperf.mjs` 驗證。粗估每減少 100 次 draw call（主畫面加陰影）省約 0.8 ms。

### 階段 0：量測基線（完成）

- [x] `tools/test/renderbudget.mjs`：各子系統與每台車的 draw call、陰影 pass、材質數、shader program 數超過門檻就 FAIL；已納入 `npm run test:browser`，取代原本的 `tools/meshcount.mjs`。
- [x] 同一支腳本檢查兩處防閃爍修補：陰影 PCF 雜訊的修補字串必須出現在每個有陰影的 program 裡；N8AO 的 `time` uniform 必須已固定、雜訊取樣必須已改寫。
- [x] Windows Edge 基線：`tools/winperf.mjs` 加上 `UNLIMITED=1`，並輸出模擬與場景更新耗時；README 的效能表已更新。

### 階段 1：環境合併（預估 231 → 約 15）

- [ ] 城市建築改成單一合併網格加程序化立面 shader：窗格與夜間燈光由每棟的屬性（欄數、樓層數、樣式、種子）與雜湊算出，不再用 canvas 貼圖（E1）。
- [ ] 環境部件的顏色烘進頂點色，依粗糙度與金屬度分成少數共用材質。`bakeGrime()` 已經在用頂點色，兩者要相乘（E2）。
- [ ] 小型部件（屋頂冷氣、女兒牆、標線）不投射陰影。

### 階段 2：車輛機具（預估 343 → 約 70）

- [ ] Blender 匯出時每台車改用單一調色盤材質（頂點色或調色盤貼圖），玻璃另計（E3）。
- [ ] 依關節合併網格，或改成剛性蒙皮（每個關節一根骨頭），讓每台車降到 1–3 次 draw call。
- [ ] 程序化備援模型延後到 GLB 確定載入失敗才建立（E4）。
- [ ] 車輛離場時模型回收到依車種的池，下一台進場直接重用。
- [ ] 近景 LOD0 的陰影改用低面數代理（`docs/VEHICLE_MODELS.md` 已列）。

### 階段 3：CPU 尖峰

- [ ] 地形法線只算變動範圍，由高度場以中央差分取得；頂點緩衝區只上傳變動範圍（E6）。
- [ ] 建築改增量更新：只重寫有變動的構件的實例。養護變色改由實例屬性（澆置時間）加 uniform（`w.gm`）在 shader 內計算，拿掉每 4 秒的重建（E7）。
- [ ] 堆置區與車上貨物改用 `InstancedMesh`：每種材料單元一個幾何，位置取自 `src/sim/cargo.ts`。draw call 固定、不再重新合併幾何（E5、C4）。

### 階段 4：後處理與光照

- [ ] 分開量 AO 與陰影貼圖解析度各自的成本（`UNLIMITED=1` 下逐項關閉），再決定高畫質的預設值（E12）。
- [ ] 選取改用便宜的描邊（地面光圈加自發光提亮，或反向外殼）取代 `OutlinePass`（E9）。
- [ ] 移軸模糊改成水平、垂直兩個分離 pass（E10）。
- [ ] 白天把 5 盞 `SpotLight` 設為 `visible = false`。光源數量改變會重編所有 program，要在黃昏前用 `renderer.compileAsync()` 預先編譯，避免卡頓（E8）。
- [ ] 暫停、鏡頭靜止且沒有粒子時不重繪（E11）。

### 階段 5：正確性

- [ ] 地形髒區改由渲染層自己追蹤：記住上次看到的 `T.version`，模擬層提供唯讀的變動範圍查詢（C1）。
- [ ] 建築所有實例網格都可成長，移除 `GROW` 名單（C2）。
- [ ] 工人實例容量隨人數成長（C3）。
- [ ] `SceneRenderer.dispose()` 走訪場景釋放幾何、材質、貼圖、陰影貼圖與各 pass 的 render target；模組層快取在 dispose 時清空（C5）。
- [ ] 柵欄桿動畫改用 `dt` 並在暫停時停止（C6）。

## 驗證

每個階段完成後：

```bash
npm run typecheck
npm run test:browser         # 需先 npm run dev；含 renderbudget.mjs、coplanar.mjs 與 flicker.mjs
node --experimental-strip-types --no-warnings --test tools/test/vehicle-lod.test.ts tools/test/*-model.test.ts   # 階段 2
UNLIMITED=1 node tools/winperf.mjs '<Windows 暫存目錄>\cstr-edge-perf' '?q=high,?q=medium,?q=low' 1600 900
```

- 合併幾何最容易引入共面：階段 1、2、3 每次合併後都要跑 `coplanar.mjs`。
- 階段 1 的程序化立面與階段 4 的後處理要用真實 GPU 截圖實際看圖，日夜各一張。
- 階段 3 的建築增量更新要對照整棟重建的結果：同一個世界狀態下，兩種做法的實例矩陣必須相同。
- 每個階段完成後更新本檔的基線表，並把 `renderbudget.mjs` 的門檻降到新的數字。

## 不做的事

- **不換 WebGPU**：最大的成本是 draw call 數量，換 API 不會減少它，現有的防閃爍修補還得重做。
- **不重寫後處理鏈**：高畫質多出的 4 ms 在階段 4 以調整既有 pass 處理，不換框架。
- **不為了三角面數做更多 LOD**：35 萬個三角面不是瓶頸。建築與車輛既有的 LOD 維持現狀。

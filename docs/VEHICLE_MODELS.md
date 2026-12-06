# 高品質車輛模型（Blender）計畫 — TODO

機具原本採用 `src/render/models/` 的程序化模型。各車種依下列規格逐步換裝。模擬透過 `e.j[]` 輸出關節數值，由渲染端套用到模型節點。

## 0. 共通規格（所有模型共用）

**所有車輛與本文件列管的機具都必須有 LOD0、LOD1、LOD2。** 匯出 `<車種>.glb`、`<車種>-lod1.glb` 與 `<車種>-lod2.glb`。三級保留相同的關節、貨物與施工接點。測試面數時要計入所有重複實例，例如車輪、履帶片、標準節和停靠平台。

- [ ] 為其餘車種及列管機具製作遠景 LOD2。既有模型補齊第三級，新模型一併交付三級。塔式起重機與六種市區車輛已完成。

- [ ] 單位 1 m、+Y 向上、車頭朝 +Z（與現有模型座標一致），原點在車體中心的地面投影。
- [ ] 匯出 glTF 2.0（`.glb`）；網格用 meshopt 或 Draco 壓縮、貼圖用 KTX2；放在 `public/models/`。
- [ ] 每個可動部件是獨立節點，pivot 放在真實的銷軸位置，名稱固定（例如 `boom`、`arm`、`bucket`、`cyl_boom_a`、`cyl_boom_b`），對應現有 `Model.update()` 驅動的關節。
- [ ] 面數預算（LOD0 / LOD1）：大型機具 ≤ 15k / 4k 三角面；卡車 ≤ 10k / 3k；堆高機、壓路機 ≤ 6k / 2k。市區車輛每輛 ≤ 3,000／1,650／900 三角面（LOD0／1／2，含車輪）。車輪與履帶片獨立實例化。
- [ ] 材質：PBR（baseColor、ORM），共用 1–2 張 1024 px 圖集；髒污與 AO 烘焙進圖集或頂點色，配合現有低彩度插畫風格。
- [ ] 不使用任何品牌標誌、商標或特定廠牌外觀；參考照片只用來取比例與結構。
- [ ] 貼圖只用自製或 CC0 素材（例如 Poly Haven、ambientCG）。

## 1. 參考資料蒐集（需要時從網路下載）

- [ ] 每種機具蒐集 3–5 張側視、俯視、細部照片與規格尺寸，存放在專案外的參考資料夾（不進版本庫）：
  - 20 噸級履帶挖土機、10 輪傾卸砂石車、預拌混凝土車（8–9 m³）、36–38 m 四節混凝土泵浦車
  - 25–50 噸越野型移動式起重機、平頭塔式起重機、3 噸柴油堆高機、3 m³ 輪式裝載機
  - D6 級推土機、10 噸振動壓路機、履帶式旋挖鑽掘機、齒條式施工電梯、平板材料運輸車
- [ ] 整理每種機具的關鍵尺寸表（全長 / 全寬 / 全高、軸距、銷軸位置、作業範圍），與模擬參數對照（`halfL`、`halfW`、`PUMP_L`、`MC_BOOM_MAX`、`FORK_REACH`、`BED` 等）。

## 2. 各機具建模與綁定

| 機具 | 必須可動的部件 | 對應模擬 / 備註 |
|---|---|---|
| 挖土機 | 上部迴轉、動臂、斗桿、挖斗、三組油壓缸（缸筒 / 活塞桿分開）、履帶片（實例化）、驅動輪 | `j[2..6]`；挖斗內部留空間放土堆模型；斗口位置對應 `mouth()` |
| 砂石車 | 前輪轉向、十輪滾動、車斗後方銷軸、四節舉升油壓缸、上鉸式後擋板 | 車斗土堆以形態鍵隨載量變化，落土從尾端開口流向堆置點 |
| 預拌車 | 拌筒旋轉（開口處看得到螺旋葉片）、溜槽擺動與摺疊 | 卸料時溜槽要對準泵浦車料斗 |
| 混凝土泵浦車 | 轉台、四節 Z 型摺疊布料桿（每節銷軸與油壓缸）、沿臂輸送管、末端軟管、X 型支撐腳伸縮、料斗格柵 | `PUMP_L` 各節長度必須一致；摺疊姿勢對應 `FOLD` |
| 移動式起重機 | 上部迴轉、五節伸縮吊臂、仰俯油壓缸、吊鉤組（滑輪）、支撐腳與墊板 | `MC_BOOM_MAX = 38 m`；吊臂長度變化以節段平移呈現 |
| 塔式起重機 | 標準節（可重複拼接）、迴轉機構、吊臂節段、平衡臂與配重、小車、吊鉤組、駕駛室（含操作員） | 標準節模組化，之後也用於加節動畫 |
| 堆高機 | 內外門架伸縮、貨叉架、貨叉、門架前後傾、護頂架、後輪轉向、操作員座位 | 叉架中心距原點 `FORK_REACH = 1.92 m` |
| 輪式裝載機 | 前後車架鉸接、舉臂、Z 型連桿、鏟斗 | 斗口位置對應 `mouth()` |
| 推土機 | 履帶、推刀升降與俯仰、推桿與油壓缸、後方松土器 | 推刀對齊整地作用點；刀前土堆依 `j[3]` 變化 |
| 壓路機 | 前鋼輪、鉸接車架、後輪、頂棚、操作員座位 | — |
| 履帶式鑽掘機 | 雙履帶、上部迴轉、雙油壓缸、收折伸縮桅桿、動力頭、螺旋鑽頭與 H 型鋼打樁錘 | 鑽孔軸名義位置距原點 2.6 m，作業時對準實際樁位 |
| 施工電梯 | 標準節（可重複）、車廂（門）、停靠平台與樓層閘門 | 與 `hoistModel` 的停靠平台、閘門開關對應 |
| 材料運輸車 | 車斗立柱、車斗、駕駛室 | 車斗貨物原點必須對齊 `BED`（`src/sim/cargo.ts`） |
| 市區車輛 | 車輪滾動、前輪轉向、機車前叉、頭尾燈 | `j[0]` 為滾動角、`j[1]` 為轉向角、`j[4]` 為煞車燈 |
| 駕駛 / 操作員 | 工人模型的坐姿，共用身體與關節尺寸，手放方向盤或操縱桿 | Blender 車體透過 `workerSeat` 記錄座位、比例與握點。瀏覽器載入 GLB 時套用人物，每位駕駛合為一個網格 |

## 3. 程式整合

下列面數計入渲染端加入的乘員。工人、警衛和駕駛的身體幾何由 `src/render/models/worker.ts` 維護。調整人物造型時，所有車輛會直接使用更新後的模型。調整車座或操控點時，更新對應的 `tools/blender/` 產生器後再匯出 GLB。Blender 預覽可檢查座椅和控制元件，人物由遊戲載入。

- [ ] 加入 `GLTFLoader` + `KTX2Loader` + meshopt 解碼，非同步載入；載入完成前或失敗時沿用現有程序化模型。
- [ ] 每種機具寫一個節點對應表（關節索引 → 節點名稱 → 旋轉軸 / 平移軸），由 `Model.update()` 套用。
- [ ] 車輪、履帶片、塔吊與電梯標準節用 InstancedMesh；靜態部件合併以降低 draw call。
- [x] 已換裝機具及車輛依投影尺寸切換 LOD。高畫質放大到 120 px 切入 LOD0，縮到 96 px 以下切回 LOD1。中畫質門檻提高 35%，低畫質可採用 LOD1 與已接入的 LOD2。
- [ ] 接入 LOD2 非同步載入與切換。依投影尺寸分別設定 LOD1／LOD2 的切入與切出門檻，並驗證三級切換時的關節狀態、拾取與作業接點。
- [ ] 近景 LOD0 改用獨立的低面數陰影模型。
- [ ] 拾取、hover 高亮、選取外框沿用 `pickRoot`。
- [x] GLB 尚未載入或載入失敗時可用程序化模型。已載入的 LOD1 可在近景模型載入時繼續使用。

## 4. 驗證

- [ ] 逐車驗證 LOD2 的實例化總面數、遠景辨識度與幀率，並比較三級切換時的輪廓和動畫連續性。
- [ ] 每台機具在作業的每個階段各截一張 GPU 截圖，與程序化模型版本對照（比例、關節位置、與貨物 / 地形的接觸點）。
- [ ] 效能：Windows Edge 1600×900 高畫質維持 ≥ 55 fps，WSLg ≥ 30 fps（`tools/winperf.mjs`、`GPU=1 tools/shot.mjs`）。
- [ ] `tools/test/boomcheck.ts` 穿模量測仍為 0；`hire.test.ts`、`pickcheck.mjs` 通過。

## 5. 工具

- Blender MCP 伺服器已在此環境中設定（`mcp__blender__*`），需先在本機開啟 Blender 並啟用 MCP 附加元件，才能由代理直接建模、截圖檢查。

## 移動式起重機 V1

- [x] 無品牌四軸車體、PBR 頂點色、透明車窗與操作員。Blender 原檔為 `assets/blender/mobile-crane.blend`，遊戲載入 Meshopt GLB `public/models/mobile-crane.glb`。
- [x] 車體依 `halfL = 6 m`、`halfW = 1.3 m` 配置。迴轉中心為 `(0, 2.6, -2.2) m`，吊臂收合 11 m、最長 38 m。車頭朝 +Z、+Y 向上，原點在車體中心的地面投影。
- [x] `j[0..1]` 驅動八輪實例，`j[2]` 先伸四支梁再降墊板，`j[3..5]` 驅動迴轉、仰俯油壓缸與五節伸縮吊臂，`j[6..8]` 驅動滑輪吊鉤、貨物與吊帶。
- [x] 保留拾取。切換 LOD 保留關節位置。
- [x] Blender 收臂與起吊姿勢預覽。GLB 測試檢查吊臂端點、油壓缸銷軸、伸縮及四支墊板。
- [x] LOD0 為 11,220 面，LOD1 為 3,859 面，包含八組車輪。
- [x] 鋼筋、模板、外牆板、機電箱與砌塊採各自的肩點和承托點。兩道兜底吊帶由鉤口繞過堆疊側面並托住最底層。
- [ ] 製作並接入 LOD2，驗證三級切換時的輪廓與作業接點。
- [ ] 驗證瀏覽器 GPU 畫面與效能。

以 Blender 5.2 重建原檔與兩級 GLB。以下各車種的指令都會同時匯出 `-lod1.glb`。手動修改時保留具名關節和局部原點。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/mobile-crane.py -- assets/blender/mobile-crane.blend public/models/mobile-crane.glb
```

## 混凝土泵浦車 V1

- [x] 四軸車體、透明駕駛室、可見駕駛、帶格柵的料斗與攪拌軸。Blender 原檔為 `assets/blender/concrete-pump.blend`，遊戲載入 Meshopt GLB `public/models/concrete-pump.glb`。
- [x] 依 `PUMP_L` 對齊四節布料桿銷軸。各節配置油壓缸、輸送管與旋轉接頭。修正 `FOLD`，使第四節收在底盤上方，讀取舊存檔時修正已收合的姿勢。
- [x] `j[0..1]` 驅動八輪實例，`j[2]` 驅動四支斜向伸縮梁和墊板，`j[3..7]` 驅動轉台與四節布料桿。`j[8..9]` 控制軟管混凝土流、料斗攪拌及配管接頭。預拌車的出料從溜槽末端流向料斗。
- [x] 保留拾取。切換 LOD 保留關節位置。
- [x] GLB 測試檢查布料桿端點、油壓缸銷軸、收臂淨空及四支支撐腳。綠地場景 400 小時的 `boomcheck` 量測回報 0 秒穿模。
- [x] LOD0 為 9,994 面，LOD1 為 2,565 面，包含八組車輪。
- [x] 地面配管由車尾接頭鋪到外牆立管，再接到目前澆置點。路徑避開已建構件，泵送時可見出口流。
- [x] 兩級收臂模型的臂尾最遠伸到車體原點後方約 7.88 m。道路通行與倒車保留 8.03 m 的後側範圍。
- [ ] 製作並接入 LOD2，驗證三級切換時的輪廓與作業接點。
- [ ] 驗證瀏覽器 GPU 畫面與效能。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/concrete-pump.py -- assets/blender/concrete-pump.blend public/models/concrete-pump.glb
```

## 材料運輸車 V1

- [x] 三軸平頭車體。加深的前保桿延伸到兩側輪拱，保留前輪轉向空間。車頭有分層水箱罩、分件大燈、雨刷、車門與雙面後視鏡，車窗內可見駕駛、儀表台與副駕駛座。車斗鋪木板，配置固定的車頭護板與內嵌綁帶座。Blender 原檔為 `assets/blender/flatbed.blend`，遊戲載入 Meshopt GLB `public/models/flatbed.glb`。
- [x] 車斗有效長度 6.4 m，貨物原點對齊 `BED` 的 `(0, 1.37, -0.95) m`。棧板有叉孔，鋼筋束加上墊木，門架和貨叉對齊堆高機的進叉點。
- [x] 停妥後用 `j[4]` 驅動兩側四片護欄向外放下。完全放下後才派工，卸完且任務結束後先升起再離場。Blender 第 1、73、145 幀可查看行車、卸貨與收妥姿勢。
- [x] 沿用 `j[0..3]` 的車輪轉向、滾動與貨物狀態。六組輪位共用網格實例。貨物可拾取，換畫質時保留堆放位置。切換 LOD 保留關節位置。
- [x] Blender 空車與載貨預覽。測試驗證五種材料進叉淨空、護欄順序、出場條件及舊存檔讀取。
- [x] LOD0 為 7,622 面，LOD1 為 2,793 面，包含六組車輪。
- [x] 兩道運輸織帶由棘輪解扣後沿貨堆回收。綑帶收完且護欄全開才派卸貨任務，舊卸貨存檔維持可進叉。
- [ ] 製作並接入 LOD2，驗證三級切換時的輪廓與作業接點。
- [ ] 驗證瀏覽器 GPU 畫面與效能。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/flatbed.py -- assets/blender/flatbed.blend public/models/flatbed.glb
```

## 挖土機 V1

- [x] 履帶底盤、圓弧配重、引擎罩、踏板與扶手。透明駕駛室內有駕駛、座椅與操作桿。Blender 原檔為 `assets/blender/excavator.blend`，遊戲載入 Meshopt GLB `public/models/excavator.glb`。
- [x] `j[0]` 驅動 84 片共用網格的履帶片及驅動輪。`j[2..5]` 驅動上部迴轉、動臂、斗桿和挖斗。動臂使用雙油壓缸，斗桿和挖斗各有獨立油壓缸，挖斗以連桿連接。
- [x] 鏤空挖斗含斗齒與磨耗刃。斗內土堆沿用 `j[6]` 逐步增減，兩個 LOD 共用原有的斗口座標與落土效果。
- [x] LOD0 為 12,588 面，LOD1 為 3,584 面，含 84 片履帶。LOD1 的底盤、駕駛室和動臂採用專用的簡化網格。測試涵蓋斗口、油壓缸與連桿銷軸、履帶接地及切換門檻。
- [x] 下切與拖斗依斗齒尖端解算，採樣地形及底盤俯仰，陡坡處減慢拖斗讓齒尖跟上坡面。接觸時從兩側與中央斗緣飛落土塊。
- [ ] 製作並接入 LOD2，驗證三級切換時的輪廓與作業接點。
- [ ] 驗證瀏覽器 GPU 畫面與效能。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/excavator.py -- assets/blender/excavator.blend public/models/excavator.glb
```

## 預拌混凝土車 V1

- [x] 三軸平頭車體、透明駕駛室、配水箱與車尾爬梯。鏤空拌筒可從筒口看見螺旋葉片，桶身塗裝隨筒轉動。Blender 原檔為 `assets/blender/mixer.blend`，遊戲載入 Meshopt GLB `public/models/mixer.glb`。
- [x] `j[0..1]` 驅動六組車輪實例，`j[2]` 驅動拌筒攪拌與反轉卸料。`j[3]` 驅動雙節溜槽，主槽轉到卸料角度後才展開延伸段，離場前依反序收妥。
- [x] 卸料時顯示筒口、主槽、延伸段到泵浦料斗的連續混凝土流。兩級模型均驗證四個站位的接點對準、拌筒旋轉淨空、溜槽收放淨空及 LOD 切換。兩台車維持原有停靠間距。
- [x] LOD0 為 9,938 面，LOD1 為 2,782 面，包含六組車輪。簡化版採用獨立底盤與駕駛室網格，保留拌筒輪廓、螺旋葉片和兩段溜槽。
- [x] 卸料後先收回延伸溜槽，噴嘴將水射入旋轉拌筒，拌筒反轉時污水沿短槽流入車尾回收盤。
- [ ] 製作並接入 LOD2，驗證三級切換時的輪廓與作業接點。
- [ ] 驗證瀏覽器 GPU 畫面與效能。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/mixer.py -- assets/blender/mixer.blend public/models/mixer.glb
```

## 推土機 V1

- [x] 履帶底盤、引擎罩、弧形推刀與磨耗刃。透明駕駛室內可見操作員，後方三齒松土器沿滑架升降。Blender 原檔為 `assets/blender/bulldozer.blend`，遊戲載入 Meshopt GLB `public/models/bulldozer.glb`。
- [x] `j[0]` 驅動兩側共 76 片履帶與驅動輪，倒車時反轉。`j[2]` 驅動推刀升降與俯仰，推桿及雙油壓缸在全行程維持銷軸連接。
- [x] 推刀放下時，刀口對齊機體前方約 3 m 的整地位置。刀前土堆隨 `j[3]` 增減，呈現逐步削土、推移與回填。
- [x] LOD0 為 10,320 面，LOD1 為 3,876 面，已計入 76 片履帶與松土器滑架。專用簡化網格保留駕駛室、推刀輪廓與工作接點。
- [x] 檢查 Blender 行駛、推土與 LOD1 預覽。模型測試涵蓋履帶接地與反轉、兩級刀口對位、全行程銷軸連接及土堆增減。
- [ ] 製作並接入 LOD2，驗證三級切換時的輪廓與作業接點。
- [ ] 驗證瀏覽器 GPU 畫面與效能。
- [x] 場地整地的第一道工序放下松土器，齒尖在地形刻出淺溝，兩側保留挪出的土並降低壓實度。倒車、推平及退租前收起。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/bulldozer.py -- assets/blender/bulldozer.blend public/models/bulldozer.glb
```

## 堆高機 V1

- [x] 3 噸級配重式柴油堆高機：弧面配重、散熱格柵與拖車銷、登車踏板、開放式四柱格柵護頂架、方向盤與三支液壓操作桿、可見操作員、前工作燈、尾燈與頂部警示燈。Blender 原檔為 `assets/blender/forklift.blend`，遊戲載入 Meshopt GLB `public/models/forklift.glb`。
- [x] `j[0..1]` 驅動四組車輪實例（前大驅動輪固定、後小轉向輪反向轉向，依實際輪徑滾動）。`j[2]` 驅動貨叉架升降並以 2:1 比例帶動雙節內門架與中央舉升油壓缸伸縮；`j[3]` 驅動門架前後傾與雙傾斜油壓缸。
- [x] 貨叉中心對齊 `FORK_REACH = 1.92 m` 與 `FORK_LOAD_DY = 0.18 m`，雙叉刃與五種材料棧板叉孔及材料車放下護欄保持淨空。
- [x] LOD0 為 5,912 面，LOD1 為 1,984 面，已計入四組車輪。兩級模型均驗證靜止輪胎接地、後輪轉向、內外門架伸縮、傾斜油壓缸銷軸與材料車五種貨物進叉淨空。
- [x] 進叉前以後輪舵角配合原地修正方向，貨叉微前傾並補償高度，進入棧板前逐步回平。抬起貨物後平順後傾再退出。
- [x] LOD1 輪胎圓周提高到 22 段。平地逐角度量測輪胎網格，最大接地間隙約 3.6 mm。
- [x] 兩級輪胎共用自製色彩與法線貼圖，呈現較密的斜方胎塊與細割紋、胎側模製環紋、規格壓字及輕微磨耗。貼圖以 PNG 內嵌 GLB，沿用輪胎實例化。
- [ ] 製作並接入 LOD2，驗證三級切換時的輪廓與作業接點。
- [ ] 驗證瀏覽器效能。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/forklift.py -- assets/blender/forklift.blend public/models/forklift.glb
```

## 壓路機 V1

- [x] 10 噸級單鋼輪振動壓路機：金屬光澤前鋼輪（含振動馬達輪轂與刮泥板）、中央鉸接車架與雙轉向油壓缸、傾斜式後引擎罩、排氣管與進氣預濾器、登車梯、開放式四柱 ROPS 頂棚、方向盤與操作桿、可見操作員、前後工作燈與頂部警示燈。Blender 原檔為 `assets/blender/roller.blend`，遊戲載入 Meshopt GLB `public/models/roller.glb`。
- [x] `j[0..1]` 驅動前鋼輪、兩組深紋後輪實例與中央鉸接轉向（雙轉向油壓缸全行程維持銷軸連接）；`j[2]` 驅動壓實時的鋼輪高頻振動。
- [x] LOD0 為 5,168 面，LOD1 為 1,996 面，已計入兩組後輪。兩級模型均驗證靜止鋼輪與輪胎接地、振動位移、鉸接轉向與油壓缸銷軸。
- [x] LOD1 輪胎圓周提高到 32 段。平地逐角度量測輪胎網格，最大接地間隙約 3.6 mm。
- [x] 兩級輪胎共用自製色彩與法線貼圖，呈現較寬的交錯斜紋、胎肩排泥槽及帶規格壓字的胎側。貼圖以 PNG 內嵌 GLB，沿用輪胎實例化。
- [ ] 製作並接入 LOD2，驗證三級切換時的輪廓與作業接點。
- [ ] 驗證瀏覽器效能。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/roller.py -- assets/blender/roller.blend public/models/roller.glb
```

## 輪式裝載機 V1

- [x] 3 m³ 鉸接式輪式裝載機：四組深紋工程車輪實例、弧面配重、斜向引擎罩與散熱格柵、兩側爬梯與護欄、鏤空半透明玻璃駕駛室（內含方向盤與可見操作員）、前車架舉升塔、雙舉臂、Z 型連桿機構（中央搖臂、剛性連桿與中央翻斗油壓缸）、雙舉升油壓缸、雙鉸接轉向油壓缸，以及含 7 顆斗齒與溢料擋板的鏤空鏟斗。Blender 原檔為 `assets/blender/loader.blend`，遊戲載入 Meshopt GLB `public/models/loader.glb`。
- [x] 鏟斗由連續的弧形斗背接到底板，側板向刃口收低，兩級模型均保留斜刃和七顆錐形斗齒。近景另外顯示側刃固定螺栓、背部補強肋與斗齒倒角。
- [x] `j[0..1]` 驅動四輪滾動與前後車架鉸接轉向；`j[2..3]` 驅動雙舉臂升降、鏟斗翻轉、雙舉升油壓缸與完整 Z 型連桿銷軸運動；`j[4]` 驅動斗內土堆顯示，兩級模型均對齊原 `mouth()` 斗口座標。
- [x] LOD0 為 7,732 面，LOD1 為 3,688 面，已計入四輪與操作員。兩級模型均驗證斗口、斗齒、斗背曲面、傾卸時的斗內淨空、靜止輪胎接地，以及 Z 型連桿與五組油壓缸的銷軸對位。
- [x] LOD1 輪胎圓周提高到 36 段。平地逐角度量測輪胎網格，最大接地間隙約 3.1 mm。
- [x] 兩級輪胎共用自製色彩與法線貼圖，呈現粗齒交錯胎塊、帶土色的胎肩及帶規格壓字的胎側。貼圖以 PNG 內嵌 GLB，沿用輪胎實例化。
- [ ] 製作並接入 LOD2，驗證三級切換時的輪廓與作業接點。
- [ ] 驗證瀏覽器效能。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/loader.py -- assets/blender/loader.blend public/models/loader.glb
```

## 砂石車 V1

- [x] 三軸十輪底盤，後兩軸各有四個獨立輪胎。重做平頭駕駛室、輪拱保桿、踏階及強化車斗。透明車窗內有駕駛、座椅與儀表板。Blender 原檔為 `assets/blender/dump-truck.blend`，遊戲載入 Meshopt GLB `public/models/dump-truck.glb`。
- [x] `j[0..1]` 驅動十輪實例與前軸轉向；`j[2]` 驅動車斗、四節伸縮油壓缸及上鉸式後擋板。後擋板在傾卸前開出卸料間隙，降斗時關回。
- [x] `j[3]` 驅動形態鍵和土堆範圍。載土時土堆長高、展寬，卸料時向車尾收攏並縮小，土塊從車斗尾端飛落至既有堆置點。
- [x] LOD0 為 9,630 面，LOD1 為 2,990 面，已計入十個輪胎。兩級模型保留相同後擋板鉸鏈、油壓缸接點、卸料位置和土堆形態鍵。
- [x] 檢查 Blender 載土、傾卸及 LOD1 預覽。模型測試涵蓋載量變化、後擋板開合、伸縮油壓缸對位、前輪轉向與載土時切換 LOD。
- [x] 兩組堆置區情境各連續卸兩車。以實際擋板網格量測舉升、卸土和降斗期間的堆面淨空，最低約 0.42 m。
- [ ] 製作並接入 LOD2，驗證三級切換時的輪廓與作業接點。
- [ ] 驗證瀏覽器 GPU 畫面與效能。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/dump-truck.py -- assets/blender/dump-truck.blend public/models/dump-truck.glb
```

## 履帶式鑽掘機 V1

- [x] 重做履帶底盤、配重、引擎罩、散熱格柵與登車踏板。鏤空駕駛室內有可見操作員、座椅和操縱桿。Blender 原檔為 `assets/blender/pile-rig.blend`，遊戲載入 Meshopt GLB `public/models/pile-rig.glb`。
- [x] `j[0]` 依行駛距離驅動兩側共 86 片履帶及驅動輪。`j[2..5]` 驅動上部迴轉、收折伸縮桅桿、動力頭升降和螺旋鑽頭旋轉。雙油壓缸的活塞保持與銷軸連接。
- [x] 收機先縮回桅桿再向後折下，兩級模型全程避開駕駛室。收妥後道路通行與倒車保留 3.30 m 的車尾範圍。
- [x] 桅桿立起後校正傾斜及停車偏差，鑽頭對準實際樁位並切入地面。作業包含鏤空護筒插入、反覆鑽掘、鑽具抬升橫移、吊放鋼筋籠、導管灌注與拔管。擋土樁作業時使用沿桅桿下降的打樁錘，跟隨 H 型鋼樁頂。
- [x] LOD0 為 11,064 面，LOD1 為 3,676 面，已計入兩側共 86 片履帶。兩級保留相同關節、鑽頭與吊點，孔口配件也隨畫質簡化。
- [x] 檢查 Blender 收折姿勢與兩級遊戲關節姿勢的離線預覽。專項測試驗證兩級面數、雙履帶接地與反轉、收折淨空、油壓缸銷軸、斜坡樁位對準、單支基樁與擋土樁的工序及原地收機。
- [ ] 製作並接入 LOD2，驗證三級切換時的輪廓與作業接點。
- [ ] 驗證瀏覽器 GPU 畫面與效能。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/pile-rig.py -- assets/blender/pile-rig.blend public/models/pile-rig.glb
```

## 施工電梯 V1

- [x] 單桅桿齒條式電梯，車廂地板為 1.6 × 2.2 m。重做格柵車廂、雙驅動單元、檢修護欄、地面圍欄與控制箱。原檔為 `assets/blender/hoist.blend`，遊戲載入 `public/models/hoist.glb` 與 `public/models/hoist-lod1.glb`。
- [x] 車門與樓層閘門採雙扇平開。停靠後先打開該層閘門，再打開車門。關門順序相反，其他樓層保持閉鎖。排隊與下車位置在門片掃掠區外。 [Böcker Super-Lift LX](https://boecker.de/en/products/construction-lifts/details/super-lift-lx) · [Alimak 施工電梯手冊的樓層雙扇門](https://www.mastclimbers.com/wp-content/uploads/Alimak-Scando-650-Manual.pdf)
- [x] 車廂地板對齊各樓層平台，地面站高出標稱地坪 45 mm。外架、外牆和屋頂女兒牆保留 2.68 m 的通道。乘客走過門檻才關門，兩道門都關妥後才升降。
- [x] 1.5 m 標準節、停靠平台、樓層門片及牆面連接架採網格實例。A 棟全高含 31 節與 13 個停靠平台時，LOD0 為 14,332 面，LOD1 為 3,978 面。
- [x] 驗證兩級模型的門軸與門檻、各樓層互鎖、開關全行程淨空，以及乘客上下車和排隊。Blender 第 143 幀為第二層閘門先開、第 159 幀為車門與閘門全開。
- [ ] 標準節安裝目前隨樓層進度增加，塔吊吊運與逐節鎖固的施工動畫仍待完成。
- [ ] 製作並接入 LOD2。A 棟全高初始目標為 1,500 面以內，保留桅桿與各層平台輪廓、雙扇門動作及門檻。以車廂投影寬度縮至 32 px 切入、放大至 44 px 切回 LOD1 作為驗證起點。
- [ ] 驗證瀏覽器 GPU 畫面與效能。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/hoist.py -- assets/blender/hoist.blend public/models/hoist.glb
```

## 塔式起重機 V1

- [x] 重做 TC-1 平頭塔吊，依場景配置採 58 m 名目塔高、55 m 主吊臂、16 m 平衡臂。建模包含基座錨栓、內爬梯、迴轉齒圈、漸縮桁架、配重、檢修平台、捲揚機及雙鋼索滑輪吊鉤。原檔為 `assets/blender/tower-crane.blend`。 [平頭塔吊結構與比例參考](https://www.liebherr.com/en-int/p/297236-8470744)
- [x] 鏤空駕駛室加入斜面玻璃、雨刷、座椅、操縱桿與坐姿操作員，LOD0／LOD1 可透過玻璃看到室內。
- [x] 完成 `public/models/tower-crane.glb`、`tower-crane-lod1.glb`、`tower-crane-lod2.glb`。塔身由 20 個 2.8 m 標準節以 `InstancedMesh` 組裝。計入全塔節數，三級分別為 13,140／3,328／1,362 個三角面（含操作員）。
- [x] 小車半徑直接取 `j[1]`，修正舊模型多出的 1.2 m。三級共用迴轉、小車、吊鉤與鋼索接點，依 `j[0..4]` 更新姿勢與貨物。高畫質以 8 m 參考長度的投影尺寸選擇 LOD，縮至低於 32 px 切入 LOD2，放大至 44 px 切回。
- [x] Blender 檢查主臂輪廓、操作員、滑輪與爬梯。自動測試驗證全塔面數、各級樞軸、鋼索端點、吊掛貨物與選取目標。
- [x] P1 頂升與附著動畫完成：標準節與附著件由板車送至堆置墊、吊上引進軌道、油缸連續頂升加節鎖固，以及附著框與附著桿安裝（`src/render/models/craneRig.ts`、`craneParts.ts`，含套架三級 LOD、材質合併與塔身即時節數）。
- [x] P2 組立件拆分完成：`tools/blender/tower-crane.py` 拆出 `jib_1`／`jib_2`／`jib_3`、`counter_jib`、`ballast_1`／`ballast_rest`（三級 LOD 面數 12,140／3,128／1,374，Demo draw call 29/30），並由 `towerCraneAsset.ts` 與 `crane.ts` 依 `ASM` 位元逐步顯示，搭配 `craneRig.ts` 基礎五階段漸進幾何。P3 爬升框／爬升梁待補（見 `docs/TOWER_CRANE.md`）。
- [ ] 用瀏覽器 GPU 驗證三級切換時的畫面、閃爍及幀率。

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/tower-crane.py -- assets/blender/tower-crane.blend public/models/tower-crane.glb
```

## 市區車輛 V1

- [x] 重做轎車、休旅車、計程車、廂型車、公車與機車。六種車型使用無品牌外觀，保留各自的車身比例、輪拱和燈具。計程車與公車近景有透明車窗、簡化內裝及駕駛，計程車有車頂燈牌，公車有車門及路線顯示窗，機車有騎士與可轉動的前叉。
- [x] 依原廠外觀照片重做轎車、休旅車與廂型車的車身比例。轎車保留低引擎蓋、斜車柱與獨立行李廂，休旅車使用較高的前保桿、延伸到尾門的車頂與深色輪拱護板，廂型車有短引擎蓋、封閉貨艙側板與對開尾門。三款各有頭尾燈、保桿和輪圈造型，沿用不透明反光車窗。參考 [Toyota Camry 型錄](https://www.toyota.com/content/dam/toyota/brochures/pdf/2025/my25-camry-ebrochure.pdf#page=4)、[Toyota RAV4 原廠照片](https://media.toyota.co.uk/images/rav4-exterior-static-2023-current/)、[Ford Transit Custom 原廠照片](https://www.ford.co.uk/vans-and-pickups/transit-custom/gallery)。
- [x] 三級 LOD 共用轎車、休旅車及廂型車的車頂、引擎蓋與尾部輪廓。略收平車頂與引擎蓋，減少車門鼓度及保桿轉角的弧度，保留窗柱斜度與輪拱。以 Blender 查看前視斜角、側面和後視斜角，並從匯出的三級模型量測各車型的車頂、車頭與尾部高度。
- [x] 原檔為 `assets/blender/city-traffic.blend`。每款匯出 `city-<車型>.glb`、`city-<車型>-lod1.glb`、`city-<車型>-lod2.glb`，以 meshopt 壓縮。中景以不透明頂點色呈現車窗，遠景保留車型輪廓與燈具。車輪每輛使用一個 `InstancedMesh`。
- [x] 接入三級非同步切換。高畫質以車長的參考投影尺寸選級，低於 36 px 切入 LOD2，放大至 48 px 切回。三級維持前輪轉向、滾動、選取、夜間頭尾燈和煞車燈。
- [x] 自動測試計入全部車輪，驗證三級輪軸對齊、切換及轉向中滾動。測試採樣最大胎面離地小於 7 mm。Blender 查看三級外觀，並對載入的網格檢查直行及左右轉向的共面重疊。
- [ ] 用瀏覽器 GPU 驗證路上行駛、遠景辨識度、閃爍與幀率。

| 市區車型 | LOD0 | LOD1 | LOD2 |
|---|---:|---:|---:|
| 轎車（sedan） | 2,740 | 1,604 | 774 |
| 休旅車（suv） | 2,784 | 1,584 | 778 |
| 計程車（taxi） | 2,858 | 1,106 | 682 |
| 廂型車（van） | 2,668 | 1,456 | 700 |
| 公車（bus，含後軸雙胎） | 2,962 | 1,626 | 846 |
| 機車（motorcycle，含騎士） | 1,468 | 886 | 646 |

```sh
blender --background --factory-startup --python-exit-code 1 --python tools/blender/city-traffic.py -- assets/blender/city-traffic.blend public/models
```

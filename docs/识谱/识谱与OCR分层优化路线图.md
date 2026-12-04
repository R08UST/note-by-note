# 识谱（OMR）与谱面 OCR 分层优化路线图

> Note by Note（钢琴练习站）识谱模块的长期演进文档。建立日期：2026-12-04（Asia/Shanghai）。  
> 关联文档：[scoredit 上游问题收集](./scoredit-上游问题收集.md)  
> 涉及模块：`src/omr/*`、`src/ui/ScoreImport.tsx`、`src/score/mxl.ts`、`src/score/expressionWords.ts`、`server/api.mjs`

---

## 一、目标架构：入口分层分流

将乐谱输入按底层结构拆成三条独立通道，**能零模型直解的不走神经网络，能直提矢量文字的不跑图像 OCR**：

```text
用户选择 / 拖入文件（PDF / 图片 / 乐谱工程文件）
  ├─ 乐谱原格式（.musicxml / .mxl / .mid / 待扩充 .mscz / .mscx / .abc）
  │    └─ 直接解析入库（0 模型，零误差）
  ├─ 通道 A：矢量乐谱 PDF（含音乐字体或内嵌 MusicXML 附件）
  │    └─ scoredit 字节级探测 -> 零模型百毫秒直解 -> 质量守门 / 异常支持手动降级
  ├─ 通道 B：非标/转曲矢量 PDF（无已知音乐字体或直解失败，但含原生文本层）
  │    └─ pdf.js 零模型直提标题/速度/力度/表情词 + homr-web（关闭 32 MB RapidOCR）
  └─ 通道 C：纯扫描套壳 PDF / 手机拍谱照片
       └─ 乐谱预检 -> 实拍去阴影/纠偏预处理 -> 视觉 OMR（homr-web / 可选服务端精识）+ 文本/表情提取 -> 原图对照与轻量校对
```

---

## 二、当前基线（截至 2026-12-04）

### 已落地能力

- **通道 A 矢量 PDF 零模型直解（commit `967a19e`）**：通过 `scoredit`（MIT，当前锁定 `1d7f586`）在 [vectorPdf.ts](../../src/omr/vectorPdf.ts) 实现 `isScorePdf()` 毫秒级嗅探与 `loadScoreAsync()` 直解，绕开 245 MB `homr`/`RapidOCR` 模型下载；不仅覆盖 SMuFL（MuseScore/Dorico），还兼容 LilyPond（Emmentaler）、旧版 Finale/Sibelius（Sonata/Maestro/Opus）及 PDF/A-3 内嵌 MusicXML，并已接入 [OmrTab.tsx](../../src/omr/OmrTab.tsx) 与 [ScoreImport.tsx](../../src/ui/ScoreImport.tsx)。
- **下游渲染兼容加固**：[mxl.ts](../../src/score/mxl.ts) 新增 `rescaleRoundedTuplets()`，修复质数连音（11/13/17/19 等）在固定 `divisions=10080` 下取整导致的 OSMD/VexFlow 崩溃；[OmrTab.tsx](../../src/omr/OmrTab.tsx) 展示预览渲染错误 `renderError`。
- **视觉通道基础修补**：[repairVoiceTiming.ts](../../src/omr/repairVoiceTiming.ts) 自动修复 `homr` 漏 `<backup>` 造成的声部错位；[overfullMeasures.ts](../../src/omr/overfullMeasures.ts) 标出超拍可疑小节（`suspectBars`）。
- **上游问题追踪**：[scoredit-上游问题收集.md](./scoredit-上游问题收集.md) 已记录斜体小节号误判连音与质数连音取整两项复现与 PR 方案。

### 当前主要短板

| 模块 | 现状与问题 | 对应源码 |
| :--- | :--- | :--- |
| **通道 B（混合通道）** | 尚未实现：`isScorePdf` 返回 `false` 或直解失败后，即使 PDF 自带矢量文本层，仍会下载 32 MB `RapidOCR` 猜文字 | [vectorPdf.ts](../../src/omr/vectorPdf.ts)、[session.ts](../../src/omr/session.ts) |
| **`textMarks.ts` 映射** | BPM 正则仍写死 `/^(?:[♩♪♫q])\s*\.?\s*=\s*(\d{2,3})$/iu`（`PP-OCRv6` 几乎不匹配）；丢弃 `rit./accel./cresc./dim.`；所有记号静音堆在第 1 小节 `offset=0` | [textMarks.ts](../../src/omr/textMarks.ts)、[expressionWords.ts](../../src/score/expressionWords.ts) |
| **通道 A 守门与交互** | 未屏蔽斜体小节号假连音（会打乱练琴判分）；直解异常时无法一键切回视觉模型重识；PDF 缩略图直接塞进 `<img>` 裂图；单份多页 PDF 无法选页码范围 | [OmrTab.tsx](../../src/omr/OmrTab.tsx)、[pdfPage.ts](../../src/omr/pdfPage.ts) |
| **校对闭环** | 仅列出 `suspectBars` 小节号，无原图对应行对照，也无法在页面内修正错音/调号/时值 | [OmrTab.tsx](../../src/omr/OmrTab.tsx)、[pageGeometry.ts](../../src/omr/pageGeometry.ts) |
| **通道 C 实拍预处理** | 无去阴影/光照均衡/纠偏预处理，也未做非乐谱前置拦截 | [pageImage.ts](../../src/omr/pageImage.ts)、[readPage.ts](../../src/omr/readPage.ts) |

---

## 三、分阶段演进清单

### 里程碑 1（P0）：补齐通道 B + 重构 `textMarks` + 加固通道 A

> 目标：零外部新依赖，1–2 天内把现有三条通道的主干补齐，消除最影响练琴体验的硬伤。

- [x] **1.1 重构 [textMarks.ts](../../src/omr/textMarks.ts)（文字与表情层修复）**
  - 放宽视觉 OCR 速度正则，兼容 `= 96`、`d=96`、`J=96`、`1=96`、`♩.=84` 等 `PP-OCRv6` 常见输出，并限制合理 BPM 区间（`24–280`）防误伤页码/小节号。
  - 接通 [expressionWords.ts](../../src/score/expressionWords.ts) 的 `readWords()`，放行 `rit.`、`accel.`、`a tempo`、`cresc.`、`dim.` 等表情术语。
  - 根据 `ReadText` 的 `(x0, y0, staff)` 映射到对应小节而非全堆在第 1 小节，并生成有声 `<sound tempo="..."/>` 与标准 `<dynamics>` 标签，驱动下游示范演奏与 BPM 滑块。
  - 补全对应单测 [textMarks.test.ts](../../src/omr/textMarks.test.ts)。
- [x] **1.2 新建 [pdfTextLayer.ts](../../src/omr/pdfTextLayer.ts)（通道 B：矢量文本零模型直提）**
  - 利用已安装的 `pdfjs-dist` 调用 `page.getTextContent()` 探针：当 PDF 不走通道 A 但含有效矢量文本层时，直接提取曲名（页眉最大字号）、作曲家、BPM（含 SMuFL `U+ECA5` 与普通文本）、力度与表情词。
  - 走通道 B 时向 `homr-web` 传 `ocr: false` 与 `textLayer`，跳过 32 MB RapidOCR 模型下载与推理，识别结束后把矢量文字层提取的记号合并写入 MusicXML。
- [x] **1.3 加固通道 A 守门与交互体验**
  - **假连音防御**：新增 [falseTuplets.ts](../../src/omr/falseTuplets.ts) 接入 `vectorPdf.ts` 后处理——当含 `<time-modification>` 的小节中 `actual-notes` 与当前小节号吻合，且剥离连音后各声部总时值严格满拍而加上后错拍时，自动剥离假连音并还原精确 `<duration>`（同时保留对 `scoredit` 上游提 PR 的记录）。
  - **选文件即时预探测**：`onFiles` 时执行 `probeOmrFile()` 探测，立即展示通道徽章（`矢量直解 · 免模型` / `文本直提 · 免文字模型` / `视觉识谱`），并动态调整 32 MB OCR 提示文案。
  - **手动降级重试**：在 [OmrTab.tsx](../../src/omr/OmrTab.tsx) 矢量直解结果区提供「改用视觉模型重识」按钮，应对冷门字体映射异常。
  - **修复 PDF 缩略图与单 PDF 选页**：[pdfPage.ts](../../src/omr/pdfPage.ts) 新增低开销 `renderThumb()` 替换对 PDF 文件的直接 `URL.createObjectURL`；支持对单份多页 PDF 选择需要识别的页码范围（如 `1-2`）。

---

### 里程碑 2（P1）：盘活 `scoredit` 隐藏红利——校对闭环与多格式导入

> 目标：打通「识谱 90% 准 → 人工 10 秒修到 100%」的最后一公里，同时扩展原生乐谱格式导入减少不必要的 PDF 反解。

- [x] **2.1 `suspectBars` 原图行裁剪对照（Source Crop）**
  - 新增 [sourceCrops.ts](../../src/omr/sourceCrops.ts)，利用 [readPage.ts](../../src/omr/readPage.ts) 返回的 `staffs`/`crop` 与 [pageGeometry.ts](../../src/omr/pageGeometry.ts) 的 `systemRows()` 实时裁出小体积 JPEG 系统条并对齐合并后的小节区间。
  - 点击超拍/可疑小节胶囊时，在预览谱或校对编辑器上方展示原图对应行裁剪条，方便对照排查节奏和错音。
- [x] **2.2 接入轻量校对编辑模式**
  - 新增 [ScoreProofreadEditor.tsx](../../src/omr/ScoreProofreadEditor.tsx) 懒加载 `scoredit`（`createScoreViewer(..., { editable: true })` + `setLocale('zh')`），在 [OmrTab.tsx](../../src/omr/OmrTab.tsx) 提供「校对编辑 / 完成校对」切换，实时同步修改回 MusicXML 并直接流向「用这首练习」与「保存到曲库」。
- [x] **2.3 扩充 [ScoreImport.tsx](../../src/ui/ScoreImport.tsx) 支持 `.mscz` / `.mscx` / `.abc`**
  - 在 [mxl.ts](../../src/score/mxl.ts) 扩展 `isDirectScoreFileName()` 与 `readScoreFile()`，通过 `scoredit.loadScore()` 直接读取 MuseScore 2–4 工程文件与 ABC 乐谱并序列化为 MusicXML 入库，同时在 `ScoreImport` 接入通道 B 跳过 32 MB RapidOCR。

---

### 里程碑 3（P1/P2）：通道 C 手机拍谱预处理与视觉文字层升级

> 目标：显著提升手机暗光/倾斜拍谱与低质量扫描件的识别可用性，同时不损伤原本干净的电子渲染图。

- [ ] **3.1 新增 `src/omr/preprocess.ts`（实拍专用预处理管线）**
  - **触发条件隔离**：先检测背景亮度均匀度与纸底色偏，仅对实拍照片/暗底扫描触发，干净白底 PDF 渲染图跳过。
  - **自适应背景除法**：大核平滑估计背景光照场并归一化，消除台灯暗角、书页折痕阴影与黄光偏色。
  - **自动倾角纠偏（Deskew）**：基于水平投影方差校正 ±5° 内拍摄倾斜（后续可按需增加 4 角透视裁剪交互）。
  - **非乐谱前置拦截**：利用 `scoredit/scan-detect` 的零模型 `looksLikeSheetMusic()` 在下载 213 MB `homr` 模型前拦截非乐谱图片或纯文字封面页。
  - **放大插值策略谨慎验证**：[readPage.ts](../../src/omr/readPage.ts#L8-L10) 注明 [pageImage.ts](../../src/omr/pageImage.ts) 原先用最近邻放大是为避免 bicubic 振铃影响 `homr` 细谱线分割；改造时需将「OCR 文字区域高质量平滑放大」与「`homr` 音符分割缩放」解耦，并对后者先做真实窄图 AB 评测。
- [ ] **3.2 视觉文字层升级（替换不适配音乐的 `PP-OCRv6_small`）**
  - 对纯图片/扫描件按「页眉区 + 谱间带」分区识别。
  - 评估两条路径并择优落地：
    - 端侧轻量拉丁/斜体友好方案（如 `Tesseract.js` 拉丁包或 `TrOCR-small` 懒加载）；
    - 默认关闭的可选联网增强开关（轻量多模态模型，前端 0 体积），专用于暗光歪斜拍谱提取标题、BPM、调拍号、表情词与和弦，并反向校验 `homr` 输出。

---

### 里程碑 4（P2，按需排期）：突破 `homr` 音符识别引擎上限

> 目标：针对复杂多声部古典扫描谱（IMSLP 等），提供端侧模型之外的高精度选项。

- [ ] **4.1 `server/` 可选高精度识谱接口**
  - 在现有 [server/api.mjs](../../server/api.mjs) 旁按需挂载同样为 AGPL-3.0 的无头 **Audiveris 5.11 CLI** 服务（干净扫描谱准确率显著高于 `homr`，完整保留连音线、力度、踏板与跳房子），前端以显式授权开关调用。
- [ ] **4.2 持续跟进下一代钢琴大谱表序列模型**
  - 跟踪支持语法受限解码（杜绝小节拍数溢出）的端到端模型（如 **Transcoda** / **OLiMPiC** 生态）向 ONNX Runtime Web 的迁移可行性。
  - 按需评估 `scoredit` 实验性扫描通道（oemer 蒸馏 7 MB 模型）作为低配移动端快速预览的可行性。

---

## 四、长期回归验证原则

每次改动识谱/OCR 通道时，按以下四类样例做固定回归（版权谱不提交仓库，仅记录特征与指标）：

1. **现代 SMuFL 矢量 PDF**（MuseScore 4 / Dorico）：确认 0 模型直解、耗时 < 500 ms、0 崩溃、无假连音。
2. **传统字体矢量 PDF**（Finale Maestro / Sibelius Opus / LilyPond）：重点验证小节号不误判连音、质数连音正常渲染、标题/力度完整。
3. **转曲/非标矢量 PDF**（无已知音乐字体但含文本层）：确认走通道 B，跳过 32 MB RapidOCR，且曲名/BPM/表情词写入正确小节并生效。
4. **手机实拍图与古籍扫描 PDF**：验证 `overfullMeasures` 数量、`repairVoiceTiming` 修复数、BPM 与表情词识别召回率。

---

## 五、变更记录

| 日期 | 里程碑 / 事项 | 说明 |
| :--- | :--- | :--- |
| 2026-12-01 | 初版分层方案调研 | 确立入口分层与通道 A/B/C 架构思路 |
| 2026-12-04 | 通道 A 上线（`967a19e`） | 接入 `scoredit` 零模型直解矢量 PDF，增加 `rescaleRoundedTuplets` 与预览报错提示，建立上游问题收集表 |
| 2026-12-04 | 建立长期路线图文档 | 创建本文档，拆分里程碑 1–4 作为长期维护清单 |
| 2026-12-04 | 完成里程碑 1（P0）与里程碑 2（P1） | 落地 `textMarks` 重构、`pdfTextLayer` 通道 B、`falseTuplets` 假连音守门、入口三通道预探测与 PDF 缩略图/选页、`sourceCrops` 原图对照、`ScoreProofreadEditor` 校对编辑以及 `.mscz/.mscx/.abc` 导入 |

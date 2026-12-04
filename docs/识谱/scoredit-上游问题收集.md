# scoredit 上游识别问题收集（待提 PR）

用于记录在本地测试矢量 PDF 乐谱时发现的 [`hikashop-nicolas/scoredit`](https://github.com/hikashop-nicolas/scoredit) 识别或导出问题，攒够复现样例后统一整理给上游提 Issue / PR。

当前锁定版本：`github:hikashop-nicolas/scoredit#1d7f586`。

---

## 记录模板

每次遇到新的识别出错 PDF，按下面字段追加一条：

- **样例特征**：导出软件 / 字体 / 拍号 / 页数（避免把有版权的原 PDF 提交进仓库，留特征与最小复现描述即可）
- **错误现象**：具体哪一小节、哪个声部读错了
- **上游定位**：`scoredit` 对应的源码文件与函数
- **拟提 PR 方案**：建议的修复思路与单测要点
- **本地临时处理**：本项目里是否已做绕过，以及上游合入后能否删掉

---

## 已收集问题

### 1. 斜体小节号被误识别为连音数字（Tuplet）

- **样例特征**：`The-Swan-piano-accomp.pdf`（Finale `.mus` 经 Acrobat Distiller 9.5.5 导出，音乐字体 `Maestro`，文字字体含 `TimesNewRomanPS-ItalicMT`，6/4 拍，3 页，无扫描图）。每逢奇数小节（第 3、5、7、9、11、13、15、17、19、21 小节）在第一行谱上方印有斜体小节号。
- **错误现象**：第 3、5、7、9、11、13、15、17、19、21 小节被误加了 `3/2`、`5/4`、`7/4`、`9/8`、`11/8`、`13/8`、`15/8`、`17/16`、`19/16`、`21/16` 连音标记；原本满拍的 6/4 小节节奏被打乱。
- **上游定位**：`src/formats/pdf/notation.ts` 的 `tuplets()`（编译后在 `dist/formats/pdf/notation.js` 第 1095–1161 行）：
  ```js
  for (const t of page.texts) {
    const m = /^(\d{1,2})(?::(\d{1,2}))?$/.exec(t.str);
    if (!m || !t.italic) continue;
    ...
  }
  ```
  只要页面上出现 1–2 位斜体纯数字，且纵坐标在某行五线谱上下 `9 * st.space` 内，就会被当作连音数字强行匹配附近音符。
- **拟提 PR 方案**：
  1. 过滤最上方谱表（`k === 0`）上方、位于小节左端（靠近 `m.x0`）且数值与累计小节序号一致（或全曲呈递增规律）的斜体数字——这是 Finale / Sibelius / Dorico 常见的小节号排版。
  2. 连音判定应检查“加连音后是否让本小节总时值更接近拍号”，若原小节在未加连音时已经严格符合拍号，且该数字既不在连音括号内也不在符杠正中，则不应强行改成连音。
  3. 补充带斜体小节号的矢量 PDF 回归单测。
- **本地临时处理**：已在 [falseTuplets.ts](../../src/omr/falseTuplets.ts) 实现数学时值守门并接入 [vectorPdf.ts](../../src/omr/vectorPdf.ts)，仅在 `actual-notes` 等于小节号且剥离后恰好恢复拍号满拍时自动清理假连音；上游修好后可继续保留作为兜底。

### 2. 质数连音（11/13/17/19 等）在固定 `DIV = 10080` 下四舍五入，导致 OSMD / VexFlow 崩溃

- **样例特征**：任何导出包含 11 连音、13 连音、17 连音、19 连音等（`actual-notes` 含 > 7 的质因子）的 MusicXML（上面的 `The-Swan-piano-accomp.pdf` 第 11、13、17、19 小节触发了此问题）。
- **错误现象**：`scoredit` 写出 `<divisions>10080</divisions>`，例如 11 连音十六分音符（`2520 * 8 / 11 = 1832.727...`）被四舍五入写成 `<duration>1833</duration>`。下游 OpenSheetMusicDisplay 1.9.7 / VexFlow 按 `(duration / (4 * divisions)) * (actual / normal)` 反算原始时值时得到非 2 次幂分数（`6721 / 107520 ≠ 1/16`），整首谱面报错拒绝渲染：
  `[RuntimeError] BadArguments:Invalid note initialization object: {}`
- **上游定位**：`src/formats/pdf/read.ts` 的 `const DIV = 10080` 及写 `<duration>` 时的取整逻辑。
- **拟提 PR 方案**：
  - 导出 MusicXML 前扫描全曲（或逐小节）出现过的 `tuplet.actual`，将 `DIV` 取 `10080` 与所需质因子的最小公倍数（或仅对含非整除连音的小节临时放大 `<divisions>` 并在下一小节恢复），确保所有连音 `<duration>` 都是精确整数。
  - 补充 11 连音 / 13 连音导出的 `<duration>` 精确性单测。
- **本地临时处理**：已在 [mxl.ts](../../src/score/mxl.ts) 的 `normalizeForOsmd()` 中实现 `rescaleRoundedTuplets()` 兜底；上游修好后仍可保留作为对其它第三方 MusicXML 导出器的兼容。

# pixel-snap-crop

像素级边界吸附无损裁剪工具。Tauri 2 + React + TypeScript 实现，输出绿色单文件，无安装程序。

## 功能

- 打开 PNG / JPEG / BMP / GIF / TIFF / WebP 图像
- 矩形裁剪框：拖拽四边与四角调整（窗口缩放式光标），框本身不可整体拖动
- 干净像素边界吸附：跳过半透明 / 抗锯齿过渡带，框线落在最外侧的干净像素上；吸附范围与颜色差阈值可调
- 自动识别边界：透明图按 alpha 识别，不透明图按四角背景色识别
- 自动调整边界：检测拼图 / 表格的分隔缝，四边吸附到最近的真实线；不假设行高列宽相等，字幕文字带不会被误判为分隔线
- 视图操作：Ctrl + 滚轮缩放（最近邻，最高 4000%）、空格拖拽平移、方向键平移（Shift 加速）、像素网格（≥4x）、适应窗口 / 实际大小
- 撤销 / 重做（30 步）
- Rust 端整数像素裁剪，保留 alpha，导出 PNG

## 开发

```bash
npm install
npm run tauri dev
```

## 构建

```bash
npm run build     # 前端构建 + 类型检查
npm test          # 算法单元测试
npx tauri build   # 绿色单文件
```

构建产物为 `src-tauri/target/release/pixel-snap-crop.exe`。打包（MSI / NSIS）已关闭，不产生安装程序。

## 架构

| 文件 | 职责 |
|---|---|
| `src/snap.ts` | 纯函数吸附算法：边界线检测、锁存、内容边界识别 |
| `src/gridDetect.ts` | 网格分隔缝检测：阶跃投影 + 覆盖率 + 孤立脊判定 |
| `src/useCropCanvas.ts` | canvas 交互状态机：绘制、拖拽、平移、缩放、网格渲染 |
| `src/App.tsx` | 工具栏、状态栏、撤销栈、命令调用 |
| `src-tauri/src/commands.rs` | 文件对话框、图像解码、整数像素裁剪、PNG 导出 |
| `src-tauri/src/image_state.rs` | 当前图像在本机的内存状态 |

## 算法要点

### 边界吸附

对每条候选边界位置，逐行计算相邻像素 RGB 差，统计沿边覆盖率与中位色差。
只有覆盖率与色差同时达标的线才被视为合法边界；吸附后进入"锁存"状态，
小幅移动不会脱离锁点，直到拖出保持范围；渐变带会被向内推到底部干净像素。

### 网格检测

1. 逐行 / 逐列计算 1px 阶跃中值 `step[p]` 与超阈值占比 `cov[p]`
2. 噪声底取全图阶跃的中位数，阈值 `tau = median + 4 * MAD`
3. 候选必须满足 `step >= tau` 且 `cov >= 0.58`（贯穿全图）
4. 剔除宽于 4px 的簇（字幕笔画、图案边缘）
5. 剔除孤立度不足的峰（峰值须明显高于邻近 ±4px）
6. 不做等距晶格假设，行高列宽不均匀的拼图同样适用

## 已知限制

- JPEG 按解码后像素重编码，不做 MCU 对齐的 bit-exact 裁剪
- 不保留 EXIF 方向与 ICC Profile
- GIF 只读取首帧

## 测试

全部用例使用代码合成的像素数据，不依赖外部图片文件：

- `src/snap.test.ts`：抗锯齿跳过、锁存迟滞、渐变带外推、内容边界识别
- `src/snap.grid.test.ts`：贯穿线吸附与误吸附防护
- `src/gridDetect.test.ts`：非均匀行高拼图的缝检测与四边吸附

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 发布。

```
Copyright 2026 Hrecer

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

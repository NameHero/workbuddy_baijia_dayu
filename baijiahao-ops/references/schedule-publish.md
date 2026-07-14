# 百家号定时发布

## 概述

在百家号编辑页 `https://baijiahao.baidu.com/builder/rc/edit?type=news` 完成定时发布。点击页面底部「定时发布」按钮，弹出定时弹窗，依次设置日期、小时、分钟，然后提交。

## 命令

```bash
NODE_OPTIONS="" node index.js publish article \
  --title "文章标题" \
  --content-file ./article.md \
  --cover ./cover.png \
  --schedule "2026-06-23T07:00:00" \
  --strip-title
```

## 参数

| 参数 | 必填 | 默认值 | 说明 |
|------|------|--------|------|
| `--title` | ✅ 是 | - | 文章标题 |
| `--content` 或 `--content-file` | ✅ 是 | - | 正文（Markdown 自动渲染富文本） |
| `--cover` | ✅ 是 | - | **定时发布必须传封面**，否则弹窗无法正确弹出 |
| `--schedule` | ✅ 是 | - | ISO 8601 时间，如 `2026-06-23T07:00:00` |
| `--strip-title` | 否 | false | 从正文中去除与标题匹配的行 |
| `--headless` | 否 | false | 无头模式 |
| `--draft` | - | - | 与 `--schedule` 互斥，存草稿 |

## 交互流程

1. 进入编辑页，填写标题、正文（UEditor API）、上传封面
2. 滚动到底部，点击「定时发布」按钮
3. 弹窗出现，含三个 `cheetah-select` 下拉：日期、小时、分钟
4. 依次设置三个下拉值
5. 点击弹窗内「定时发布」按钮提交
6. URL 跳转到 `/builder/rc/clue` 表示提交成功

## 弹窗 DOM 结构

```
.cheetah-modal.cheetah-modal-confirm
  ├── .cheetah-modal-body
  │   ├── .select-wrap (日期)
  │   │   └── .cheetah-select
  │   │       └── .cheetah-select-selector
  │   │           └── span.cheetah-select-selection-item  ← 显示 "6月22日"
  │   ├── .select-wrap (小时)
  │   │   └── .cheetah-select → selection-item  ← 显示 "19点"
  │   └── .select-wrap (分钟)
  │       └── .cheetah-select → selection-item  ← 显示 "17分"
  ├── .cheetah-modal-footer
  │   ├── button "取消"
  │   └── button.cheetah-btn-primary "定时发布"  ← 必须点这个
```

## 关键技术点

### 1. cheetah-select 虚拟滚动选择器

百家号使用 Ant Design 风格的 `cheetah-select`（实际是 Ant Design Select 的封装），下拉列表采用虚拟滚动，只渲染可见区域的选项。

**关键问题**：打开下拉时，焦点不在列表第一项，键盘 `Home`/`ArrowUp N次` 无法保证回到列表顶部。如果用绝对定位（Home→ArrowDown N），ArrowDown 会从当前位置偏移，导致选错值。

### 2. 相对键盘导航策略（v1.5.1 修复）

**正确做法**：读取当前选中值 → 计算与目标的差值 → ArrowUp/ArrowDown 精确步数。

```javascript
// 读取当前选中值（从 selection-item 文本提取数字）
const currentHour = parseInt(hourTrigger.text.replace(/[^0-9]/g, ''), 10);

// 计算差值并导航
const diff = targetNum - currentNum;
if (diff > 0) {
  for (let i = 0; i < diff; i++) await page.keyboard.press('ArrowDown');
} else if (diff < 0) {
  for (let i = 0; i < -diff; i++) await page.keyboard.press('ArrowUp');
}
await page.keyboard.press('Enter');
```

**验证案例**：
- 默认 19点，目标 7点 → ArrowUp 12次 → ✅ 正确选到 7点
- 旧方案（Home→ArrowDown 7次）会选到 1点（因为 19+7=26%24=2，再偏移到1点）

### 3. 默认时间规律

百家号定时发布弹窗的默认时间：**当前时间 + 1 小时**（分钟不变）。

例如当前是 17:47，弹窗默认值是 18:47（同日，因为 +1 小时不会跨日，除非接近 23:59）。

### 4. 文本格式

| 选择器 | 显示格式 | 示例 |
|--------|----------|------|
| 日期 | `M月D日` | "6月22日" |
| 小时 | `H点` | "19点" |
| 分钟 | `M分` | "17分" |

分钟按 5 分钟步进（00, 05, 10, ..., 55），传入非 5 倍数的分钟值会向下取整。

### 5. evaluate 滚动 + getByText 兜底

`selectVirtualOption` 函数优先用 `page.evaluate` 滚动虚拟列表到目标位置，找到选项后用 `page.mouse.click` 点击。如果 evaluate 没找到，再用 `page.getByText` 查找。两者都失败才用相对键盘导航兜底。

## 时间限制

- 定时时间必须在**当前时间后 1 小时 ~ 7 天内**
- 超出范围会被平台拒绝
- 传入 `2026-06-23T07:00:00` 时，确保当前时间不超过 `2026-06-22T06:00:00`

## 失败降级

`schedulePublish` 内部用 try/catch 包裹，失败时自动调用 `saveDraft` 保存草稿：

```javascript
try {
  await schedulePublish(page, opts.schedule);
  return { success: true, action: 'scheduled', ... };
} catch (scheduleErr) {
  process.stderr.write(`[error] 定时发布失败: ${scheduleErr.message}\n`);
  process.stderr.write('[info] 降级为保存草稿...\n');
  await saveDraft(page);
  return { success: true, action: 'draft', ... };
}
```

## 测试脚本

`scripts/schedule-publish-test.js` 封装了完整的测试流程，失败时自动降级为草稿：

```bash
node scripts/schedule-publish-test.js \
  --title "测试标题" \
  --content-file ./article.md \
  --cover ./cover.png \
  --schedule "2026-06-23T07:00:00"
```

退出码：
- `0` - 定时发布成功
- `1` - 定时发布失败但草稿保存成功
- `2` - 完全失败

## 已知问题

- **封面必填**：定时发布必须传 `--cover` 参数，否则弹窗可能无法正确弹出
- **网络抖动**：上传封面时偶发 `filechooser` 超时，代码会自动降级为 `setInputFiles` 直接上传
- **自动保存**：百家号编辑器本身有自动保存机制，即使不点「存草稿」按钮，内容也不会丢失

## 调试技巧

1. **弹窗调试截图**：失败时会保存 `bjh-modal-debug.png`，可查看弹窗实际状态
2. **日志关键字**：
   - `[info] 找到小时下拉: "19点"` — 当前值识别
   - `[debug] 相对键盘导航: 当前=19, 目标=7, 差值=-12` — 导航计算
   - `[info] ✅ 小时正确: 7点` — 验证通过
3. **非 headless 模式**：调试时去掉 `--headless`，可观察浏览器实际操作

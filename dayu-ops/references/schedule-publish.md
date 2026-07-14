# 大鱼号定时发布

## 概述

在大鱼号 dashboard `https://mp.dayu.com/dashboard/index` 点击「发布内容 → 图文」进入编辑器，完成内容填写后勾选「定时发布」radio，弹出 bootstrap-datetimepicker 日历选择器，依次选择日期、小时、分钟，然后点击「发表」提交。

## 命令

```bash
NODE_OPTIONS="" node index.js publish article \
  --title "文章标题" \
  --content-file ./article.md \
  --schedule "2026-06-23T07:00:00" \
  --strip-title
```

## 参数

| 参数 | 必填 | 默认值 | 说明 |
|------|------|--------|------|
| `--title` | ✅ 是 | - | 文章标题（5~50字） |
| `--content` 或 `--content-file` | ✅ 是 | - | 正文（Markdown 自动渲染富文本） |
| `--schedule` | ✅ 是 | - | ISO 8601 时间，如 `2026-06-23T07:00:00` |
| `--strip-title` | 否 | false | 从正文中去除与标题匹配的行 |
| `--headless` | 否 | false | 无头模式 |
| `--draft` | - | - | 与 `--schedule` 互斥，存草稿 |

> 注：大鱼号不需要 `--cover` 参数，封面会从正文中提取首图。

## 交互流程

1. 导航到 dashboard，点击「发布内容」按钮展开下拉菜单
2. 选择「图文」菜单项进入编辑器
3. 填写标题、正文（UEditor API）
4. 滚动到「其他设置」区域，勾选「定时发布」radio
5. 日期选择器出现，点击触发 datetimepicker 日历
6. 在日历中点击目标日期 → 视图自动切换到小时
7. 点击目标小时 → 视图自动切换到分钟
8. 点击目标分钟 → 日历关闭，input 值已填入
9. 设置信息来源为「AI生成」，选择单封面模式
10. 点击「发表」按钮 → 弹出「确认发表」对话框
11. 点击「确认发表」→ URL 跳转到 `/dashboard/contents` 表示成功

## DOM 结构

### 其他设置区域

```
.article-write_box-form-filed-other
  ├── .article-write_radio (UC分润提示)
  ├── .article-write_radio (推广微信公众号)
  ├── .article-write_radio (定时发布)
  │   ├── .w-radio[data-spm-click]  ← 点击此 radio
  │   └── .widgets-tips (说明文字)
  └── .article-write_radio (style="display:none")
      └── .widgets-datepicker-m  ← 勾选 radio 后显示
          ├── input.widgets-datepicker-m_input  ← 显示日期时间值
          ├── img.widgets-datepicker-m_icon
          └── .widgets-datepicker-m_mask
```

### datetimepicker 日历

```
.datetimepicker.dropdown-menu (visible)
  ├── .datetimepicker-days (block)  ← 日期视图
  │   ├── thead (月份导航)
  │   └── tbody td.day  ← 点击目标日格
  ├── .datetimepicker-hours (none)  ← 小时视图（选日期后显示）
  │   └── tbody td.hour  ← 点击目标小时
  ├── .datetimepicker-minutes (none)  ← 分钟视图（选小时后显示）
  │   └── tbody td.minute  ← 点击目标分钟
  └── .datetimepicker-months/years (none)
```

## 关键技术点

### 1. 两个 datetimepicker 容器（陷阱）

**大鱼号页面有两个 `.datetimepicker.dropdown-menu` 容器**：
- 一个是**隐藏的模板**（`display: none`）
- 一个是**可见的实例**（`display: block`）

`document.querySelector('.datetimepicker.dropdown-menu')` 会返回第一个（隐藏的），导致所有视图检测失败。

**正确做法**：遍历所有容器，用 `getComputedStyle(c).display !== 'none'` 筛选可见的：

```javascript
const containers = document.querySelectorAll('.datetimepicker.dropdown-menu');
for (const c of containers) {
  const style = getComputedStyle(c);
  if (style.display !== 'none' && c.offsetParent !== null) {
    // 操作这个可见容器
  }
}
```

### 2. 两级时间选择（小时→分钟）

bootstrap-datetimepicker 的时间选择是两级流程：

1. **先选小时**（0~23）→ 视图自动切换到分钟
2. **再选分钟**（5分钟一档：00, 05, 10, ..., 55）
3. **两级都选完值才 commit 到输入框**
4. 只选小时不选分钟 → 值回退为默认

### 3. 分钟格式（v1.2.1 修复）

分钟视图中的文本格式是 `"H:MM"`（如 `"7:00"`），不是纯数字 `"0"`。必须匹配多种格式：

```javascript
const targetTexts = [
  `${hStr}:${mStrPadded}`,       // "7:00"
  `${hStrPadded}:${mStrPadded}`, // "07:00"
  `${hStr}:${mStr}`,             // "7:0"
  mStr,                           // "0"
  mStrPadded,                     // "00"
];
```

### 4. 日期选择逻辑（v1.2.1 修复）

旧代码有两段重复的日期选择逻辑，第一段会点击到隐藏的模板容器。修复后移除第一段，只保留可见容器版本。

### 5. datetimepicker 内部状态同步

视觉交互完成后，input 值已经正确（如 `"2026年06月23日 07:00"`），但 datetimepicker 内部 Date 对象可能未同步。提交时平台会读取内部 Date 对象，而非 input 值。

**同步方法**：通过 `page.evaluate` 调用 jQuery API 触发 `changeDate` 事件：

```javascript
await page.evaluate(() => {
  const $input = $('.widgets-datepicker-m_input:visible');
  if ($input.length && $input.data('datetimepicker')) {
    const dp = $input.data('datetimepicker');
    const val = $input.val();
    const m = val.match(/(\d{4})年(\d{2})月(\d{2})日 (\d{2}):(\d{2})/);
    if (m) {
      dp.setDate(new Date(m[1], m[2]-1, m[3], m[4], m[5]));
    }
  }
});
```

### 6. 默认时间规律

大鱼号定时发布的默认时间：**当前时间**（与点击 radio 的时刻一致）。

例如当前是 17:47，勾选「定时发布」后，input 默认值是 `2026年06月22日 17:47`。

### 7. 「确认发表」对话框

点击「发表」按钮后，平台会弹出「确认发表」对话框要求二次确认：

```
[对话框]
  └── button "确认发表"  ← 必须点击此按钮才会真正提交
```

代码用 `page.locator('button:has-text("确认发表")')` 等待并点击。如果 15 秒内未出现，说明 datetimepicker 内部状态未同步，提交被平台拒绝。

### 8. UEditor 正文设置

大鱼号使用 UEditor 富文本编辑器，通过 `window.UE.getEditor('editor').setContent(html)` 设置正文。

**自定义组件**（如图片插入按钮）必须用 `page.mouse.click(x, y)` 坐标操作，不能用 Playwright locator。

## 时间限制

- 定时时间必须在**当前时间后 ~ 7 天内**
- 传入 `2026-06-23T07:00:00` 时，确保当前时间不超过 `2026-06-23T07:00:00`
- 分钟会自动向下取整到 5 的倍数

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
  --schedule "2026-06-23T07:00:00"
```

退出码：
- `0` - 定时发布成功
- `1` - 定时发布失败但草稿保存成功
- `2` - 完全失败

## 已知问题

- **UEditor 加载延迟**：偶发 `window.UE` 未就绪，代码会重试等待
- **ui-loading 遮罩**：偶发遮罩层阻挡点击，代码会调用 `dismissOverlays` 处理
- **「发布内容」下拉菜单**：是两步操作，先点击展开菜单，再选「图文」

## 调试技巧

1. **日志关键字**：
   - `[debug] 日期 23 坐标: {"x":582,"y":669}` — 日期选择
   - `[debug] 点击日期后视图状态: {"daysDisplay":"none","hoursDisplay":"block"}` — 视图切换验证
   - `[debug] 选择时间后 input 值: 2026年06月23日 07:00` — 值正确性验证
   - `[info] datetimepicker 内部状态已同步 ✅` — 同步成功
   - `[info] 已点击"确认发表"` — 提交按钮已点击
2. **URL 跳转**：成功提交后 URL 跳转到 `https://mp.dayu.com/dashboard/contents`
3. **非 headless 模式**：调试时去掉 `--headless`，可观察浏览器实际操作

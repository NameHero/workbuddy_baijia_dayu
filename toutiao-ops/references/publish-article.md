# 文章发布

## 概述

通过浏览器自动化在 `https://mp.toutiao.com/profile_v4/graphic/publish` 完成图文文章发布，模拟真人操作避免被检测。

**支持 Markdown 富文本排版**：正文默认以 Markdown 格式解析，自动渲染为带标题、加粗、列表、表格、引用等样式的富文本，粘贴到编辑器中，呈现专业排版效果。

## 命令

```bash
toutiao-ops publish article --title "文章标题" --content "# Markdown 正文"
```

## 参数

| 参数 | 必填 | 默认值 | 说明 |
|------|------|--------|------|
| `--title` | 是 | - | 文章标题（**2~30 个字**，超出自动截断） |
| `--content` | 否* | - | 文章正文（支持 Markdown 语法） |
| `--content-file` | 否* | - | 从文件读取正文（`.md` 文件自动识别为 Markdown） |
| `--format` | 否 | `markdown` | 正文格式：`markdown`（富文本排版）/ `text`（纯文本逐字输入） |
| `--cover` | 是 | - | 封面图片本地路径 |
| `--cover-mode` | 否 | `single` | 封面模式：`single`（单图）/ `triple`（三图）/ `none`（无封面） |
| `--first-publish` | 否 | false | 勾选「头条首发」 |
| `--collection` | 否 | - | 添加至合集名称 |
| `--no-weitoutiao` | 否 | false | 取消「同时发布微头条」（默认开启） |
| `--declaration` | 否 | - | 作品声明，逗号分隔，可选项：`取材网络,引用站内,个人观点,引用AI,虚构演绎,投资观点,健康医疗` |
| `--draft` | 否 | false | 存为草稿而非直接发布 |
| `--schedule` | 否 | - | 定时发布时间（ISO 格式，如 `2026-05-19T23:00:00`） |
| `--headless` | 否 | false | 无头模式运行 |

*`--content` 和 `--content-file` 至少提供一个。`--draft` 和 `--schedule` 互斥，同时指定时 `--schedule` 优先。

## 富文本排版（Markdown 模式）

默认 `--format markdown`，正文内容会经过以下流程渲染到编辑器：

1. 使用 `marked` 将 Markdown 解析为 HTML
2. 通过浏览器 `ClipboardEvent` 将 HTML 以富文本格式粘贴到编辑器
3. 头条富文本编辑器自动解析 HTML，保留格式样式

### 支持的 Markdown 语法

| 语法 | 效果 |
|------|------|
| `# 一级标题` | 大标题 |
| `## 二级标题` | 小标题 |
| `**加粗文字**` | **加粗** |
| `*斜体文字*` | *斜体* |
| `- 无序列表` | 项目符号列表 |
| `1. 有序列表` | 编号列表 |
| `> 引用内容` | 引用块（带左侧蓝色边框） |
| `` `行内代码` `` | 行内代码 |
| 表格语法 | 完整表格渲染 |

### 编写正文的最佳实践

Agent 在生成文章正文时应遵循以下规范，确保排版效果专业：

- 使用 `## 二级标题` 划分文章结构（一级标题通常对应文章标题，正文内建议从二级开始）
- 重点词句使用 `**加粗**` 标记
- 列举多项内容使用有序或无序列表
- 引用名言、数据来源使用 `>` 引用块
- 数据对比适合使用表格
- 段落之间空一行保证间距
- 文末可使用 `*斜体*` 作为结语点缀

### 图文混排支持 ✅

**重要发现（2026-05-17 验证）**：头条号文章编辑器**支持图文混排**！

**使用方法**：
在 Markdown 正文中使用公网图片 URL（不支持本地文件路径）：

```markdown
# 文章标题

这是第一段内容。

![图片描述](https://public-url.com/image.png)

这是图片后的内容。
```

**关键要点**：
- ✅ **支持**：公网可访问的图片 URL（`http://` 或 `https://`）
- ❌ **不支持**：本地文件路径（如 `./image.png` 或 `/path/to/image.png`）
- 图片会自动被编辑器识别并正确显示
- 支持 JPG、PNG 等常见图片格式

**获取公网图片 URL 的方法**：
1. 使用 ModelScope 等 AI 图片生成服务（会返回公网 URL）
2. 先将图片上传到图床或云存储，获取公开访问 URL
3. 使用其他公开图片资源 URL

**示例**：

```bash
# 1. 生成图片（会返回公网URL）
python3 /path/to/modelscope-image-gen/scripts/generate.py \
  --mode text2img \
  --prompt "汉服美女" \
  --size "1280x720" \
  --output "./local.png"
# 输出中会包含公网URL，如：
# https://muse-ai.oss-cn-hangzhou.aliyuncs.com/img/xxxxx.png

# 2. 创建包含公网图片URL的Markdown文件
cat > article.md << 'EOF'
# 文章标题

![汉服美女](https://muse-ai.oss-cn-hangzhou.aliyuncs.com/img/xxxxx.png)

## 正文内容

这是图文混排的文章示例。
EOF

# 3. 发布文章（图片会正确显示）
toutiao-ops publish article \
  --title "图文混排测试" \
  --content-file "./article.md" \
  --cover "./cover.png" \
  --draft
```

**注意事项**：
- 确保图片 URL 是公网可访问的（无访问权限限制）
- 图片加载速度会影响文章编辑和展示体验
- 建议图片大小不超过 5MB
- 图片尺寸建议与内容匹配（如封面 16:9，内嵌图片根据需求调整）

## 定时发布

使用 `--schedule` 参数设置定时发布时间，文章将在指定时间自动发布。

```bash
toutiao-ops publish article \
  --title "文章标题" \
  --content "正文内容" \
  --cover "/path/to/cover.jpg" \
  --schedule "2026-05-19T23:00:00"
```

### 交互流程

1. 点击页面底部「定时发布」按钮，弹出定时设置弹窗
2. 弹窗内含三个 byte-select 下拉选择器：日期、小时、分钟
3. 依次点击 `.byte-select-view` 展开下拉，用 `byte-select-open` class 检测打开状态
4. 在 document 中查找 class 含 `byte-select-option` 的匹配选项并点击（多文本数组匹配）
5. 点击弹窗内「预览并定时发布」红色主按钮 → 弹窗关闭，进入预览状态
6. 预览状态页面底部出现「返回编辑」和「定时发布」两个按钮
7. 点击文本精确等于「定时发布」的 `byte-btn-primary` 按钮 → 最终提交
8. URL 跳转到 `/articles` 页面表示提交成功

### 弹窗 DOM 结构

```
.byte-modal.common-timing-picker
  ├── .day-select.byte-select       → 日期（显示 "06月23日"）
  │   └── .byte-select-view
  │       ├── .byte-select-view-inner
  │       │   └── .byte-select-view-value  ← 显示当前值
  │       └── .byte-select-arrow           ← 下拉箭头
  ├── .hour-select.byte-select      → 小时（显示纯数字 "7"）
  ├── .minute-select.byte-select    → 分钟（显示纯数字 "0"）
  ├── button "取消"
  └── button.byte-btn-primary "预览并定时发布"  ← 必须点这个
```

### byte-select 组件关键特性（2026-06-22 验证）

**触发方式**：点击 `.byte-select-view`（内部视图区域）触发展开。打开后 select 元素会获得 `byte-select-open` 和 `byte-select-focused` class。

**dropdown 渲染位置**：字节组件库的 dropdown **不渲染在 `.byte-select-dropdown` 等传统容器中**，而是渲染在 **body 末尾的无 class DIV** 中（portal 机制）。因此不能用传统的 dropdown selector 查找选项。

**正确的选项查找方式**：
1. 检测 select 是否打开：`el.classList.contains('byte-select-open')`
2. 在整个 document 中查找匹配文本的可见叶子元素（`el.children.length === 0`）
3. 排除 select 自身显示值的元素，按 y 坐标排序优先点击 select 下方的选项

```javascript
// 检测 select 打开状态
const isOpen = await modal.locator('.byte-select').nth(i).evaluate(el =>
  el.classList.contains('byte-select-open')
);

// 在 document 中查找匹配选项（不依赖 dropdown 容器）
const matches = await page.evaluate((texts) => {
  const targetNums = texts.map(t => parseInt(t.replace(/[^0-9]/g, ''), 10));
  const candidates = [];
  for (const el of document.querySelectorAll('div, span, li, td, a')) {
    if (el.children.length > 0) continue;  // 只要叶子元素
    const t = el.textContent?.trim();
    if (!t || t.length > 15 || el.offsetParent === null) continue;
    const optNum = parseInt(t.replace(/[^0-9]/g, ''), 10);
    if (texts.includes(t) || (targetNums.includes(optNum) && /^\d+$/.test(t.replace(/[时分月日 ]/g, '')))) {
      const r = el.getBoundingClientRect();
      if (r.width > 10 && r.height > 10) {
        candidates.push({ x: r.x + r.width / 2, y: r.y + r.height / 2, text: t });
      }
    }
  }
  return candidates;
}, targetTexts);
```

**多文本数组匹配**：日期显示 `"06月23日"`，小时显示纯数字 `"7"`，分钟显示纯数字 `"0"`。传入文本数组应对不同格式：

```javascript
const dateTexts = ['06月23日', '6月23日'];
const hourTexts = ['7 时', '7时', '7', '07'];
const minuteTexts = ['0 分', '0分', '0', '00'];
```

### 注意事项

- **时间格式**：ISO 8601，如 `2026-05-19T23:00:00`
- **时间限制**：平台要求定时时间在当前时间 2 小时后 ~ 7 天内
- **封面必填**：必须提供 `--cover` 参数，否则弹窗无法正确弹出
- **弹窗内按钮**：提交按钮是弹窗内的「预览并定时发布」，不是页面底部的「定时发布」。搜索范围必须限制在弹窗容器 `.byte-modal.common-timing-picker` 内，避免误点击
- **分钟步进**：分钟选择器按 5 分钟步进（00, 05, 10, ... 55），传入非 5 倍数的分钟值会自动向下取整
- **Playwright 多参数限制**：`page.evaluate` 只支持单参数，多参数需包装为对象传入（如 `{ d1, d2 }`）

### 已知问题与解决方案（2026-05-27 验证）

#### 1. Escape 键陷阱（已修复）
- **问题**：`page.keyboard.press('Escape')` 会触发弹窗的 `onClose` 回调，直接关闭整个定时发布弹窗
- **根因**：字节跳动 UI 组件（`.byte-modal`）对 Escape 键有特殊监听，用于关闭弹窗
- **解决方案**：
  - ✅ **绝对避免使用 Escape 键**关闭任何下拉菜单
  - ✅ 关闭下拉菜单使用 `Enter` 键或点击弹窗标题区域（`.byte-modal-header`）
  - ✅ `clickModalButton` 函数内部也移除了 Escape 键操作

#### 2. 日期/时间选择器精确设置（已修复）
- **问题**：键盘导航计算错误（`day - 1` 使用日期数字而非偏移量），选项文本格式不匹配（如显示 "23" 而非 "23 时"）
- **解决方案**：
  - ✅ **彻底抛弃键盘导航**，改为直接点击匹配的选项文本
  - ✅ **多文本匹配**：传入文本数组（如 `[`${hours} 时`, `${hours}时`, `${hours}`]`）应对不同显示格式
  - ✅ 增加调试日志，打印所有可见选项便于排查

#### 3. 预览 iframe 处理（已修复）
- **问题**：点击「预览并定时发布」后，平台弹出预览 iframe，代码误判为「弹窗未关闭」
- **解决方案**：
  - ✅ 点击后检测预览 iframe 或确认按钮的存在
  - ✅ 自动查找并点击「确认定时发布」或「确认发布」等按钮
  - ✅ 等待页面跳转到文章列表，确认发布成功

#### 4. 弹窗状态恢复（已修复）
- **问题**：即使强制设置 `wrapper.style.display = 'block'`，框架内部状态仍可能为关闭
- **解决方案**：
  - ✅ `clickModalButton` 实现三级降级策略：
    1. Playwright locator.click（推荐）
    2. 鼠标坐标点击（备选）
    3. React fiber 触发 onClick（最终方案）

### 调试技巧
1. **查看选项文本**：在 `pickSelectValue` 中会打印所有可见选项，便于确认匹配文本
2. **检查弹窗状态**：点击前验证弹窗 `display` 和 `visibility` 属性
3. **确认预览流程**：点击「预览并定时发布」后，等待 2-3 秒让预览 iframe 加载

## 示例

```bash
# 使用 Markdown 内容直接发布（默认富文本排版）
toutiao-ops publish article \
  --title "AI 技术前沿" \
  --content "## 引言\n\n**人工智能**正在改变世界。\n\n## 核心技术\n\n1. 深度学习\n2. 自然语言处理\n3. 计算机视觉\n\n> AI 不是要取代人类，而是要赋能人类。"

# 从 Markdown 文件读取（自动识别 .md 格式）
toutiao-ops publish article \
  --title "深度解析 AI 编程" \
  --content-file "/path/to/article.md" \
  --cover "/path/to/cover.jpg" \
  --cover-mode single \
  --first-publish \
  --collection "AI专栏" \
  --declaration "个人观点"

# 定时发布（明晚 23 点）
toutiao-ops publish article \
  --title "定时发布示例" \
  --content "文章正文内容" \
  --cover "/path/to/cover.jpg" \
  --schedule "2026-05-19T23:00:00"

# 存草稿
toutiao-ops publish article --title "草稿标题" --content-file draft.md --draft
```

## 自动化流程

1. 确认登录状态
2. 导航到发布页，关闭弹窗遮挡
3. 填写标题（逐字输入，带随机延迟）
4. 输入正文：
   - **Markdown 模式**：将 Markdown 渲染为 HTML → 通过 ClipboardEvent 粘贴富文本 → 编辑器自动解析格式
   - **纯文本模式**：按 `\n` 分段，逐段键盘输入
5. 设置封面模式并上传封面图（如提供）
6. 勾选头条首发（如指定）
7. 添加合集（如指定）
8. 设置作品声明（如指定）
9. 取消同步微头条（如指定 `--no-weitoutiao`）
10. 点击「预览并发布」/「存草稿」按钮
11. 确认发布弹窗
12. 等待页面响应并返回结果

## 输出示例

```json
{
  "success": true,
  "action": "published",
  "title": "文章标题",
  "url": "https://mp.toutiao.com/..."
}
```

## 注意事项

- **标题限制 2~30 个字**：头条平台强制要求，超过 30 字会被自动截断。生成标题时务必精炼简洁
- **优先使用 Markdown 格式**（`--format markdown`，默认值），发布的文章将具有专业排版效果
- `.md` 文件通过 `--content-file` 传入时自动识别为 Markdown，无需额外指定 `--format`
- `--content` 参数中的 `\n` 会被转换为真实换行符
- 封面图建议使用 16:9 比例的 JPEG/PNG，尺寸不小于 400×200
- 作品声明可多选，用逗号分隔

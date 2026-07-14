---
name: 百家号运营助手
description: 百家号创作者平台文章/动态发布自动化。支持多账号管理、登录管理、文章发布（Markdown 富文本）、草稿保存、封面上传、定时发布、动态（含图片/AI声明/定时）发布。使用浏览器自动化模拟真人操作。当用户需要运营百家号、发布文章/动态或保存草稿时使用此技能。
version: 1.7.2
icon: 📑
metadata:
  clawdbot:
    emoji: 📑
    requires:
      bins:
        - node
---

# 百家号运营技能

百家号文章 + 动态发布自动化工具，支持多账号管理，Markdown 富文本排版，草稿保存，封面上传，图片上传，定时发布。

## 版本说明

- **v1.7.2**：修复新版百家号封面 UI 适配（支持"设置封面"/"编辑更换"），移除分钟选择 10 秒硬超时，确保定时发布分钟准确
- **v1.7.1**：更新动态定时发布功能状态为部分残缺，建议使用立即发布 + 后台手动调整
- **v1.7.0**：动态发布（publish event）支持图片 + AI 创作声明 + 定时发布
- **v1.5.0**+：文章发布封面上传修复、定时发布支持虚拟滚动选择
- **v1.0**+：基础文章发布、草稿、多账号管理

## 首次使用

1. 安装依赖：进入 `cli/` 目录执行 `npm install --ignore-scripts --registry=https://registry.npmmirror.com`
2. 安装 Chromium：使用 `playwright-cli` skill 或 `npx playwright install chromium`
3. 登录：`NODE_OPTIONS="" node index.js auth login`（首次需扫码）

> **Windows**：`npm install` 必须加 `--ignore-scripts` 跳过 playwright 自动下载（网络超时）。

## 目录结构

```
baijiahao-ops/
├── SKILL.md                     # 本文件
├── cli/
│   ├── index.js                 # CLI 主入口
│   ├── package.json             # Node.js 依赖
│   └── src/
│       ├── publish-article.js   # 文章发布核心模块
│       ├── publish-event.js     # 动态发布核心模块
│       ├── auth.js              # 登录授权管理
│       ├── helpers.js           # 工具函数
│       └── common.js            # 通用功能（utilities）
└── accounts/
    └── default/
        └── state.json           # 浏览器登录状态
```

## 命令使用

### 登录

```bash
NODE_OPTIONS="" node index.js auth login [--account <name>]
```

### 检查登录状态

```bash
NODE_OPTIONS="" node index.js auth check [--account <name>]
```

### 文章发布

```bash
# 基础发布（纯文本）
NODE_OPTIONS="" node index.js publish article \
  --title "文章标题" \
  --content "正文内容..."

# Markdown 文件发布
NODE_OPTIONS="" node index.js publish article \
  --title "文章标题" \
  --content-file /path/to/article.md \
  --format markdown

# 完整参数（封面 + 定时 + 原创声明）
NODE_OPTIONS="" node index.js publish article \
  --title "文章标题" \
  --content-file /path/to/article.md \
  --format markdown \
  --cover /path/to/cover.png \
  --schedule "2026-07-03T09:00:00" \
  --original

# 保存草稿
NODE_OPTIONS="" node index.js publish article \
  --title "草稿标题" \
  --content "草稿内容..." \
  --draft
```

### 动态发布

#### 立即发布（推荐）

```bash
# 单张图片 + AI 声明
node index.js publish event \
  --content "今日穿搭分享" \
  --images "C:/path/to/outfit1.png" \
  --ai-generated

# 多张图片批量上传（强烈推荐，单次 Modal 传入 3 张图）
node index.js publish event \
  --content "7 月 2 日幸运色穿搭" \
  --images "C:/outfits/work.png,C:/outfits/casual.png,C:/outfits/date.png" \
  --ai-generated
```

⚠️ **注意**：定时发布功能目前存在限制（见下方说明），建议先用上述命令立即发布后，在后台手动调整定时时间。

#### 定时发布（⚠️ 当前存在限制）

代码已集成定时逻辑，但测试中发现**日期选择器匹配不稳定**（即使截图中可见目标日期，脚本也无法准确定位）。因此不推荐使用此方式，建议改用【立即发布 + 后台手动调整】的方案。

如果仍要尝试（成功率无法保证）：

```bash
# 单图 + 定时（预计失败，仅作参考）
node index.js publish event \
  --content "定时内容" \
  --images "C:/path/to/img.png" \
  --schedule "2026-07-03T21:00:00" \
  --ai-generated
```

**预期问题**：小时可能成功选择（如 21 点），但日期会保持默认值（如 7 月 2 日而非预期的 7 月 3 日）。

**操作建议**：
1. 先用立即发布命令发布动态
2. 在百家号后台查看待发布列表
3. 手动编辑并调整定时时间至预期值

### 通用选项

- `--account <name>`：指定账号（默认 default），加在 `baijiahao-ops` 后、子命令前
- `--headless`：无头模式运行（默认有头模式）

## 功能清单

| 功能 | 状态 | 说明 |
|------|------|------|
| 保存草稿 (`--draft`) | ✅ 已验证 | 检测 toast "内容已存入草稿" 确认成功 |
| 立即发布 | ✅ 已验证 | 直接发表 |
| 定时发布 (`--schedule`) | ✅ 已验证 | 使用 Playwright locator 处理虚拟滚动，小时/分钟选择准确 |
| Markdown 正文 | ✅ 已验证 | 通过 UEditor API (`window.editor.setContent()`) 渲染 |
| 多账号 | ✅ 已验证 | `--account` 参数隔离会话 |
| 弹窗/教程自动关闭 | ✅ 已验证 | dismissOverlays 处理多步教程、遮罩层 |
| 封面上传 | ✅ 已修复 (v1.5.0, 适配 v1.7.2) | Playwright 真实事件 + image 类型 input 精确匹配；兼容新版"设置封面"/"编辑更换" |
| 声明原创 | ✅ | `--original` 参数 |
| 动态发布 | ✅ (v1.6.0) | `publish event` 命令，支持纯文本/Markdown、草稿 |
| 动态 + 图片 | ✅ (v1.7.0) | 单次 Modal 批量上传 3 张图，不支持外链 URL |
| 动态 + AI 声明 | ✅ (v1.7.0) | 自动勾选"采用 AI 生成内容" |
| 动态 + 定时 | ⚠️ (**存在限制**) | **小时选择正常，日期选项匹配不稳定**。代码已集成但测试中发现：**即使截图中可见目标日期**（如 7 月 3 日），脚本也无法准确匹配到该单元格。<br/><br/>**建议方案**：<br/>1. 先用立即发布命令发布动态<br/>2. 在百家号后台查看待发布列表<br/>3. 手动编辑并调整定时时间至预期值<br/><br/>**问题根源**：<br/>虽然动态和文章使用相同的 UI 组件（Ant Design Select），但动态的日期下拉列表 DOM 渲染可能有所不同，导致复用的 `selectDropdown()` 策略失效。需要针对动态场景重新设计日期选择逻辑。 |

---

## 技术说明

### 编辑器交互

- **标题输入**：键盘输入优先（Lexical 需要真实键盘事件），evaluate 设置 innerHTML 作为备选
- **正文设置**：通过 `window.editor.setContent()` UEditor API，等待编辑器就绪后调用
- **弹窗处理**：内置 dismissOverlays 处理多步教程、遮罩层、右侧推荐面板等干扰元素

### 封面上传（v1.5.0 重大更新）

> ⚠️ **核心原则：百家号 UI 稳定少变，遇到问题应基于事实诊断，不要揣测 UI 变动。**

#### 问题背景

封面上传流程在 v1.4.0 出现两个隐蔽 bug：

```
Bug 1: 封面弹窗打不开
  原因: 用 evaluate + dispatchEvent 派发合成鼠标事件 (isTrusted=false)
        → 百家号 React 组件拒绝非真实用户操作
        → 弹窗不出现 → 后续上传全部失败

Bug 2: 图片误传入 video input
  原因: filechooser 超时后，兜底用 input[type="file"].first()
        → 页面上唯一的 file input 是 accept="video/*"
        → 图片被塞入 video input → 报错 "视频格式不正确"

后果链: 封面未设置 → 定时发布被百家号前端校验拦截 → 整条流水线失败
```

#### 修复方案

**修复1 — 点击方式改为 Playwright 真实鼠标事件**

```javascript
// ❌ 旧代码 (v1.4.0): 合成事件，isTrusted=false
await page.evaluate(() => {
  const el = /* 找到"选择封面"元素 */;
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, ... }));
});

// ✅ 新代码 (v1.5.0): Playwright 真实鼠标事件，isTrusted=true
const coverLocator = page.locator('text="选择封面"').first();
await coverLocator.scrollIntoViewIfNeeded();
await coverLocator.click({ force: true, timeout: 8000 });
```

**关键点**：React 组件通过 `event.nativeEvent.isTrusted` 区分真实用户操作和程序化触发。Playwright 的 `locator.click()` 在浏览器内核层面产生真实的 Input Event，因此 `isTrusted=true`。

**修复2 — file input 精确匹配 image 类型**

```javascript
// ❌ 旧代码 (v1.4.0): 盲选第一个 file input
const fileInput = page.locator('input[type="file"]').first();
// 可能拿到 accept="video/*" 的 input！

// ✅ 新代码 (v1.5.0): 优先匹配 image 类型
let targetInput = page.locator('input[type="file"][accept*="image"]').first();
if (await targetInput.count() === 0) {
  // 安全检查：如果只有 video input，说明封面弹窗没打开
  const hasVideoOnly = allFileInputs.every(fi => (fi.accept || '').includes('video'));
  if (hasVideoOnly) throw new Error('封面弹窗未正确打开：仅找到 video 类型 input');
  targetInput = page.locator('input[type="file"]:not([accept*="video"])').first();
}
await targetInput.setInputFiles(coverPath);
```

**修复3 — 弹窗打开验证（重试机制）**

点击"选择封面"后不再假设弹窗一定打开，而是主动检测：

```javascript
const MAX_RETRIES = 3;
for (let attempt = 1; attempt <= MAX_RETRIES && !modalOpened; attempt++) {
  await clickCoverButton(); // 方式1: locator.click > 方式2: evaluate > 方式3: #bjhNewsCover
  await sleep(3000);

  // 验证弹窗是否真的打开了（双重检测）
  modalOpened = await page.evaluate(() => {
    // 方法A: 弹窗特征文字出现（"本地上传"/"上传图片"等）
    for (const el of document.querySelectorAll('*')) {
      if ((el.textContent || '').includes('本地上传') && el.offsetWidth > 10) return true;
    }
    // 方法B: 出现了 accept 含 image 的 file input（弹窗打开后才存在）
    for (const el of document.querySelectorAll('input[type="file"]')) {
      if ((el.accept || '').includes('image')) return true;
    }
    return false;
  });

  if (!modalOpened) {
    // 重试前滚动确保元素在视口内
    await page.evaluate(() => {
      document.getElementById('bjhNewsCover')?.scrollIntoView({ block: 'center' });
    });
  }
}
```

#### 完整封面上传流程

```
步骤1: 滚动到封面区域 (#bjhNewsCover)
  ↓
步骤2a: 若封面未设置 → Playwright locator.click("选择封面"/"设置封面"/"单图")
步骤2b: 若封面已设置 → Playwright locator.click("编辑更换")
  ↓ (验证弹窗是否打开，最多重试3次)
步骤3: 点击 "点击本地上传" 触发 filechooser
  ↓
步骤4a (首选): fileChooser.setFiles(coverPath)
步骤4b (兜底): setInputFiles 到 [accept*="image"] 的 input
  ↓
步骤5: 点击 "确定" 按钮确认封面
  ↓
✅ 封面区域显示预览图 + "编辑更换"
```

#### 踩坑记录

| # | 问题 | 根因 | 解决方式 | 版本 |
|---|------|------|----------|------|
| 1 | 封面弹窗不弹出 | dispatchEvent 合成事件的 isTrusted=false | 改用 Playwright locator.click() | v1.5.0 |
| 2 | "视频格式不正确" 错误 | .first() 拿到 video 类型的 input | 精确匹配 `[accept*="image"]` | v1.5.0 |
| 3 | filechooser 超时 | OS 文件选择器未弹出（有头模式下偶发） | 兜底 setInputFiles | v1.4.0 |
| 4 | 定时发布弹窗不出现 | 封面未设置导致百家号前端拦截 | 先修封面上传 | v1.5.0 |
| 5 | 新版封面 UI 找不到"选择封面" | 百家号更新为"设置封面" + 单图/三图选项；已设置封面显示"编辑更换" | 兼容"选择封面"/"设置封面"/"单图"/"编辑更换"多种入口；封面已设置时通过"编辑更换"重新上传 | v1.7.2 |
| 6 | 定时发布分钟偏离目标 | 分钟选择器被 10 秒硬超时跳过 | 移除硬超时，与小时选择器共用 selectVirtualOption + 相对键盘导航 | v1.7.2 |

#### v1.7.2 封面 UI 适配说明

百家号文章编辑页封面区域已更新，脚本做如下兼容：

1. **封面未设置时**：可见"设置封面"标签 + "单图"/"三图"单选。脚本优先尝试 `text="选择封面"`（旧版），再尝试 `text="设置封面"` 或 `text="单图"`，最后兜底点击 `#bjhNewsCover` 容器。
2. **封面已设置时**：显示预览图和"编辑更换"。脚本检测到"编辑更换"后，点击它打开弹窗并重新上传用户指定的封面，避免沿用旧草稿的错误封面。
3. **弹窗打开验证**：无论哪种入口，均检测"本地上传"/`input[type="file"][accept*="image"]` 确认弹窗真的打开。
4. **上传兜底**：`filechooser` 超时后，直接 `setInputFiles` 到 image 类型的 file input。

### 定时发布

#### 使用方法

```bash
# 定时发布（ISO 格式，本地时间）
NODE_OPTIONS="" node index.js publish article \
  --title "文章标题" \
  --content-file /path/to/article.md \
  --cover /path/to/cover.png \
  --schedule "2026-06-12T09:00:00"
```

#### 平台限制

百家号平台限制定时发布时间范围：**当前时间 1 小时后 ~ 7 天内**。
- 例如：当前时间 17:00，最早可设置 18:00，最晚可设置 7 天后
- 底部按钮文字可能是「定时发布」或「走时发布」，两者功能相同

#### 实现原理

定时发布使用 Playwright 浏览器自动化，通过以下步骤完成：

1. **清理干扰元素** → 关闭推荐弹窗、满意度面板、遮罩层
2. **滚动到底部** → 确保定时按钮在视口内
3. **点击"定时发布"/"走时发布"按钮** → 打开"定时发文"弹窗
4. **选择日期** → 点击日期下拉，使用 `selectDropdown()` 选择目标日期（如 "6月12日"）
5. **选择小时** → 点击小时下拉，使用 `selectDropdown()` 或 getByText 选择目标小时
6. **选择分钟** → 同上，选择目标分钟并验证
7. **验证** → 读取三个选择器的当前值，与目标时间比对
8. **确认发布** → 点击弹窗内"定时发布"按钮完成设置

#### ⚠️ 踩坑经验

**1. 日期选择器是下拉，不是日历**

必须当作 Ant Design Select dropdown 处理。

**2. 弹窗检测需要精确约束**

`text.includes('定时')` 会匹配到 body/html 元素导致 false positive。必须同时约束：
- 文本精确包含 "定时发文"
- 宽度 300~800px，高度 150~600px
- 位置 top>50, left>200

**3. 虚拟滚动 Select 的相对键盘导航策略**

Ant Design 虚拟滚动 Select 打开时焦点在当前选中项。ArrowUp/ArrowDown 逐项移动焦点，虚拟滚动跟随渲染。

**关键修复（v1.5.1）**：从绝对定位（Home→ArrowDown N）改为相对定位（ArrowUp/ArrowDown |target-current|）。
- 旧方案不可靠：ArrowUp N次 或 Home 无法保证回到列表顶部，导致 ArrowDown 从当前位置偏移
- 新方案：读取当前选中值 → 计算与目标的差值 → ArrowUp/ArrowDown 精确步数

```javascript
// 相对键盘导航策略（v1.5.1 修复）
const diff = targetNum - currentNum;
if (diff > 0) {
  for (let i = 0; i < diff; i++) await page.keyboard.press('ArrowDown');
} else if (diff < 0) {
  for (let i = 0; i < -diff; i++) await page.keyboard.press('ArrowUp');
}
await page.keyboard.press('Enter');
```

**验证案例**：默认18点，目标7点 → ArrowUp 11次 → ✅ 正确选择7点（旧方案会选到1点）

**4. 日期比较要归一化**

平台可能显示 "6月06日" 或 "6月6日"，提取数字比较：

```javascript
const normalizeDate = (s) => {
  const m = s.match(/(\d+)月(\d+)日/);
  return m ? { m: +m[1], d: +m[2] } : null;
};
// 比较: dCur.m === dExp.m && dCur.d === dExp.d
```

**5. 小时/分钟选择器的 getByText 兜底**

当下拉菜单展开失败或虚拟滚动定位不准时，直接用 `getByText("9点")` 可以精准命中选项元素，比键盘导航更可靠。

#### 调试技巧

定时发布过程中会自动输出调试信息：
- `[debug] 弹窗截图已保存: bjh-modal-debug.png`
- `[debug] 弹窗探查: {...}` — JSON 格式的弹窗 DOM 结构
- `[debug] 当前选择值: {"date":"6月12日","hour":"9点","minute":"0分"}`
- 封面上传过程会列出所有 file input 的 accept 属性便于排查

---

## 案例：十二生肖运势文章定时发布完整脚本

以下是一个端到端的实际案例，展示如何生成内容 → 生成配图 → 发布到百家号的完整流程。

### 场景

每天定时生成明天的十二生肖运势文章，包含4张汉服美女配图，定时第二天早上9点发布。

### 完整命令序列

```bash
#!/bin/bash
# === 配置区 ===
TITLE="每日生肖运程｜2026年6月12日 星期五"
ARTICLE_FILE="C:/Users/yison/.workbuddy/skills/zodiac-baijiahao/article_20260612.md"
COVER_FILE="C:/Users/yison/.workbuddy/skills/zodiac-baijiahao/cover_0612.png"
SCHEDULE_TIME="2026-06-12T09:00:00"
CLI_DIR="C:/Users/yison/.workbuddy/skills/baijiahao-ops/cli"

# === Step 1: 生成配图 (讯飞Z-Image-Turbo, 16:9) ===
cd C:/Users/yison/.workbuddy/skills/xunfei-image-gen
python scripts/xunfei_image_gen.py \
  -m z-image-turbo -W 1024 -H 576 \
  "一位穿粉色汉服的年轻女子，在古风街道上撑着一把油纸伞..." \
  -o cover_0612.png

python scripts/xunfei_image_gen.py -m z-image-turbo -W 1024 -H 576 \
  "一位穿蓝色汉服的年轻女子，坐在古风茶桌前，手中端着青瓷茶杯..." \
  -o hanfu_2.png

python scripts/xunfei_image_gen.py -m z-image-turbo -W 1024 -H 576 \
  "一位穿青色汉服的年轻女子，手中拿着一把蒲扇..." \
  -o hanfu_3.png

python scripts/xunfei_image_gen.py -m z-image-turbo -W 1024 -H 576 \
  "一位穿白色汉服的年轻女子，用手捂着嘴轻笑..." \
  -o hanfu_4.png

# === Step 2: 撰写文章 (Markdown, 内嵌图片URL) ===
cat > "$ARTICLE_FILE" << 'ARTICLE_EOF'
# 每日生肖运程｜2026年6月12日 星期五

![配图1](https://res.cloudinary.com/.../hanfu_1.png)

## 🔴 子鼠
- **整体运势**: ...
- **财富运势**: ...
- **感情运势**: ...
- **评分**: ⭐⭐⭐☆☆

...(其余11生肖)

![配图4](https://res.cloudinary.com/.../hanfu_4.png)

> 温馨提示：运势仅供参考...
ARTICLE_EOF

# === Step 3: 发布到百家号 (封面 + 定时发布) ===
cd "$CLI_DIR"
NODE_OPTIONS="" node index.js publish article \
  --title "$TITLE" \
  --content-file "$ARTICLE_FILE" \
  --cover "$COVER_FILE" \
  --schedule "$SCHEDULE_TIME"
```

### 预期输出

```json
{
  "success": true,
  "action": "scheduled",
  "title": "每日生肖运程｜2026年6月12日 星期五",
  "scheduleTime": "2026-06-12T09:00:00",
  "url": "https://baijiahao.baidu.com/builder/rc/clue?..."
}
```

### 流程说明

| 步骤 | 操作 | 关键点 |
|------|------|--------|
| 1 | 生成配图 | Z-Image-Turbo 模型, 1024x576 (16:9), 姿势随机 |
| 2 | 撰写文章 | Markdown格式, 12生肖×4维度+评分, 4张图嵌入正文 |
| 3a | 设置封面 | Playwright locator.click → filechooser/setInputFiles → 确定 |
| 3b | 定时发布 | 日期下拉→小时下拉→分钟下拉→确认提交 |

### 故障排查速查

| 现象 | 排查方向 |
|------|----------|
| "视频格式不正确" 提示 | 封面弹窗未打开，图片误传到video input → 检查 `[accept*="image"]` 匹配 |
| 定时发布弹窗不出 | 封面未设置成功 → 先排查封面上传流程 |
| filechooser 超时 | 正常现象，setInputFiles 会自动兜底 |
| "选择封面"点了没反应 | dispatchEvent 被 React 拒绝 → 必须用 locator.click() |
| 日期/时间选不准 | 虚拟滚动焦点偏移 → 检查 bjh-modal-debug.png 截图 |

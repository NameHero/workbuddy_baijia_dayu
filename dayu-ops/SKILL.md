---
name: dayu-ops
version: 1.2.0
description: 大鱼号运营助手 - 文章自动发布/存草稿/定时发布
author: agent
---

# 大鱼号运营助手

基于 Playwright 浏览器自动化的大鱼号文章发布工具。支持草稿保存、立即发布和**定时发布**。

## 安装

```bash
cd ~/.workbuddy/skills/dayu-ops/cli
npm install --ignore-scripts
```

> Windows 上必须加 `--ignore-scripts` 跳过 playwright postinstall 自动下载。Chromium 通过 `playwright-cli` skill 安装。

## 登录

```bash
cd ~/.workbuddy/skills/dayu-ops/cli
NODE_OPTIONS="" node index.js auth login
```

使用 UC/淘宝 APP 扫码登录，会话保存在 `~/.dayu-ops/accounts/default/browser-data/`。

## 发布文章

### 保存草稿

```bash
NODE_OPTIONS="" node index.js publish article \
  --title "文章标题" \
  --content-file /path/to/article.md \
  --draft
```

### 定时发布（核心功能）

```bash
NODE_OPTIONS="" node index.js publish article \
  --title "文章标题" \
  --content-file /path/to/article.md \
  --schedule "2026-05-19T23:00"
```

> **注意**: 文章中的图片必须是 HTTP 公网 URL（如 ModelScope 返回的 OSS URL），不能用 base64 data URL。大鱼号 UEditor 不支持 base64 图片。

### 立即发布

```bash
NODE_OPTIONS="" node index.js publish article \
  --title "文章标题" \
  --content-file /path/to/article.md
```

## 命令参考

| 命令 | 说明 |
|------|------|
| `auth login` | 扫码登录 |
| `auth status` | 检查登录状态 |
| `auth logout` | 退出登录 |
| `auth list` | 列出账号 |
| `publish article` | 发布图文文章 |

## 选项

| 选项 | 说明 | 必填 |
|------|------|------|
| `--title` | 文章标题（5~50字） | ✅ |
| `--content` | 正文文本 | 二选一 |
| `--content-file` | 从文件读取正文（.md 自动识别 Markdown） | 二选一 |
| `--cover` | 封面图片路径（本地文件） | ❌ |
| `--draft` | 存为草稿而非发布 | ❌ |
| `--schedule` | **定时发布时间（ISO格式，如 `2026-05-19T23:00`）** | ❌ |
| `--strip-title` | 从正文中去除与标题匹配的行 | ❌ |
| `--account` | 账号别名（默认 default） | ❌ |

## 功能清单

| 功能 | 状态 | 说明 |
|------|------|------|
| 保存草稿 (`--draft`) | ✅ 已验证 | 存入草稿箱，URL 跳转到 /dashboard/draft 确认 |
| 立即发布 | ✅ 已验证 | 直接发表 |
| **定时发布 (`--schedule`)** | ✅ 已验证 | 勾选定时 → 选日期 → 选时/分 → 选信息来源 → 确认发表 |
| Markdown 正文 | ✅ 已验证 | 通过 UEditor API (`window.UE.instants['ueditorInstant0'].setContent()`) 渲染 |
| 信息来源选择 | ✅ 已验证 | 自动选择 AI生成（必填，不选会报错） |
| 单封面模式 | ✅ 已验证 | 自动切换为单封面，平台从正文提取封面 |
| 结果校验 | ✅ 已验证 | 检查 URL 跳转 + toast 错误关键词 |

## 技术要点

### 编辑器交互规则（重要！）

大鱼号使用大量自定义组件（radio、按钮、日期选择器），**必须用 `page.mouse.click(x,y)` 坐标方式操作**：

| 操作方式 | 适用场景 | 不适用场景 |
|----------|----------|-----------|
| `page.mouse.click(x,y)` | radio 选择、按钮点击、日期/时间选择、封面模式切换 | — |
| `evaluate(.click())` / `locator.click()` | ❌ 所有自定义组件均无效 | 大鱼号自定义组件 |
| `window.UE.instants['ueditorInstant0'].setContent()` | ✅ 正文设置（唯一例外） | — |

### "发布内容"入口

大鱼号首页的"发布内容"是下拉菜单，需两步操作：
1. `evaluate` 点击 `.publish_btn` 展开菜单
2. `evaluate` 点击 `.publish_menus a` 中"图文"项进入编辑器

不能直接用 `text=发布内容` locator 点击（会匹配到 SPAN 无法展开菜单）。

### 标题输入框

选择器：`input.article-write_box-title-input` 或 `input#title`。
placeholder 为 `"在此输入文章标题，最少5个字"`（标题最少5个字）。

### 定时发布完整流程

> 详细的定时发布技术文档见 [references/schedule-publish.md](./references/schedule-publish.md)

```
1. 滚动到页面底部 → 找「其他设置」区域
2. evaluate 点击 .w-radio → 勾选「定时发布」
3. mouse.click 坐标点击 .widgets-datepicker-m → 打开日历弹窗
4. mouse.click 坐标选择目标日期（td.day）
5. mouse.click 坐标选小时 → 自动切到分钟视图
6. mouse.click 坐标选分钟（5分钟一档：00,05,10...55）
7. mouse.click 坐标切换「单封面」模式
8. evaluate 点击信息来源 AI生成
9. mouse.click 坐标点「发表」→ 弹预览框
10. waitFor + click 「确认发表」（不是「确定」！）
11. 校验结果：URL 跳转 /dashboard/contents = 成功
```

### bootstrap-datetimepicker 两级时间选择

- **先选小时** (0~23) → 视图自动切换到分钟
- **再选分钟**（5分钟一档）：00, 05, 10, ..., 55
- **两级都选完值才 commit 到输入框**
- 只选小时不选分钟 → 值回退默认
- 日期选择器值显示格式：`2026年05月19日 23:00`
- **分钟格式（v1.2.1 修复）**：分钟视图中文本格式为 "H:MM"（如 "7:00"），不是纯数字 "0"。必须匹配 `${hours}:${minutePadded}` 等多种格式
- **陷阱：两个 datetimepicker 容器**：页面有隐藏模板和可见实例两个容器，必须用 `getComputedStyle(c).display !== 'none'` 筛选可见容器
- **测试脚本**：`scripts/schedule-publish-test.js` 封装完整测试流程，失败自动降级草稿
- **分钟格式修复（v1.2.1）**：分钟视图中文本格式为 "H:MM"（如 "7:00"），不是纯数字 "0"。必须匹配多种格式：
  - `${hours}:${minutePadded}` (如 "7:00")
  - `${hoursPadded}:${minutePadded}` (如 "07:00")
  - 纯数字 "0" / "00"（兜底）
- **日期选择修复（v1.2.1）**：移除了旧的第一段日期选择逻辑（会点击到隐藏的模板容器），只使用可见容器版本

### 封面模式

- 默认**三封面**：需上传3张图否则客户端**静默阻止提交**（无错误提示！）
- 必须切换单封面：自动从正文图片提取作为封面
- 单封面切换用 `mouse.click` 坐标方式点 `.w-radio`
- 草稿保存时封面可选（filechooser 超时不阻塞保存）

### 信息来源（必填）

- 发表前须选 **AI生成**，否则服务端返回 toast "请选择信息来源"
- 用 `evaluate` 点击 `input[type="radio"][value="AI生成"]` 即可

### UEditor 等待策略

```javascript
// 重试8次，每次间隔2~3秒
for (let attempt = 0; attempt < 8; attempt++) {
  const ueReady = await page.evaluate(() => {
    const ue = window.UE?.instants?.['ueditorInstant0'];
    return ue && typeof ue.setContent === 'function';
  });
  if (ueReady) break;
  await sleep(2000, 3000);
}
```

### 结果校验（防止误判）

定时发布提交后必须校验，不能把服务端拒绝当成功：

```javascript
// 收集所有 toast/error 消息
// 检查错误关键词：请选择、失败、错误、不能为空、必填、发布失败...
// 成功标志：URL 跳转到 /dashboard/contents
```

## 注意事项

1. **图片格式**：正文图片必须用 HTTP 公网 URL（ModelScope 返回的 OSS URL），base64 data URL 会被 UEditor 静默丢弃
2. **单封面必切**：不切单封面且未满3张图时，提交会被客户端静默阻止（无任何提示）
3. **NODE_OPTIONS**：运行时必须用 `NODE_OPTIONS=""` 覆盖环境变量（macOS/Windows 均需要）
4. **定时时间格式**：ISO 8601 格式，如 `2026-05-19T23:00`
5. **分钟取整**：目标分钟会向下取整到最近的5分钟档位
6. **Windows 安装**：`npm install` 必须加 `--ignore-scripts`
7. **立即发布成功校验**：必须确认 URL 跳转到 `/dashboard/contents`，仅凭 `success: true` 不可靠；立即发布同样需要先选「信息来源 AI生成」+ 切换「单封面」，再点「发表」→等「确认发表」弹窗→点击确认

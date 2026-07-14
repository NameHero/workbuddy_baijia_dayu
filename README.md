# WorkBuddy Skills

多平台文章自动发布工具集，基于 Playwright 浏览器自动化 + ModelScope AI 生图，覆盖百家号、头条号、大鱼号的**草稿保存 / 立即发布 / 定时发布**全流程。

## 包含 Skills

### baijiahao-ops — 百家号运营助手
- 文章发布、草稿保存、**定时发布**（`--schedule` ISO 8601 时间）
- Markdown 正文渲染（UEditor API）、封面上传、原创声明、分类设置
- 多账号管理、扫码登录

### toutiao-ops — 今日头条运营大师
- 文章/微头条/视频发布与草稿保存
- **定时发布**（`--schedule` ISO 8601 时间，精确到小时）
- 封面上传、首发标记、原创声明
- 评论管理、数据分析（作品/粉丝/收益）、创作灵感

### dayu-ops — 大鱼号运营助手
- **文章发布 / 草稿保存 / 定时发布**（`--schedule` ISO 8601 时间）
- Markdown 正文（HTTP 公网 URL 配图）、单封面自动提取
- 信息来源选择（AI生成）
- 基于 Playwright + UEditor API

### modelscope-image-gen — ModelScope 图像生成
- AI 文生图（Z-Image-Turbo）/ 图生图（Qwen-Image-Edit-2511）
- 独立脚本：文生图、图生图、配额查询与管理
- 支持自定义尺寸输出，返回公网 OSS URL 可直接嵌入文章正文

## 功能矩阵

| 功能 | baijiahao-ops | toutiao-ops | dayu-ops |
|------|:---:|:---:|:---:|
| 草稿保存 `--draft` | ✅ | ✅ | ✅ |
| 立即发布 | ✅ | ✅ | ✅ |
| **定时发布 `--schedule`** | ✅ | ✅ | ✅ |
| Markdown 正文 | ✅ | ✅ | ✅ |
| base64 内嵌图片 | ✅ | ✅ | ❌（需 HTTP URL） |
| 单封面模式 | — | — | ✅ |
| 多账号管理 | ✅ | — | — |
| 视频发布 | — | ✅ | — |
| 微头条 | — | ✅ | — |

## 使用方法

1. 将对应 skill 目录复制到 `~/.workbuddy/skills/` 下
2. 安装依赖：
   - **Node.js**: `cd <skill>/cli && npm install`
   - **Python**: `pip install Pillow requests python-dotenv`
3. Playwright 浏览器：`npx playwright install chromium`
4. 各平台扫码登录：`NODE_OPTIONS="" node index.js auth login`
5. ModelScope 需要在 `.env` 中配置 `MODELSCOPE_API_KEY`

## 快速示例

```bash
# 百家号定时发布
cd ~/.workbuddy/skills/baijiahao-ops/cli && NODE_OPTIONS="" node index.js publish article \
  --title "标题" --content-file article.md --schedule "2026-05-19T20:00"

# 头条号定时发布
cd ~/.workbuddy/skills/toutiao-ops/cli && NODE_OPTIONS="" node index.js publish article \
  --title "标题" --content-file article.md --schedule "2026-05-19T23:00"

# 大鱼号定时发布
cd ~/.workbuddy/skills/dayu-ops/cli && NODE_OPTIONS="" node index.js publish article \
  --title "标题" --content-file article.md --schedule "2026-05-18T23:00"

# AI 生成配图（文生图）
python3 ~/.workbuddy/skills/modelscope-image-gen/scripts/text_to_image.py \
  --prompt "描述" --size "1280x720" --output image.png
```

## Windows 注意事项

- npm install 需要 `--ignore-scripts` 跳过 playwright 自动下载：`npm install --ignore-scripts`
- 运行时必须 `NODE_OPTIONS=""` 覆盖默认 Node 选项
- 各平台登录会话需在新电脑上重新扫码
- Chromium 版本需匹配：头条需 chromium-1223，可从已有环境复制

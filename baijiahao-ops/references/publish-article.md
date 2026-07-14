# 文章发布（publish article）

将文章发布到百家号，支持 Markdown 富文本排版和草稿保存。

## 命令

```bash
NODE_OPTIONS="" node index.js publish article [选项]
```

## 参数

| 参数 | 必填 | 默认值 | 说明 |
|------|------|--------|------|
| `--title` | ✅ 是 | - | 文章标题（建议 2~30 字，超出自动截断） |
| `--content` | 否* | - | 文章正文（支持 Markdown 语法） |
| `--content-file` | 否* | - | 从文件读取正文（`.md` 文件自动识别为 Markdown） |
| `--format` | 否 | `markdown` | 正文格式：`markdown`（富文本排版）/ `text`（纯文本逐字输入） |
| `--cover` | 否 | - | 封面图片本地路径 |
| `--original` | 否 | `false` | 勾选"声明原创" |
| `--category` | 否 | - | 文章分类（如"科技/互联网"） |
| `--draft` | 否 | `false` | 存为草稿而非直接发布 |
| `--headless` | 否 | `false` | 无头模式运行 |

> *注：`--content` 和 `--content-file` 至少提供一个。

## 使用示例

### 发布文章
```bash
NODE_OPTIONS="" node index.js publish article \
  --title "AI 技术前沿洞察" \
  --content-file ./article.md \
  --cover ./cover.png \
  --original
```

### 保存草稿
```bash
NODE_OPTIONS="" node index.js publish article \
  --title "【草稿】未完成的文章" \
  --content-file ./draft.md \
  --draft
```

### 纯文本发布
```bash
NODE_OPTIONS="" node index.js publish article \
  --title "今日随笔" \
  --content "今天天气不错..." \
  --format text
```

## 输出格式

```json
{
  "success": true,
  "action": "draft_saved",
  "title": "文章标题",
  "url": "https://baijiahao.baidu.com/builder/rc/edit"
}
```

- `action`: `"draft_saved"`（草稿已保存）或 `"published"`（已发布）

## 注意事项

- **百家号使用百度账号体系**，登录时使用百度 APP 扫码
- **编辑器自动保存**：百家号编辑器本身有自动保存机制，即使不点"存草稿"按钮，内容也不会丢失
- **Markdown 排版**：默认使用 Markdown 格式，通过 Clipboard API 粘贴为富文本，支持标题、加粗、列表、表格、引用等
- **封面上传**：如未找到封面上传入口会自动跳过，不影响发布流程

## 定时发布

定时发布功能详见 [schedule-publish.md](./schedule-publish.md)。关键点：

- 使用 `--schedule "2026-06-23T07:00:00"` 参数（ISO 8601 格式）
- **封面必填**：定时发布必须传 `--cover` 参数
- 时间限制：当前时间后 1 小时 ~ 7 天内
- 失败自动降级为保存草稿
- cheetah-select 虚拟滚动选择器使用相对键盘导航策略（详见 schedule-publish.md）

测试脚本：`scripts/schedule-publish-test.js`

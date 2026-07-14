---
name: modelscope-image-gen
description: Use this skill when the user requests text-to-image generation or image editing using ModelScope API. Triggers include: "生成图片", "文生图", "text-to-image", "generate image", "编辑图片", "图生图", "edit image", "change image", "modify image", or when the user provides an image and asks to modify it. Supports multiple models with automatic rotation to avoid API rate limits.
agent_created: true
---

# ModelScope Image Generation

This skill provides text-to-image generation and image editing capabilities using ModelScope API-Inference service.

## Overview

ModelScope provides free API access to various AI image generation models. This skill handles:
- **Text-to-Image**: Generate images from text descriptions
- **Image Editing**: Modify existing images based on text instructions

**Default Models:**
- Text-to-Image: `Tongyi-MAI/Z-Image-Turbo`
- Image Editing: `Qwen/Qwen-Image-Edit-2511`

## Quota Management (重要)

ModelScope 生图模型的**模型额度是全局共享的 50次/天**（所有模型加起来），用户总限额 2000次/天。本技能已内置配额管理：

### 限额策略

| 类型 | 总限额 | 说明 |
|------|--------|------|
| text-to-image | 50次/天 | 所有生图模型共享（ModelScope 实际限额） |
| image-edit | 50次/天 | 所有 img2img 模型共享 |

**注意**：ModelScope 生图模型额度是**全局共享的 50次/天**（所有模型加起来），不是每个模型独立50次。

### 行为规则

1. **提交前检查配额** — 每次调用前自动检查剩余次数
2. **配额耗尽立即停止** — 不会无脑轮转所有模型浪费配额
3. **成功后才记录用量** — 轮转失败不会浪费配额，只在图片生成成功后才记录
4. **文章级缓存** — 如果图片文件已存在，直接跳过生成，避免发布失败重试时重复生成
5. **URL 缓存** — 成功生成的图片 URL 会缓存到 `data/url_cache.json`，避免重复生成
6. **用量追踪** — 每日用量持久化到 `data/usage.json`，可随时查看
7. **自动清理** — 7天前的用量记录自动清理

### 查看用量

```bash
python scripts/text_to_image.py --usage
# 或
python scripts/image_edit.py --usage
```

### 退出码

- `0`: 成功
- `1`: 生成失败
- `2`: 配额耗尽（QuotaExceeded）

## Available Models

### Text-to-Image Models
- `Tongyi-MAI/Z-Image-Turbo` (default)
- `Tongyi-MAI/Z-Image`
- `Qwen/Qwen-Image-2512`
- `MusePublic/489_ckpt_FLUX_1`
- `QWQ114514123/WAI-illustrious-SDXL-v16`

### Image-to-Image Models (Image Editing)
- `Qwen/Qwen-Image-Edit-2511` (default)
- `black-forest-labs/FLUX.2-klein-4B`
- `MusePublic/FLUX.1-Kontext-Dev`

**Usage Strategy:**
- 配额充足时，脚本支持自动模型轮转（失败或限流时换下一个模型）
- **配额不足时立即停止轮转**，不会继续尝试浪费剩余配额
- 可以用 `--no-rotate` 禁用轮转，只使用指定模型

## Workflow

### Text-to-Image Generation

1. **检查缓存** — 先查 URL 缓存，命中则直接返回
2. **检查配额** — 查看模型剩余次数
3. **提交任务** — `POST /v1/images/generations`（async 模式）
4. **轮询完成** — `GET /v1/tasks/{task_id}`（每 5 秒，最多 60 次）
5. **下载保存** — 下载图片并缓存 URL

### Image Editing

同上流程，额外需要 base64 编码输入图片。

## Scripts

### `scripts/text_to_image.py`

```bash
python scripts/text_to_image.py --prompt "一只老虎在河边喝水" --output tiger.png
python scripts/text_to_image.py --usage    # 查看用量
```

Arguments:
- `--prompt`: Text description (required)
- `--model`: Model ID (default: `Tongyi-MAI/Z-Image-Turbo`)
- `--size`: Image size (default: `1024x1024`)
- `--output`: Output filename (default: `output.png`)
- `--api-key`: ModelScope API key (or set `MODELSCOPE_API_KEY` env var)
- `--no-rotate`: Disable automatic model rotation (use single model only)
- `--usage`: Show quota usage and exit

### `scripts/image_edit.py`

```bash
python scripts/image_edit.py --image input.jpg --prompt "将衣服换成红色" --output result.png
python scripts/image_edit.py --usage    # 查看用量
```

Arguments:
- `--image`: Input image path (required)
- `--prompt`: Edit instruction (required)
- `--model`: Model ID (default: `Qwen/Qwen-Image-Edit-2511`)
- `--output`: Output filename (default: `output.png`)
- `--api-key`: ModelScope API key (or set `MODELSCOPE_API_KEY` env var)
- `--no-rotate`: Disable automatic model rotation (use single model only)
- `--usage`: Show quota usage and exit

### `scripts/quota_manager.py`

配额管理模块，被上述脚本自动导入。也可独立运行：

```bash
python scripts/quota_manager.py        # 查看用量
python scripts/quota_manager.py clean  # 清理旧记录
```

## API Reference

**Key Points:**
- API base URL: `https://api-inference.modelscope.cn/v1`
- Authentication: Bearer token in `Authorization` header
- Async mode: Required for image generation, set `X-ModelScope-Async-Mode: true`
- Task polling: Check task status at `/v1/tasks/{task_id}`
- Image URL expires after 24 hours
- **Model limit: 50 calls/day (shared across all models)** — 所有模型加起来每天50次
- **User limit: 2000 calls/day** — 用户所有模型总限额

## Examples

**Text-to-Image:**
```
User: "生成一张长颈鹿在河边喝水的图片"
→ Use text_to_image.py with prompt "一只长颈鹿在河边低头喝水，河边有绿树和草地，阳光明媚，高清写实风格"
```

**Image Editing:**
```
User: "把这张图片的衣服换成荧光绿" [uploads image]
→ Use image_edit.py with prompt "将人物的衣服换成荧光绿色，保持其他部分不变"
```

## Notes

- ModelScope 生图模型额度是**全局共享的 50次/天**（所有模型加起来），不是每个模型独立50次
- Image generation typically takes 30-60 seconds
- Supported image formats: JPG, PNG, BMP, TIFF, WEBP
- Maximum image size: 10MB
- **Quota Protection**: Scripts stop immediately when quota is exhausted, preventing wasteful model rotation
- **Success-Only Recording**: 用量只在图片生成成功后才记录，轮转失败不会浪费配额
- **Article-Level Cache**: 如果图片文件已存在，直接跳过生成，避免发布失败重试时重复生成
- **URL Caching**: Successful generation URLs are cached in `data/url_cache.json` to avoid regeneration
- **For automated tasks**: Budget approximately 8-10 calls per article (5 images + retry buffer). With 40/day limit, max 4 articles/day across all automations.

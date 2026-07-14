#!/usr/bin/env python3
"""
ModelScope API Quota Manager - 每日用量追踪与限额控制

功能：
1. 每日按模型追踪 API 调用次数
2. 超出限额时快速失败，避免无意义的轮转
3. URL 缓存：成功生成的图片 URL 持久化，避免重复生成
4. 自动清理过期数据（7天前的记录）

配额策略：
- ModelScope 生图模型额度是全局共享的 50次/天（所有模型加起来），不是每个模型独立50次
- 用户总限额 2000次/天
- 本技能设置总限额为 50 次/天，留缓冲给手动调用
"""
import json
import os
import time
from datetime import datetime, date

# 配额配置
QUOTA_CONFIG = {
    "text_to_image": {
        "total_limit": 50,           # 所有生图模型每日总额（ModelScope 实际限额）
        "models": [
            "Tongyi-MAI/Z-Image-Turbo",
            "Tongyi-MAI/Z-Image",
            "Qwen/Qwen-Image-2512",
            "MusePublic/489_ckpt_FLUX_1",
            "QWQ114514123/WAI-illustrious-SDXL-v16"
        ]
    },
    "image_edit": {
        "total_limit": 50,           # 所有 img2img 模型每日总额
        "models": [
            "Qwen/Qwen-Image-Edit-2511",
            "black-forest-labs/FLUX.2-klein-4B",
            "MusePublic/FLUX.1-Kontext-Dev"
        ]
    }
}

# 数据文件路径
DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")
USAGE_FILE = os.path.join(DATA_DIR, "usage.json")
URL_CACHE_FILE = os.path.join(DATA_DIR, "url_cache.json")


def _get_today() -> str:
    """获取今天的日期字符串 YYYY-MM-DD"""
    return date.today().isoformat()


def _load_json(filepath: dict) -> dict:
    """加载 JSON 文件，不存在则返回空 dict"""
    if os.path.exists(filepath):
        try:
            with open(filepath, 'r', encoding='utf-8') as f:
                return json.load(f)
        except (json.JSONDecodeError, IOError):
            pass
    return {}


def _save_json(filepath: str, data: dict):
    """保存 JSON 文件"""
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    with open(filepath, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def get_today_usage(task_type: str = "text_to_image") -> dict:
    """获取今日用量统计

    Returns:
        {
            "date": "2026-05-28",
            "by_model": {
                "Tongyi-MAI/Z-Image-Turbo": 5,
                "Qwen/Qwen-Image-2512": 3,
                ...
            },
            "total": 8
        }
    """
    usage = _load_json(USAGE_FILE)
    today = _get_today()

    if today not in usage:
        return {"date": today, "by_model": {}, "total": 0}

    today_data = usage[today]
    by_model = {}

    # 只统计属于该 task_type 的模型
    valid_models = set(QUOTA_CONFIG.get(task_type, {}).get("models", []))
    for model, count in today_data.get("by_model", {}).items():
        if model in valid_models:
            by_model[model] = count

    total = sum(by_model.values())
    return {"date": today, "by_model": by_model, "total": total}


def check_quota(task_type: str, model: str) -> tuple[bool, str]:
    """检查配额是否充足

    Args:
        task_type: "text_to_image" 或 "image_edit"
        model: 模型名称

    Returns:
        (allowed, reason)
        - allowed: True 表示可以继续调用
        - reason: 不允许时的原因说明
    """
    config = QUOTA_CONFIG.get(task_type, {})
    if not config:
        return True, ""

    usage = get_today_usage(task_type)

    # 检查总限额
    if usage["total"] >= config["total_limit"]:
        return False, (
            f"今日 {task_type} 总配额已达 {config['total_limit']} 次 "
            f"(已用 {usage['total']} 次)。明日重置。"
        )

    remaining_total = config["total_limit"] - usage["total"]
    print(f"[Quota] {task_type} 总剩余 {remaining_total} 次")
    return True, ""


def record_usage(task_type: str, model: str):
    """记录一次 API 调用

    Args:
        task_type: "text_to_image" 或 "image_edit"
        model: 使用的模型名称
    """
    today = _get_today()
    usage = _load_json(USAGE_FILE)

    if today not in usage:
        usage[today] = {"by_model": {}}

    if model not in usage[today]["by_model"]:
        usage[today]["by_model"][model] = 0

    usage[today]["by_model"][model] += 1
    _save_json(USAGE_FILE, usage)

    count = usage[today]["by_model"][model]
    print(f"[Quota] 已记录调用: {model} (今日第 {count} 次)")


def get_usage_summary() -> str:
    """获取用量摘要（人类可读）"""
    lines = []
    today = _get_today()

    for task_type, config in QUOTA_CONFIG.items():
        usage = get_today_usage(task_type)
        if usage["total"] == 0:
            lines.append(f"[{task_type}] 今日未使用")
            continue

        lines.append(f"[{task_type}] 总计 {usage['total']}/{config['total_limit']}")
        for model, count in sorted(usage["by_model"].items()):
            lines.append(f"  {model}: {count}")

    return "\n".join(lines) if lines else "今日无使用记录"


def clean_old_records(days: int = 7):
    """清理旧的用量记录

    Args:
        days: 保留最近几天的记录
    """
    usage = _load_json(USAGE_FILE)
    today = date.today()

    keys_to_remove = []
    for date_str in usage:
        try:
            record_date = date.fromisoformat(date_str)
            if (today - record_date).days > days:
                keys_to_remove.append(date_str)
        except ValueError:
            keys_to_remove.append(date_str)

    for key in keys_to_remove:
        del usage[key]

    if keys_to_remove:
        _save_json(USAGE_FILE, usage)
        print(f"[Quota] 已清理 {len(keys_to_remove)} 条过期记录")


# ==================== URL 缓存 ====================

def cache_image_url(prompt: str, model: str, size: str, image_url: str, output_path: str):
    """缓存生成的图片 URL

    Args:
        prompt: 生成提示词
        model: 模型名称
        size: 图片尺寸
        image_url: ModelScope 返回的图片 URL
        output_path: 本地保存路径
    """
    cache = _load_json(URL_CACHE_FILE)

    # 用 prompt+model+size 做缓存 key
    cache_key = f"{prompt}|{model}|{size}"
    cache[cache_key] = {
        "url": image_url,
        "output_path": output_path,
        "model": model,
        "cached_at": datetime.now().isoformat(),
        # URL 24小时有效，标记过期时间
        "expires_at": (datetime.now().replace(hour=23, minute=59, second=59)).isoformat()
    }

    _save_json(URL_CACHE_FILE, cache)
    print(f"[Cache] 已缓存图片 URL: {output_path}")


def lookup_url_cache(prompt: str, model: str, size: str) -> dict | None:
    """查找 URL 缓存

    Args:
        prompt: 生成提示词
        model: 模型名称
        size: 图片尺寸

    Returns:
        缓存记录 dict 或 None（未命中/已过期）
    """
    cache = _load_json(URL_CACHE_FILE)
    cache_key = f"{prompt}|{model}|{size}"

    if cache_key not in cache:
        return None

    record = cache[cache_key]

    # 检查是否过期（URL 24小时有效）
    try:
        expires_at = datetime.fromisoformat(record["expires_at"])
        if datetime.now() > expires_at:
            # 清理过期缓存
            del cache[cache_key]
            _save_json(URL_CACHE_FILE, cache)
            return None
    except (KeyError, ValueError):
        return None

    # 检查本地文件是否存在
    if record.get("output_path") and os.path.exists(record["output_path"]):
        print(f"[Cache] 命中缓存: {record['output_path']}")
        return record

    # 本地文件不存在，返回 URL 但标记需重新下载
    return record


def get_cached_or_generate(
    prompt: str,
    model: str,
    size: str,
    output_path: str,
    generate_func,
    task_type: str = "text_to_image",
    article_id: str = None
) -> str:
    """统一入口：先查缓存，缓存未命中再生成

    Args:
        prompt: 提示词
        model: 模型
        size: 尺寸
        output_path: 输出路径
        generate_func: 生成函数，接收 (prompt, model, size)，返回 image_url
        task_type: 任务类型
        article_id: 文章ID（用于文章级缓存，避免发布失败重试时重复生成）

    Returns:
        image_url: 最终的图片 URL

    Raises:
        Exception: 配额不足或生成失败
    """
    # 0. 文章级缓存：如果本地文件已存在，直接返回（避免发布失败重试时重复生成）
    if os.path.exists(output_path):
        print(f"[Cache] 图片文件已存在，跳过生成: {output_path}")
        return f"file://{output_path}"

    # 1. 查缓存
    cached = lookup_url_cache(prompt, model, size)
    if cached:
        # 如果本地文件已存在，直接返回
        if cached.get("output_path") and os.path.exists(cached["output_path"]):
            print(f"[Cache] 图片已存在，跳过生成: {cached['output_path']}")
            return cached["url"]
        # URL 有效但本地文件丢失，尝试重新下载
        print(f"[Cache] URL 缓存命中但本地文件缺失，尝试重新下载...")
        try:
            import requests
            from io import BytesIO
            from PIL import Image
            resp = requests.get(cached["url"], timeout=30)
            resp.raise_for_status()
            os.makedirs(os.path.dirname(output_path), exist_ok=True)
            Image.open(BytesIO(resp.content)).save(output_path)
            print(f"[Cache] 重新下载成功: {output_path}")
            cache_image_url(prompt, model, size, cached["url"], output_path)
            return cached["url"]
        except Exception as e:
            print(f"[Cache] 重新下载失败: {e}，将重新生成")

    # 2. 检查配额
    allowed, reason = check_quota(task_type, model)
    if not allowed:
        raise QuotaExceededError(reason)

    # 3. 记录用量并生成
    record_usage(task_type, model)
    image_url = generate_func(prompt, model, size)

    # 4. 缓存结果
    cache_image_url(prompt, model, size, image_url, output_path)

    return image_url


class QuotaExceededError(Exception):
    """配额耗尽异常"""
    pass


def main():
    """CLI 入口 - 查看用量摘要"""
    import sys
    if len(sys.argv) > 1 and sys.argv[1] == "clean":
        clean_old_records()
        print("清理完成")
    else:
        print(f"ModelScope API 用量报告 ({_get_today()})")
        print("=" * 50)
        print(get_usage_summary())
        print("=" * 50)

        # 清理旧记录
        clean_old_records()


if __name__ == "__main__":
    main()

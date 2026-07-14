#!/usr/bin/env python3
"""
Text-to-Image generation using ModelScope API.
Usage: python text_to_image.py --prompt "prompt text" --output output.png

集成限额控制和 URL 缓存，避免配额浪费。
"""
import argparse
import json
import os
import sys
import time
import requests
from io import BytesIO
from PIL import Image

# 导入配额管理器
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from quota_manager import (
    check_quota, record_usage, cache_image_url,
    get_usage_summary, QuotaExceededError
)

# Load .env file if it exists
def load_env():
    """Load environment variables from .env file."""
    script_dir = os.path.dirname(os.path.abspath(__file__))
    parent_dir = os.path.dirname(script_dir)

    env_paths = [
        os.path.join(script_dir, '.env'),
        os.path.join(parent_dir, '.env'),
        os.path.expanduser('~/.modelscope_env')
    ]

    for env_path in env_paths:
        if os.path.exists(env_path):
            print(f"Loading environment from: {env_path}")
            with open(env_path, 'r') as f:
                for line in f:
                    line = line.strip()
                    if line and not line.startswith('#') and '=' in line:
                        key, value = line.split('=', 1)
                        os.environ[key.strip()] = value.strip()
            break

load_env()

DEFAULT_MODEL = "Tongyi-MAI/Z-Image-Turbo"
BASE_URL = "https://api-inference.modelscope.cn/v1"
DEFAULT_SIZE = "1024x1024"

# Available text-to-image models (for rotation to avoid rate limits)
AVAILABLE_MODELS = [
    "Tongyi-MAI/Z-Image-Turbo",
    "Tongyi-MAI/Z-Image",
    "Qwen/Qwen-Image-2512",
    "MusePublic/489_ckpt_FLUX_1",
    "QWQ114514123/WAI-illustrious-SDXL-v16"
]


def submit_generation(api_key, prompt, model=DEFAULT_MODEL, size=DEFAULT_SIZE):
    """Submit text-to-image task."""
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "X-ModelScope-Async-Mode": "true",
    }

    payload = {
        "model": model,
        "prompt": prompt,
        "n": 1,
        "size": size
    }

    response = requests.post(
        f"{BASE_URL}/images/generations",
        headers=headers,
        data=json.dumps(payload, ensure_ascii=False).encode('utf-8')
    )
    response.raise_for_status()
    return response.json()["task_id"]


def check_task_status(api_key, task_id):
    """Check task status."""
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "X-ModelScope-Task-Type": "image_generation"
    }

    response = requests.get(f"{BASE_URL}/tasks/{task_id}", headers=headers)
    response.raise_for_status()
    return response.json()


def wait_for_completion(api_key, task_id, max_attempts=300, interval=5):
    """Wait for task completion."""
    for attempt in range(1, max_attempts + 1):
        result = check_task_status(api_key, task_id)
        status = result.get("task_status", "UNKNOWN").upper()

        if status in ["SUCCEED", "SUCCEEDED", "SUCCESS"]:
            return result
        elif status in ["FAILED", "FAIL"]:
            error_msg = result.get("errors", {}).get("message", "Unknown error")
            raise Exception(f"Task failed: {error_msg}")

        if attempt < max_attempts:
            time.sleep(interval)

    raise Exception(f"Task timeout after {max_attempts * interval} seconds")


def download_image(image_url, output_path):
    """Download image from URL."""
    response = requests.get(image_url, timeout=30)
    response.raise_for_status()

    os.makedirs(os.path.dirname(output_path) if os.path.dirname(output_path) else ".", exist_ok=True)
    image = Image.open(BytesIO(response.content))
    image.save(output_path)
    return output_path


def generate_single(api_key, prompt, model, size):
    """Generate with a single model, with quota check.

    Returns image_url on success.
    """
    # 检查配额
    allowed, reason = check_quota("text_to_image", model)
    if not allowed:
        raise QuotaExceededError(reason)

    # 提交任务（不记录用量，等成功后再记录）
    task_id = submit_generation(api_key, prompt, model, size)
    print(f"Task submitted. Task ID: {task_id}")
    print(f"Waiting for completion...\n")

    result = wait_for_completion(api_key, task_id)

    if "output_images" in result and len(result["output_images"]) > 0:
        image_url = result["output_images"][0]
        # 成功后才记录用量
        record_usage("text_to_image", model)
        print(f"Image generated: {image_url}")
        return image_url
    else:
        raise Exception(f"No output images from model {model}")


def try_generate_with_rotation(api_key, prompt, model, size):
    """Try to generate image with model rotation on failure.

    改进：每次尝试前检查配额，配额不足立即停止轮转。
    """
    models_to_try = [model] if model != DEFAULT_MODEL else AVAILABLE_MODELS

    for attempt, current_model in enumerate(models_to_try, 1):
        try:
            print(f"Attempt {attempt}/{len(models_to_try)} with model: {current_model}")
            image_url = generate_single(api_key, prompt, current_model, size)

            # 成功 -> 下载并缓存
            return image_url

        except QuotaExceededError as e:
            # 配额耗尽，立即停止
            print(f"[Quota] {e}")
            raise

        except Exception as e:
            print(f"Error with model {current_model}: {e}")
            if attempt < len(models_to_try):
                print(f"Trying next model...")
                continue
            else:
                raise Exception(f"All models failed. Last error: {e}")

    raise Exception("All models failed to generate image")


def main():
    parser = argparse.ArgumentParser(description="Generate images using ModelScope API")
    parser.add_argument("--prompt", help="Text description for image generation")
    parser.add_argument("--model", default=DEFAULT_MODEL, help=f"Model ID (default: {DEFAULT_MODEL})")
    parser.add_argument("--size", default=DEFAULT_SIZE, help=f"Image size (default: {DEFAULT_SIZE})")
    parser.add_argument("--output", default="output.png", help="Output filename (default: output.png)")
    parser.add_argument("--api-key", help="ModelScope API key (or set MODELSCOPE_API_KEY env var)")
    parser.add_argument("--no-rotate", action="store_true", help="Disable automatic model rotation")
    parser.add_argument("--usage", action="store_true", help="Show quota usage and exit")

    args = parser.parse_args()

    # 查看用量模式
    if args.usage:
        print(get_usage_summary())
        sys.exit(0)

    if not args.prompt:
        parser.error("--prompt is required")
        print(get_usage_summary())
        sys.exit(0)

    # Get API key
    api_key = args.api_key or os.getenv("MODELSCOPE_API_KEY")
    if not api_key:
        print("Error: API key required. Use --api-key or set MODELSCOPE_API_KEY environment variable.")
        sys.exit(1)

    try:
        # 文章级缓存：如果图片已存在，直接返回
        if os.path.exists(args.output):
            print(f"[Cache] 图片已存在，跳过生成: {args.output}")
            print(f"Image saved to: {args.output}")
            sys.exit(0)

        # Submit task
        print(f"Submitting generation task...")
        print(f"Prompt: {args.prompt}")
        print(f"Size: {args.size}\n")

        if args.no_rotate:
            # Use single model without rotation
            print(f"Model: {args.model} (rotation disabled)")
            image_url = generate_single(api_key, args.prompt, args.model, args.size)
            download_image(image_url, args.output)
            cache_image_url(args.prompt, args.model, args.size, image_url, args.output)
            print(f"Image saved to: {args.output}")
        else:
            # Use model rotation
            print(f"Using automatic model rotation (starting with: {args.model})")
            image_url = try_generate_with_rotation(api_key, args.prompt, args.model, args.size)
            download_image(image_url, args.output)
            cache_image_url(args.prompt, args.model, args.size, image_url, args.output)
            print(f"Image saved to: {args.output}")

    except QuotaExceededError as e:
        print(f"\n[Quota] 配额已耗尽: {e}")
        print(f"\n当前用量:")
        print(get_usage_summary())
        sys.exit(2)

    except Exception as e:
        print(f"Error: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()

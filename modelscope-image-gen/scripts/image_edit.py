#!/usr/bin/env python3
"""
Image Editing using ModelScope API (Image-to-Image).
Usage: python image_edit.py --image input.jpg --prompt "edit instruction" --output result.png

集成限额控制和 URL 缓存。
"""
import argparse
import base64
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

DEFAULT_MODEL = "Qwen/Qwen-Image-Edit-2511"
BASE_URL = "https://api-inference.modelscope.cn/v1"

# Available image-to-image models (for rotation to avoid rate limits)
AVAILABLE_MODELS = [
    "Qwen/Qwen-Image-Edit-2511",
    "black-forest-labs/FLUX.2-klein-4B",
    "MusePublic/FLUX.1-Kontext-Dev"
]


def encode_image_to_base64(image_path):
    """Encode image to base64 with data URI scheme."""
    with open(image_path, 'rb') as f:
        image_data = f.read()

    ext = image_path.lower()
    if ext.endswith(('.jpg', '.jpeg')):
        mime_type = 'image/jpeg'
    elif ext.endswith('.png'):
        mime_type = 'image/png'
    elif ext.endswith('.bmp'):
        mime_type = 'image/bmp'
    elif ext.endswith('.webp'):
        mime_type = 'image/webp'
    else:
        mime_type = 'image/jpeg'

    encoded = base64.b64encode(image_data).decode('utf-8')
    return f"data:{mime_type};base64,{encoded}"


def submit_edit_task(api_key, image_url, prompt, model=DEFAULT_MODEL):
    """Submit image editing task."""
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "X-ModelScope-Async-Mode": "true",
    }

    payload = {
        "model": model,
        "prompt": prompt,
        "image_url": [image_url],
        "n": 1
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
    print(f"Polling task status (task_id: {task_id})...")

    for attempt in range(1, max_attempts + 1):
        print(f"Attempt {attempt}/{max_attempts}...", end=" ")

        result = check_task_status(api_key, task_id)
        status = result.get("task_status", "UNKNOWN").upper()

        print(f"Status: {status}")

        if status in ["SUCCEED", "SUCCEEDED", "SUCCESS"]:
            print("Task completed successfully!")
            return result
        elif status in ["FAILED", "FAIL"]:
            error_msg = result.get("errors", {}).get("message", "Unknown error")
            raise Exception(f"Task failed: {error_msg}")

        if attempt < max_attempts:
            time.sleep(interval)

    raise Exception(f"Task timeout after {max_attempts * interval} seconds")


def download_image(image_url, output_path):
    """Download image from URL."""
    print(f"Downloading image from: {image_url}")

    response = requests.get(image_url, timeout=30)
    response.raise_for_status()

    os.makedirs(os.path.dirname(output_path) if os.path.dirname(output_path) else ".", exist_ok=True)
    image = Image.open(BytesIO(response.content))
    image.save(output_path)
    return output_path


def edit_single(api_key, image_url, prompt, model):
    """Edit with a single model, with quota check."""
    # 检查配额
    allowed, reason = check_quota("image_edit", model)
    if not allowed:
        raise QuotaExceededError(reason)

    # 提交任务（不记录用量，等成功后再记录）
    task_id = submit_edit_task(api_key, image_url, prompt, model)
    print(f"Task submitted. Task ID: {task_id}")
    print(f"Waiting for completion...\n")

    result = wait_for_completion(api_key, task_id)

    if "output_images" in result and len(result["output_images"]) > 0:
        image_url_result = result["output_images"][0]
        # 成功后才记录用量
        record_usage("image_edit", model)
        print(f"Image edited: {image_url_result}")
        return image_url_result
    else:
        raise Exception(f"No output images from model {model}")


def try_edit_with_rotation(api_key, image_url, prompt, model):
    """Try to edit image with model rotation on failure.

    改进：每次尝试前检查配额，配额不足立即停止轮转。
    """
    models_to_try = [model] if model != DEFAULT_MODEL else AVAILABLE_MODELS

    for attempt, current_model in enumerate(models_to_try, 1):
        try:
            print(f"Attempt {attempt}/{len(models_to_try)} with model: {current_model}")
            image_url_result = edit_single(api_key, image_url, prompt, current_model)
            return image_url_result

        except QuotaExceededError as e:
            print(f"[Quota] {e}")
            raise

        except Exception as e:
            print(f"Error with model {current_model}: {e}")
            if attempt < len(models_to_try):
                print(f"Trying next model...")
                continue
            else:
                raise Exception(f"All models failed. Last error: {e}")

    raise Exception("All models failed to edit image")


def main():
    parser = argparse.ArgumentParser(description="Edit images using ModelScope API")
    parser.add_argument("--image", help="Input image path")
    parser.add_argument("--prompt", help="Edit instruction (e.g., 'change clothes to red')")
    parser.add_argument("--model", default=DEFAULT_MODEL, help=f"Model ID (default: {DEFAULT_MODEL})")
    parser.add_argument("--output", default="output.png", help="Output filename (default: output.png)")
    parser.add_argument("--api-key", help="ModelScope API key (or set MODELSCOPE_API_KEY env var)")
    parser.add_argument("--no-rotate", action="store_true", help="Disable automatic model rotation")
    parser.add_argument("--force", action="store_true",
                        help="Force regeneration even if output file already exists (bypass file cache)")
    parser.add_argument("--usage", action="store_true", help="Show quota usage and exit")

    args = parser.parse_args()

    # 查看用量模式
    if args.usage:
        print(get_usage_summary())
        sys.exit(0)

    if not args.image or not args.prompt:
        parser.error("--image and --prompt are required")

    # Get API key
    api_key = args.api_key or os.getenv("MODELSCOPE_API_KEY")
    if not api_key:
        print("Error: API key required. Use --api-key or set MODELSCOPE_API_KEY environment variable.")
        sys.exit(1)

    try:
        # 文章级缓存：如果图片已存在，直接返回（--force 可绕过，用于重新生成）
        if os.path.exists(args.output) and not args.force:
            print(f"[Cache] 图片已存在，跳过生成: {args.output}")
            print(f"[Cache] 如需重新生成，请加 --force 参数")
            print(f"Image saved to: {args.output}")
            sys.exit(0)

        # Encode image
        print(f"Reading image: {args.image}")
        base64_url = encode_image_to_base64(args.image)
        print(f"Image encoded (length: {len(base64_url)} characters)\n")

        # Submit task
        print("Submitting image editing task...")
        print(f"Prompt: {args.prompt}\n")

        if args.no_rotate:
            print(f"Model: {args.model} (rotation disabled)")
            image_url_result = edit_single(api_key, base64_url, args.prompt, args.model)
            download_image(image_url_result, args.output)
            cache_image_url(args.prompt, args.model, "edit", image_url_result, args.output)
            print(f"Image saved to: {args.output}")
        else:
            print(f"Using automatic model rotation (starting with: {args.model})")
            image_url_result = try_edit_with_rotation(api_key, base64_url, args.prompt, args.model)
            download_image(image_url_result, args.output)
            cache_image_url(args.prompt, args.model, "edit", image_url_result, args.output)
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

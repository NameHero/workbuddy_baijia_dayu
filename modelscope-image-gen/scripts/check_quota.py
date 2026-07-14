#!/usr/bin/env python3
"""
ModelScope API 用量查询工具

官方不提供独立的 GET /quota 接口（已验证返回 404）。
用量信息通过 HTTP 响应头返回：

  - Modelscope-Ratelimit-Model-Requests-Limit:       模型每日总限额
  - Modelscope-Ratelimit-Model-Requests-Remaining:   模型当日剩余次数
  - Modelscope-Ratelimit-Requests-Limit:             账户每日总限额
  - Modelscope-Ratelimit-Requests-Remaining:         账户当日剩余次数

本工具通过发起一次最小生图请求来"探测"响应头，从而获取实时配额。
注意：探测请求会消耗 1 次配额（Z-Image-Turbo 同步模式秒完成，几乎不花钱）。
"""
import argparse
import os
import sys
import requests

BASE_URL = "https://api-inference.modelscope.cn/v1"


def load_api_key() -> str:
    """从 .env 加载 API key"""
    # 1. 环境变量优先
    key = os.environ.get("MODELSCOPE_API_KEY")
    if key:
        return key.strip()

    # 2. 从 skill 目录下的 .env 读取
    candidates = [
        os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"),
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env"),
        os.path.expanduser("~/.modelscope_env"),
    ]
    for env_path in candidates:
        if os.path.exists(env_path):
            with open(env_path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if line and not line.startswith("#") and "=" in line:
                        k, v = line.split("=", 1)
                        if k.strip() == "MODELSCOPE_API_KEY":
                            return v.strip()
    return ""


def query_quota(api_key: str, model: str = "Tongyi-MAI/Z-Image-Turbo") -> dict:
    """
    通过 POST /v1/images/generations (同步模式) 查询实时配额

    Returns:
        {
            "model": str,
            "model_limit": int,
            "model_remaining": int,
            "model_used": int,
            "user_limit": int,
            "user_remaining": int,
            "user_used": int,
        }
    """
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "X-ModelScope-Async-Mode": "false",  # 同步模式，立即返回
    }
    payload = {
        "model": model,
        "prompt": "ping",  # 最小化 token 消耗
        "n": 1,
        "size": "512x512",
    }
    resp = requests.post(
        f"{BASE_URL}/images/generations",
        headers=headers,
        json=payload,
        timeout=30,
    )

    # 提取响应头中的配额信息
    def _int(name: str) -> int:
        try:
            return int(resp.headers.get(name, 0))
        except (TypeError, ValueError):
            return 0

    model_limit = _int("Modelscope-Ratelimit-Model-Requests-Limit")
    model_remaining = _int("Modelscope-Ratelimit-Model-Requests-Remaining")
    user_limit = _int("Modelscope-Ratelimit-Requests-Limit")
    user_remaining = _int("Modelscope-Ratelimit-Requests-Remaining")

    return {
        "model": model,
        "model_limit": model_limit,
        "model_remaining": model_remaining,
        "model_used": model_limit - model_remaining if model_limit else 0,
        "user_limit": user_limit,
        "user_remaining": user_remaining,
        "user_used": user_limit - user_remaining if user_limit else 0,
        "status_code": resp.status_code,
        "request_id": resp.headers.get("X-Request-Id", ""),
    }


def main():
    parser = argparse.ArgumentParser(description="查询 ModelScope API 实时配额")
    parser.add_argument(
        "--model",
        default="Tongyi-MAI/Z-Image-Turbo",
        help="要查询的模型（默认: Tongyi-MAI/Z-Image-Turbo）",
    )
    parser.add_argument(
        "--api-key",
        help="ModelScope API key（默认从环境变量 / .env 读取）",
    )
    parser.add_argument(
        "--all",
        action="store_true",
        help="查询所有生图模型的配额",
    )
    args = parser.parse_args()

    api_key = args.api_key or load_api_key()
    if not api_key:
        print("[ERROR] 未找到 MODELSCOPE_API_KEY，请通过 --api-key 或环境变量传入", file=sys.stderr)
        sys.exit(1)

    models = [
        "Tongyi-MAI/Z-Image-Turbo",
        "Tongyi-MAI/Z-Image",
        "Qwen/Qwen-Image-2512",
        "MusePublic/489_ckpt_FLUX_1",
    ] if args.all else [args.model]

    print("=" * 72)
    print("ModelScope API 实时用量查询")
    print("=" * 72)
    for m in models:
        try:
            info = query_quota(api_key, m)
        except Exception as e:
            print(f"[{m}] 查询失败: {e}")
            continue

        if info["model_limit"] == 0:
            print(f"[{m}] ⚠️ 响应头未返回配额（status={info['status_code']}）")
            continue

        print(f"\n[{m}]")
        print(f"  模型当日: 已用 {info['model_used']:>4} / {info['model_limit']}  (剩余 {info['model_remaining']})")
        print(f"  账户当日: 已用 {info['user_used']:>4} / {info['user_limit']}  (剩余 {info['user_remaining']})")

    print("\n" + "=" * 72)
    print("数据来源: HTTP 响应头 Modelscope-Ratelimit-*-Remaining")
    print("刷新方式: 每次 API 调用都会更新，重置时间每日 UTC+0 / 北京时间 0 点")


if __name__ == "__main__":
    main()

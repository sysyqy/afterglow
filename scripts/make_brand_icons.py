"""生成 afterglow 品牌图标 PNG（SVG 同款构图：深空底 + 地平线 + 升起霞光弧）。"""
from PIL import Image, ImageDraw, ImageFilter
from pathlib import Path
import math

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "web" / "assets"


def make(size: int) -> Image.Image:
    S = 1024  # 超采样基准
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # 圆角深空底（线性渐变）
    grad = Image.new("RGBA", (S, S))
    px = grad.load()
    for y in range(S):
        t = y / (S - 1)
        r = int(0x14 + (0x24 - 0x14) * t)
        g = int(0x1B + (0x1A - 0x1B) * t)
        b = int(0x2E + (0x24 - 0x2E) * t)
        for x in range(S):
            px[x, y] = (r, g, b, 255)
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=232, fill=255)
    img.paste(grad, (0, 0), mask)

    cx, horizon_y = 512, 688
    # 柔和光晕
    halo = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    hd = ImageDraw.Draw(halo)
    hd.ellipse([cx - 470, horizon_y - 420, cx + 470, horizon_y + 260], fill=(255, 179, 107, 70))
    halo = halo.filter(ImageFilter.GaussianBlur(120))
    img.alpha_composite(Image.composite(halo, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))

    # 升起的太阳（半圆 + 竖向渐变橙）
    R = 320
    sun_mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(sun_mask).pieslice([cx - R, horizon_y - R, cx + R, horizon_y + R], 180, 360, fill=255)
    sun = Image.new("RGBA", (S, S))
    sp = sun.load()
    for y in range(horizon_y - R, horizon_y):
        t = (y - (horizon_y - R)) / R  # 0 顶 → 1 地平
        col = (
            int(0xFF + (0xE8 - 0xFF) * t),
            int(0xB3 + (0x72 - 0xB3) * t),
            int(0x6B + (0x4C - 0x6B) * t),
            255,
        )
        for x in range(cx - R, cx + R + 1):
            sp[x, y] = col
    img.alpha_composite(Image.composite(sun, Image.new("RGBA", (S, S), (0, 0, 0, 0)), sun_mask))

    d = ImageDraw.Draw(img)
    # 太阳外缘细弧
    d.arc([cx - R, horizon_y - R, cx + R, horizon_y + R], 180, 360, fill=(255, 230, 199, 110), width=20)
    # 地平线
    d.line([(144, horizon_y), (880, horizon_y)], fill=(255, 244, 228, 255), width=28)
    for x in (144, 880):
        r = 14
        d.ellipse([x - r, horizon_y - r, x + r, horizon_y + r], fill=(255, 244, 228, 255))
    # 地平线下细光
    d.line([(252, horizon_y), (772, horizon_y)], fill=(255, 179, 107, 72), width=8)

    if size != S:
        img = img.resize((size, size), Image.LANCZOS)
    return img


if __name__ == "__main__":
    ASSETS.mkdir(parents=True, exist_ok=True)
    for s in (180, 192, 512):
        make(s).save(ASSETS / f"icon-{s}.png", optimize=True)
    print("icons written")

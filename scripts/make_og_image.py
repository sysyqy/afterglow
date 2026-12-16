"""生成 1200×630 社交分享预览图 web/assets/og-image.png（微信 / Discord / X 通用）。

用法：python scripts/make_og_image.py
依赖：Pillow（PIL）；自动探测系统中文字体，也可用环境变量 AFTERGLOW_FONT_BOLD / AFTERGLOW_FONT_REG / AFTERGLOW_FONT_EN 指定。纯 PIL 生成，文字与弧线边缘干净。
"""
from pathlib import Path
import math
import os
import random
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "web" / "assets" / "og-image.png"

W, H = 1200, 630
S = 1
CW, CH = W * S, H * S


def _pick_font(env_name, win_name, linux_candidates, mac_candidates):
    override = os.environ.get(env_name)
    if override and Path(override).is_file():
        return override
    windir = os.environ.get("WINDIR")
    if windir:
        candidate = Path(windir) / "Fonts" / win_name
        if candidate.is_file():
            return str(candidate)
    for candidate in list(linux_candidates) + list(mac_candidates):
        if Path(candidate).is_file():
            return candidate
    raise FileNotFoundError(f"未找到字体 {win_name}，请设置环境变量 {env_name}")


FONT_BOLD = _pick_font(
    "AFTERGLOW_FONT_BOLD", "msyhbd.ttc",
    ["/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc",
     "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"],
    ["/System/Library/Fonts/PingFang.ttc"],
)
FONT_REG = _pick_font(
    "AFTERGLOW_FONT_REG", "msyh.ttc",
    ["/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
     "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"],
    ["/System/Library/Fonts/PingFang.ttc"],
)
FONT_EN = _pick_font(
    "AFTERGLOW_FONT_EN", "segoeuib.ttf",
    ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"],
    ["/System/Library/Fonts/Supplemental/Arial Bold.ttf"],
)


def font(path, size):
    return ImageFont.truetype(path, size * S)


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def vertical_gradient(img, stops):
    d = ImageDraw.Draw(img)
    for y in range(CH):
        t = y / max(1, CH - 1)
        for i in range(len(stops) - 1):
            p0, c0 = stops[i]
            p1, c1 = stops[i + 1]
            if p0 <= t <= p1:
                k = (t - p0) / max(1e-6, p1 - p0)
                c = lerp(c0, c1, k)
                d.line([(0, y), (CW, y)], fill=c)
                break


def radial_glow(size, center, radius, color, strength=1.0):
    """用若干同心圆 + 高斯模糊做径向柔光，不依赖 numpy。"""
    glow = Image.new("RGBA", size, (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    cx, cy = center
    steps = 18
    for i in range(steps, 0, -1):
        r = radius * (i / steps)
        a = int(255 * strength * (1 - i / steps) ** 1.7)
        if a <= 0:
            continue
        gd.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(*color, a))
    return glow.filter(ImageFilter.GaussianBlur(radius * 0.085))


def horizon_y(x):
    """2× 坐标下的大气地平线：中间略高、两侧下垂。"""
    return 488 + ((x - CW * 0.5) / (CW * 0.5)) ** 2 * 60


def main():
    bg = Image.new("RGB", (CW, CH), (8, 12, 26))
    vertical_gradient(bg, [
        (0.00, (7, 11, 23)),
        (0.42, (13, 20, 43)),
        (0.70, (30, 30, 56)),
        (0.86, (70, 45, 64)),
        (1.00, (23, 20, 38)),
    ])

    # 星空：克制的小点，不抢文字
    stars = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    sd = ImageDraw.Draw(stars)
    rng = random.Random(20261216)
    for _ in range(210):
        x = rng.uniform(0, CW)
        y = rng.uniform(0, 760)
        r = rng.choice([1, 1, 1, 1.5, 2])
        a = rng.randint(40, 155)
        sd.ellipse([x - r, y - r, x + r, y + r], fill=(225, 235, 255, a))
    for _ in range(14):
        x = rng.uniform(420, CW)
        y = rng.uniform(80, 640)
        r = rng.choice([2.4, 3])
        sd.line([(x - 8, y), (x + 8, y)], fill=(230, 238, 255, 70), width=1)
        sd.line([(x, y - 8), (x, y + 8)], fill=(230, 238, 255, 70), width=1)
        sd.ellipse([x - r, y - r, x + r, y + r], fill=(245, 248, 255, 210))
    bg = Image.alpha_composite(bg.convert("RGBA"), stars)

    # 太阳光晕（右侧地平线）
    sun_x, sun_y = 965, 404
    bg = Image.alpha_composite(bg, radial_glow((CW, CH), (sun_x, sun_y), 310, (255, 138, 84), 0.55))
    bg = Image.alpha_composite(bg, radial_glow((CW, CH), (sun_x, sun_y), 155, (255, 180, 122), 0.75))

    # 地平线与地面
    earth = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    ed = ImageDraw.Draw(earth)
    pts = [(x, horizon_y(x)) for x in range(0, CW + 1, 4)]
    ed.polygon([(0, CH)] + pts + [(CW, CH)], fill=(8, 11, 22, 255))
    ed.line(pts, fill=(255, 166, 116, 230), width=5)
    earth_glow = earth.filter(ImageFilter.GaussianBlur(5))
    bg = Image.alpha_composite(bg, earth_glow)
    bg = Image.alpha_composite(bg, earth)

    # 霞光弧线：围绕太阳的三道弧，呼应新品牌 Logo（无横线）
    arc_layer = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    ad = ImageDraw.Draw(arc_layer)
    arcs = [
        (150, 3, 226, 350, (255, 176, 126, 125), 3),
        (212, 4, 222, 346, (255, 152, 102, 175), 4),
        (280, 5, 218, 342, (255, 132, 90, 210), 5),
    ]
    for radius, width, a0, a1, color, w in arcs:
        bbox = [sun_x - radius, sun_y - radius, sun_x + radius, sun_y + radius]
        ad.arc(bbox, start=a0, end=a1, fill=color, width=w * S)
        (a0, a1)
        bbox2 = [sun_x - radius + w * S, sun_y - radius + w * S,
                 sun_x + radius - w * S, sun_y + radius - w * S]
        ad.arc(bbox2, start=a0, end=a1, fill=color, width=max(1, (w - 2) * S))
    bg = Image.alpha_composite(bg, arc_layer.filter(ImageFilter.GaussianBlur(8)))
    bg = Image.alpha_composite(bg, arc_layer)

    # 太阳圆
    sun_layer = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(sun_layer)
    sr = 54
    sdraw.ellipse([sun_x - sr, sun_y - sr, sun_x + sr, sun_y + sr], fill=(255, 224, 186, 255))
    sdraw.ellipse([sun_x - sr + 16, sun_y - sr + 16, sun_x + sr - 16, sun_y + sr - 16], fill=(255, 236, 210, 255))
    bg = Image.alpha_composite(bg, sun_layer)

    # 左上品牌标：弧线 + 太阳
    mark = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    md = ImageDraw.Draw(mark)
    mx, my, ms = 110, 92, 96
    md.rounded_rectangle([mx, my, mx + ms, my + ms], radius=25, fill=(18, 26, 48, 255),
                         outline=(64, 78, 114, 255), width=3)
    cx, cy = mx + ms * 0.50, my + ms * 0.60
    md.arc([cx - 31, cy - 31, cx + 31, cy + 31], start=182, end=338, fill=(255, 168, 114, 255), width=8)
    md.arc([cx - 20, cy - 20, cx + 20, cy + 20], start=190, end=332, fill=(255, 196, 148, 255), width=5)
    md.ellipse([cx + 7, cy - 28, cx + 28, cy - 7], fill=(255, 232, 202, 255))
    bg = Image.alpha_composite(bg, mark)

    # 文本
    d = ImageDraw.Draw(bg)
    d.text((228, 106), "afterglow", font=font(FONT_EN, 40), fill=(244, 246, 252, 255))
    d.text((230, 166), "全球霞光观赏预报", font=font(FONT_REG, 19), fill=(160, 174, 204, 255))

    d.text((112, 262), "ECMWF 主数据源 · 朝霞与晚霞观赏条件", font=font(FONT_BOLD, 22), fill=(255, 172, 122, 255))
    d.text((104, 312), "全球霞光观赏预报", font=font(FONT_BOLD, 86), fill=(249, 250, 254, 255))
    d.text((112, 460), "查看全球地点日出与日落时段的霞光观赏条件",
           font=font(FONT_REG, 25), fill=(204, 214, 235, 255))

    # 底部小字（落在地球暗部）
    d.text((112, CH - 50), "Afterglow · Sunrise & Sunset Glow Forecast", font=font(FONT_REG, 18), fill=(132, 144, 172, 255))
    d.text((CW - 410, CH - 48), "Esri · OpenFreeMap · Open-Meteo", font=font(FONT_EN, 15), fill=(112, 124, 152, 255))

    # 细边框，压缩后边缘干净
    d.rectangle([1, 1, CW - 2, CH - 2], outline=(52, 64, 96, 255), width=2)

    out = bg.convert("RGB").resize((W, H), Image.LANCZOS)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    out.save(OUT, "PNG", optimize=True)
    print(f"saved {OUT} ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
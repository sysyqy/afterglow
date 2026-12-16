"""生成 afterglow 品牌图标 PNG（与 web/assets/logo.svg 同构：深空底 + 霞光弧线 + 太阳微光，无横线）。"""
from PIL import Image, ImageDraw, ImageFilter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "web" / "assets"

BASE = 512
SS = 2  # 2x 超采样：1024 绘制后 LANCZOS 降采样


def _lerp(a, b, t):
    return a + (b - a) * t


def _hex(c):
    return (int(c[1:3], 16), int(c[3:5], 16), int(c[5:7], 16))


def _stops(stops, t):
    """分段线性颜色插值；stops = [(offset, (r,g,b)), ...]"""
    if t <= stops[0][0]:
        return stops[0][1]
    for i in range(len(stops) - 1):
        o0, c0 = stops[i]
        o1, c1 = stops[i + 1]
        if t <= o1:
            k = (t - o0) / (o1 - o0)
            return tuple(int(round(_lerp(c0[j], c1[j], k))) for j in range(3))
    return stops[-1][1]


def make(size: int) -> Image.Image:
    S = BASE * SS
    k = S / BASE
    img = Image.new("RGBA", (S, S), (0, 0, 0, 255))

    # 深空底竖向渐变：满版铺底（apple-touch-icon / maskable 需要不透明满方）
    bg_stops = [(0.0, _hex("#0B1024")), (0.55, _hex("#11132A")), (1.0, _hex("#1D1730"))]
    d = ImageDraw.Draw(img)
    for y in range(S):
        d.line([(0, y), (S, y)], fill=_stops(bg_stops, y / (S - 1)) + (255,))

    # 中心暖色微光（径向渐变近似：高斯模糊圆）
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gx, gy, gr = 256 * k, 272 * k, 190 * k
    gd.ellipse([gx - gr * 0.72, gy - gr * 0.72, gx + gr * 0.72, gy + gr * 0.72], fill=(255, 156, 92, 74))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=90 * k / 2))
    img.alpha_composite(glow)

    # 次级霞光弧（更细、更淡，垫在主弧下方）
    echo = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ed = ImageDraw.Draw(echo)
    ecx, ecy, er, ew = 256 * k, 446.7 * k, 164 * k, 8 * k
    for i in range(241):
        a = (205 + (335 - 205) * i / 240) * 3.141592653589793 / 180
        px, py = ecx + er * __import__("math").cos(a), ecy + er * __import__("math").sin(a)
        ed.ellipse([px - ew / 2, py - ew / 2, px + ew / 2, py + ew / 2], fill=(255, 179, 107, 70))
    img.alpha_composite(echo)

    # 太阳（竖向渐变圆，轻压在弧顶上方）
    sun_mask = Image.new("L", (S, S), 0)
    scx, scy, sr = 256 * k, 224 * k, 42 * k
    ImageDraw.Draw(sun_mask).ellipse([scx - sr, scy - sr, scx + sr, scy + sr], fill=255)
    sun = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sp = sun.load()
    sun_stops = [(0.0, _hex("#FFE7B8")), (0.55, _hex("#FFB36B")), (1.0, _hex("#F5804F"))]
    top, bottom = int(scy - sr), int(scy + sr)
    for y in range(max(0, top), min(S, bottom + 1)):
        col = _stops(sun_stops, (y - top) / max(1, bottom - top))
        for x in range(max(0, int(scx - sr)), min(S, int(scx + sr) + 1)):
            sp[x, y] = col + (255,)
    img.alpha_composite(Image.composite(sun, Image.new("RGBA", (S, S), (0, 0, 0, 0)), sun_mask))

    # 主地平线霞光弧（左暖金 → 中霞橙 → 右珊瑚，沿弧线渐变、圆头端点）
    arc = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ad = ImageDraw.Draw(arc)
    acx, acy, ar, aw = 256 * k, 429.3 * k, 176 * k, 26 * k
    x_left = acx + ar * __import__("math").cos(205 * 3.141592653589793 / 180)
    x_span = 2 * abs(ar * __import__("math").cos(205 * 3.141592653589793 / 180))
    arc_stops = [(0.0, _hex("#FFC98A")), (0.5, _hex("#FF9A5C")), (1.0, _hex("#E97A74"))]
    for i in range(321):
        a = (205 + (335 - 205) * i / 320) * 3.141592653589793 / 180
        px, py = acx + ar * __import__("math").cos(a), acy + ar * __import__("math").sin(a)
        col = _stops(arc_stops, min(1.0, max(0.0, (px - x_left) / x_span)))
        ad.ellipse([px - aw / 2, py - aw / 2, px + aw / 2, py + aw / 2], fill=col + (255,))
    img.alpha_composite(arc)

    if size != S:
        img = img.resize((size, size), Image.LANCZOS)
    return img


if __name__ == "__main__":
    ASSETS.mkdir(parents=True, exist_ok=True)
    for s in (180, 192, 512):
        make(s).save(ASSETS / f"icon-{s}.png", optimize=True)
    print("icons written")
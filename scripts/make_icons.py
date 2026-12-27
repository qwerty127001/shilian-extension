"""Render the 拾链 / LINKHOUND extension icons (no external assets required).

Usage: python scripts/make_icons.py
Outputs public/icons/icon{16,32,48,128}.png and public/icons/icon.svg.
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "icons"
SIZE = 1024
SHAPE_SCALE = 2

INK_DARK = (8, 39, 33, 255)
INK_LIGHT = (26, 90, 76, 255)
CREAM = (244, 235, 216, 255)
AMBER = (244, 181, 94, 255)
AMBER_LIGHT = (255, 209, 136, 255)


def diagonal_gradient(size: int) -> Image.Image:
    """Top-left light forest green → bottom-right deep pine, on RGB."""
    gx = Image.linear_gradient("L").resize((size, size), Image.BICUBIC).rotate(90, expand=True)
    gy = Image.linear_gradient("L").resize((size, size), Image.BICUBIC)
    t = ImageChops.add(gx, gy, scale=2.0)
    return ImageOps.colorize(t, black=INK_DARK[:3], white=INK_LIGHT[:3]).convert("RGBA")


def rounded_mask(size: tuple[int, int], box: tuple[float, float, float, float], radius: float) -> Image.Image:
    """Rounded-rectangle mask that also works on older Pillow (< 8.2)."""
    x0, y0, x1, y1 = box
    r = max(0.0, min(radius, (x1 - x0) / 2, (y1 - y0) / 2))
    mask = Image.new("L", size, 0)
    d = ImageDraw.Draw(mask)
    d.rectangle((x0 + r, y0, x1 - r, y1), fill=255)
    d.rectangle((x0, y0 + r, x1, y1 - r), fill=255)
    if r > 0:
        d.pieslice((x0, y0, x0 + 2 * r, y0 + 2 * r), 180, 270, fill=255)
        d.pieslice((x1 - 2 * r, y0, x1, y0 + 2 * r), 270, 360, fill=255)
        d.pieslice((x0, y1 - 2 * r, x0 + 2 * r, y1), 90, 180, fill=255)
        d.pieslice((x1 - 2 * r, y1 - 2 * r, x1, y1), 0, 90, fill=255)
    return mask


def draw_link(
    center: tuple[float, float],
    *,
    color: tuple[int, int, int, int],
    width: int = 326,
    height: int = 184,
    radius: int = 92,
    thickness: int = 58,
    angle: float = 32.0,
) -> Image.Image:
    s = SHAPE_SCALE
    big = Image.new("RGBA", (SIZE * s, SIZE * s), (0, 0, 0, 0))
    cx, cy = center
    box = [
        (cx - width / 2) * s,
        (cy - height / 2) * s,
        (cx + width / 2) * s,
        (cy + height / 2) * s,
    ]
    layer_size = (SIZE * s, SIZE * s)
    outer = rounded_mask(layer_size, tuple(box), radius * s)
    inner = rounded_mask(
        layer_size,
        (box[0] + thickness * s, box[1] + thickness * s, box[2] - thickness * s, box[3] - thickness * s),
        max(1.0, (radius - thickness) * s),
    )
    mask = ImageChops.subtract(outer, inner)
    colored = Image.new("RGBA", layer_size, color)
    colored.putalpha(mask)
    big = colored
    big = big.rotate(angle, resample=Image.BICUBIC, center=(cx * s, cy * s))
    return big.resize((SIZE, SIZE), Image.LANCZOS)


def four_point_star(cx: int, cy: int, radius: int, inner: float = 0.28) -> list[tuple[float, float]]:
    return [
        (cx, cy - radius),
        (cx + radius * inner, cy - radius * inner),
        (cx + radius, cy),
        (cx + radius * inner, cy + radius * inner),
        (cx, cy + radius),
        (cx - radius * inner, cy + radius * inner),
        (cx - radius, cy),
        (cx - radius * inner, cy - radius * inner),
    ]


def render_master() -> Image.Image:
    # 1) Diagonal gradient.
    canvas = diagonal_gradient(SIZE)

    # 2) Soft corner glows for depth.
    glow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((70, 20, 620, 570), fill=(127, 214, 185, 38))
    gd.ellipse((600, 620, 1150, 1170), fill=(255, 174, 82, 34))
    glow = glow.filter(ImageFilter.GaussianBlur(135))
    canvas = Image.alpha_composite(canvas, glow)

    # 3) Signal rings, upper-right quadrant.
    rings = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    rd = ImageDraw.Draw(rings)
    ring_cx, ring_cy = 842, 184
    for radius, width, alpha in ((170, 15, 52), (256, 14, 42), (342, 13, 32)):
        rd.arc(
            (ring_cx - radius, ring_cy - radius, ring_cx + radius, ring_cy + radius),
            start=-98,
            end=-4,
            fill=(244, 235, 216, alpha),
            width=width,
        )
    canvas = Image.alpha_composite(canvas, rings)

    # 4) Interlocking chain: back link in cream, front link in amber.
    back = draw_link((584, 456), color=CREAM)
    front = draw_link((438, 548), color=AMBER)

    # Drop shadow under both links.
    chain_solid = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    chain_solid = Image.alpha_composite(chain_solid, back)
    chain_solid = Image.alpha_composite(chain_solid, front)
    alpha = chain_solid.getchannel("A").point(lambda a: int(a * 0.42))
    shadow = Image.new("RGBA", (SIZE, SIZE), (3, 21, 18, 0))
    shadow.putalpha(alpha)
    shadow = shadow.filter(ImageFilter.GaussianBlur(22))
    shadow_layer = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    shadow_layer.alpha_composite(shadow, (0, 20))
    canvas = Image.alpha_composite(canvas, shadow_layer)

    # 5) Links.  Put a small background-colored cut at the crossing that sits
    #    *behind* the front link so the pair reads as interlocked at 128 px.
    cut = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(cut).line([(516, 482), (572, 554)], fill=(0, 0, 0, 255), width=88)
    cut = cut.filter(ImageFilter.GaussianBlur(0.8))
    cut_mask = cut.getchannel("A").point(lambda a: int(a * 0.9))
    cut_color = Image.new("RGBA", (SIZE, SIZE), (11, 51, 44, 255))
    cut_color.putalpha(cut_mask)

    canvas = Image.alpha_composite(canvas, back)
    canvas = Image.alpha_composite(canvas, cut_color)
    canvas = Image.alpha_composite(canvas, front)

    # 6) A warm spark and tiny amber orbit highlight.
    accents = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ad = ImageDraw.Draw(accents)
    spark = four_point_star(752, 304, 48)
    ad.polygon(spark, fill=(250, 238, 214, 240))
    ad.ellipse((268, 300, 296, 328), fill=(255, 210, 140, 175))
    ad.ellipse((792, 684, 806, 698), fill=(244, 235, 216, 105))
    canvas = Image.alpha_composite(canvas, accents)

    # 7) Rounded-square icon mask + subtle inner edge.
    mask = rounded_mask((SIZE, SIZE), (0, 0, SIZE - 1, SIZE - 1), 232)
    result = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    result.paste(canvas, (0, 0), mask)

    edge_outer = rounded_mask((SIZE, SIZE), (8, 8, SIZE - 9, SIZE - 9), 225)
    edge_inner = rounded_mask((SIZE, SIZE), (17, 17, SIZE - 18, SIZE - 18), 216)
    edge_mask = ImageChops.subtract(edge_outer, edge_inner).point(lambda a: int(a * 30 / 255))
    edge = Image.new("RGBA", (SIZE, SIZE), (255, 255, 255, 0))
    edge.putalpha(edge_mask)
    result = Image.alpha_composite(result, edge)
    return result


SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-label="拾链 LINKHOUND">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1A5A4C"/><stop offset="1" stop-color="#082721"/>
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="29" fill="url(#bg)"/>
  <g fill="none" stroke="#F4EBD8" stroke-linecap="round" opacity=".22">
    <path d="M108 26a28 28 0 0 1-4 34" stroke-width="2.2"/>
    <path d="M110 15a41 41 0 0 1-7 52" stroke-width="2"/>
  </g>
  <g fill="none" stroke-width="8.5" transform="rotate(32 64 64)">
    <rect x="53" y="38" width="43" height="25" rx="12.5" stroke="#F4EBD8"/>
    <rect x="35" y="53" width="43" height="25" rx="12.5" stroke="#F4B55E"/>
  </g>
  <path d="M94 29l2.8 7.2L104 39l-7.2 2.8L94 49l-2.8-7.2L84 39l7.2-2.8z" fill="#FAEED6"/>
</svg>
"""


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    master = render_master()
    for size in (16, 32, 48, 128):
        icon = master.resize((size, size), Image.LANCZOS)
        icon.save(OUT / f"icon{size}.png", optimize=True)
    (OUT / "icon.svg").write_text(SVG, encoding="utf-8")
    print(f"icons written to {OUT}")


if __name__ == "__main__":
    main()

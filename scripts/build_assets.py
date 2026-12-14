#!/usr/bin/env python3
"""NEXA AI MOBILE - brand asset pipeline (Pillow only).

Reads the user's downloaded originals from a source folder, preserves them under
public/assets/originals/ with their EXACT original filenames, then produces
optimized, descriptively-named derivatives + Android launcher icons.

Usage:
  python3 scripts/build_assets.py [SOURCE_DIR]
Default SOURCE_DIR = /sdcard/Download/NexaAi
"""
import os, sys, json, shutil, hashlib, subprocess
from PIL import Image, ImageOps, ImageFilter, ImageChops, ImageEnhance

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = sys.argv[1] if len(sys.argv) > 1 else "/sdcard/Download/NexaAi"
ASSETS = os.path.join(ROOT, "public", "assets")
ORIG = os.path.join(ASSETS, "originals")

# exact original filenames (verified on device) -> semantic role
ORIGINALS = {
    "40148761a4543493e910218f16d77623fdc243036620fb6abd133b433484cd1d.jpg": "logo_3d",
    "84598381e90debf5d71b628f26da5d5592e9c86cee5b207852966a4e665ae1f9.jpg": "space_bg",
    "c5e455b50be9569368f52df2b5acd6817ddc8348b887411446aa97b348adefd0.jpg": "app_icon",
    "cac80ad9167d95a3239d468dfd1bab8a2280869e0c6fafe5ec9af3bed95e8be9.jpg": "ribbons_bg",
}

def ensure(d):
    os.makedirs(d, exist_ok=True)
    return d

def save_webp(im, path, quality=82, maxw=1280):
    if im.width > maxw:
        im = im.resize((maxw, round(im.height * maxw / im.width)), Image.LANCZOS)
    im = im.convert("RGB")
    # Pillow here lacks a WebP plugin; use the free libwebp `cwebp` binary.
    tmp = path + ".tmp.png"
    im.save(tmp, "PNG")
    subprocess.run(["cwebp", "-q", str(quality), "-m", "6", "-quiet", tmp, "-o", path], check=True)
    os.remove(tmp)
    return im

def cover(im, w, h):
    return ImageOps.fit(im.convert("RGB"), (w, h), Image.LANCZOS, centering=(0.5, 0.5))

def main():
    if not os.path.isdir(SRC):
        raise SystemExit(f"source folder not found: {SRC}")
    missing = [f for f in ORIGINALS if not os.path.isfile(os.path.join(SRC, f))]
    if missing:
        raise SystemExit("missing expected originals: " + ", ".join(missing))

    ensure(ORIG)
    ensure(os.path.join(ASSETS, "branding", "logo"))
    ensure(os.path.join(ASSETS, "branding", "icons"))
    ensure(os.path.join(ASSETS, "branding", "splash"))
    ensure(os.path.join(ASSETS, "backgrounds", "chat"))
    ensure(os.path.join(ASSETS, "backgrounds", "image-studio"))
    ensure(os.path.join(ASSETS, "backgrounds", "video-studio"))
    ensure(os.path.join(ASSETS, "backgrounds", "api-hub"))
    ensure(os.path.join(ASSETS, "agents"))

    manifest = []
    imgs = {}
    for name, role in ORIGINALS.items():
        src = os.path.join(SRC, name)
        dst = os.path.join(ORIG, name)
        if not os.path.exists(dst):
            shutil.copy2(src, dst)
        im = Image.open(src)
        im.load()
        imgs[role] = im
        manifest.append({
            "original": name, "role": role, "format": im.format,
            "dimensions": f"{im.width}x{im.height}",
            "preserved": os.path.relpath(dst, ROOT),
            "sha256": hashlib.sha256(open(src, "rb").read()).hexdigest(),
        })

    logo = imgs["logo_3d"].convert("RGB")
    icon = imgs["app_icon"].convert("RGB")
    space = imgs["space_bg"].convert("RGB")
    ribbons = imgs["ribbons_bg"].convert("RGB")

    outputs = []

    # ---- logos (PNG) ----
    for size in (512, 256, 128):
        p = os.path.join(ASSETS, "branding", "logo", f"nexa-logo-{size}.png")
        logo.resize((size, size), Image.LANCZOS).save(p, "PNG", optimize=True)
        outputs.append(p)
    # primary logo reference
    p = os.path.join(ASSETS, "branding", "nexa-logo-512.png")
    logo.resize((512, 512), Image.LANCZOS).save(p, "PNG", optimize=True)
    outputs.append(p)

    # ---- app icon (square-padded) ----
    corner = icon.getpixel((4, 4))
    sq = ImageOps.pad(icon, (1024, 1024), Image.LANCZOS, color=corner, centering=(0.5, 0.5))
    for size in (512, 192, 96):
        p = os.path.join(ASSETS, "branding", "icons", f"nexa-app-icon-{size}.png")
        sq.resize((size, size), Image.LANCZOS).save(p, "PNG", optimize=True)
        outputs.append(p)

    # ---- adaptive foreground: isolate the bright N with alpha ----
    # Crop tightly to the monogram so the grey squircle border is excluded,
    # then key on chroma (blue/violet strokes) + bright highlights.
    cw, ch = sq.size
    region = sq.crop((int(cw * 0.27), int(ch * 0.20), int(cw * 0.73), int(ch * 0.77))).convert("RGB")
    r_, g_, b_ = region.split()
    mx = ImageChops.lighter(ImageChops.lighter(r_, g_), b_)
    mn = ImageChops.darker(ImageChops.darker(r_, g_), b_)
    chroma = ImageChops.subtract(mx, mn)
    lum = region.convert("L")
    a1 = chroma.point(lambda v: 0 if v < 8 else min(255, (v - 8) * 6))
    a2 = lum.point(lambda v: 0 if v < 150 else min(255, (v - 150) * 3))
    alpha = ImageChops.lighter(a1, a2).filter(ImageFilter.GaussianBlur(0.8))
    fg = region.convert("RGBA")
    fg.putalpha(alpha)
    canvas = Image.new("RGBA", (432, 432), (0, 0, 0, 0))
    target = 288
    r = min(target / fg.width, target / fg.height)
    fg2 = fg.resize((max(1, round(fg.width * r)), max(1, round(fg.height * r))), Image.LANCZOS)
    canvas.paste(fg2, ((432 - fg2.width) // 2, (432 - fg2.height) // 2), fg2)
    p = os.path.join(ASSETS, "branding", "icons", "nexa-adaptive-foreground-432.png")
    canvas.save(p, "PNG", optimize=True)
    outputs.append(p)

    # ---- backgrounds (WebP) ----
    p = os.path.join(ASSETS, "backgrounds", "app-bg.webp"); save_webp(space, p, 80, 1280); outputs.append(p)
    p = os.path.join(ASSETS, "backgrounds", "chat", "chat-bg.webp"); save_webp(ribbons, p, 80, 1280); outputs.append(p)

    # section-specific crops (reuse same art, different framing - not duplicates)
    p = os.path.join(ASSETS, "backgrounds", "api-hub", "api-hub-bg.webp")
    save_webp(ImageOps.fit(ribbons, (1024, 640), Image.LANCZOS, centering=(0.7, 0.5)), p, 80, 1280); outputs.append(p)
    p = os.path.join(ASSETS, "backgrounds", "image-studio", "image-studio-bg.webp")
    save_webp(ImageOps.fit(ribbons, (1024, 640), Image.LANCZOS, centering=(0.25, 0.35)), p, 80, 1280); outputs.append(p)
    p = os.path.join(ASSETS, "backgrounds", "video-studio", "video-studio-bg.webp")
    save_webp(ImageOps.fit(space, (1024, 640), Image.LANCZOS, centering=(0.5, 0.35)), p, 80, 1280); outputs.append(p)

    # splash background (portrait, darkened so overlaid text stays readable)
    splash = cover(ribbons, 720, 1280)
    from PIL import ImageEnhance
    splash = ImageEnhance.Brightness(splash).enhance(0.55)
    p = os.path.join(ASSETS, "branding", "splash", "splash-bg.webp")
    save_webp(splash, p, 82, 720); outputs.append(p)
    # square splash for tablets/landscape
    p = os.path.join(ASSETS, "branding", "splash", "splash-bg-square.webp")
    save_webp(ImageEnhance.Brightness(space).enhance(0.5), p, 82, 1024); outputs.append(p)

    # ---- Android launcher icons ----
    res = os.path.join(ROOT, "android", "res")
    densities = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
    for dpi, px in densities.items():
        d = ensure(os.path.join(res, f"mipmap-{dpi}"))
        sq.resize((px, px), Image.LANCZOS).save(os.path.join(d, "ic_launcher.png"), "PNG", optimize=True)
        sq.resize((px, px), Image.LANCZOS).save(os.path.join(d, "ic_launcher_round.png"), "PNG", optimize=True)
        fgpx = round(px * 108 / 48)  # 108dp at this density
        canvas.resize((fgpx, fgpx), Image.LANCZOS).save(os.path.join(d, "ic_launcher_foreground.png"), "PNG", optimize=True)
        outputs.append(os.path.join(d, "ic_launcher.png"))

    # adaptive icon XML (API 26+)
    anydpi = ensure(os.path.join(res, "mipmap-anydpi-v26"))
    with open(os.path.join(anydpi, "ic_launcher.xml"), "w") as f:
        f.write('<?xml version="1.0" encoding="utf-8"?>\n'
                '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
                '    <background android:drawable="@color/ic_launcher_background" />\n'
                '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
                '</adaptive-icon>\n')
    with open(os.path.join(anydpi, "ic_launcher_round.xml"), "w") as f:
        f.write('<?xml version="1.0" encoding="utf-8"?>\n'
                '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
                '    <background android:drawable="@color/ic_launcher_background" />\n'
                '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
                '</adaptive-icon>\n')
    colors = ensure(os.path.join(res, "values"))
    with open(os.path.join(colors, "colors.xml"), "w") as f:
        f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
                '    <color name="ic_launcher_background">#0B1020</color>\n</resources>\n')

    print(json.dumps({"originals": manifest, "outputs": [os.path.relpath(o, ROOT) for o in outputs]}, indent=2))

if __name__ == "__main__":
    main()
# NEXA AI — Asset Inventory

Generated from the **actual files** in `/sdcard/Download/NexaAi/` (exact filenames, verified on device
on 2026-12-14). Originals are preserved byte-for-byte under `public/assets/originals/` with their
original hashed names. No source filename was invented.

## 1. Originals (preserved, untouched)

| # | Original filename | Visual content | Dimensions | Format | SHA-256 (source) |
|---|---|---|---|---|---|
| 1 | `40148761a4543493e910218f16d77623fdc243036620fb6abd133b433484cd1d.jpg` | 3D orbital **N** logo — glossy violet + cyan lobes, orange/green orbit rings, purple background | 1024×1024 | JPEG | `d478de45…0b66` |
| 2 | `84598381e90debf5d71b628f26da5d5592e9c86cee5b207852966a4e665ae1f9.jpg` | Cosmic nebula + circuit **space background**, bokeh particles, cyan/magenta light | 1024×1024 | JPEG | `9c05a77c…da97` |
| 3 | `c5e455b50be9569368f52df2b5acd6817ddc8348b887411446aa97b348adefd0.jpg` | Dark **app-icon tile** (squircle) with gradient blue→violet N monogram | 1024×990 | JPEG | `1e5f5e6d…9043` |
| 4 | `cac80ad9167d95a3239d468dfd1bab8a2280869e0c6fafe5ec9af3bed95e8be9.jpg` | Translucent glass **light-ribbon** tech background over circuit board | 1024×1024 | JPEG | `e1860ebb…58d` |

All four are **JPEG (no alpha channel)**. There is no transparent logo or vector source in the set.

## 2. Assignment + derivatives

| Original | Assigned component | Final destination path | Dimensions | Format | Optimized / resized? |
|---|---|---|---|---|---|
| 1 | Brand logo (login, header, splash, empty states) | `public/assets/branding/logo/nexa-logo-512.png`<br>`…/logo/nexa-logo-256.png`<br>`…/logo/nexa-logo-128.png` | 512², 256², 128² | PNG | Yes — resized, lossless PNG |
| 1 | Primary logo alias | `public/assets/branding/nexa-logo-512.png` | 512² | PNG | Yes |
| 2 | Global app background | `public/assets/backgrounds/app-bg.webp` | 1024×1024 | WebP | Yes — q80 |
| 2 | Video Studio hero (staged) | `public/assets/backgrounds/video-studio/video-studio-bg.webp` | 1024×640 | WebP | Yes — cover crop + q80 |
| 2 | Square splash (tablet/landscape) | `public/assets/branding/splash/splash-bg-square.webp` | 1024×1024 | WebP | Yes — darkened + q82 |
| 3 | App icon / PWA icons | `public/assets/branding/icons/nexa-app-icon-{512,192,96}.png` | 512², 192², 96² | PNG | Yes — square-padded, resized |
| 3 | Android launcher icons | `android/res/mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png` + `ic_launcher_round.png` | 48–192 px | PNG | Yes — all densities generated |
| 3 | Android adaptive foreground | `android/res/mipmap-*/ic_launcher_foreground.png` | 108–432 px | PNG (alpha) | Yes — monogram isolated via chroma key |
| 3 | Web adaptive mark | `public/assets/branding/icons/nexa-adaptive-foreground-432.png` | 432×432 | PNG (alpha) | Yes |
| 4 | Chat background / watermark | `public/assets/backgrounds/chat/chat-bg.webp` | 1024×1024 | WebP | Yes — q80 |
| 4 | API Hub hero (staged) | `public/assets/backgrounds/api-hub/api-hub-bg.webp` | 1024×640 | WebP | Yes — crop + q80 |
| 4 | Image Studio hero (staged) | `public/assets/backgrounds/image-studio/image-studio-bg.webp` | 1024×640 | WebP | Yes — crop + q80 |
| 4 | Splash background (portrait) | `public/assets/branding/splash/splash-bg.webp` | 720×1280 | WebP | Yes — cover crop, darkened, q82 |

**Original → final mapping:** each destination above lists its source row in the same table; the
pipeline is reproducible with `python3 scripts/build_assets.py /sdcard/Download/NexaAi`.

## 3. Integration status (what is actually wired)

| Screen | Asset used | Wired in code? |
|---|---|---|
| Splash | `branding/splash/splash-bg.webp` + `icons/nexa-app-icon-512.png` | ✅ `public/index.html` + `styles.css` |
| Login | `backgrounds/app-bg.webp` + `icons/nexa-app-icon-512.png` | ✅ `public/app.js` / `styles.css` |
| Header / navigation | `icons/nexa-app-icon-96.png` | ✅ `public/app.js` |
| Main dashboard (Chat home) | `backgrounds/app-bg.webp` (body) + `logo/nexa-logo-256.png` watermark | ✅ |
| AI Chat | `backgrounds/chat/chat-bg.webp`, logo watermark, empty state | ✅ |
| Agent Manager | `icons/nexa-app-icon-96.png` avatars | ✅ |
| Empty / loading states | `logo/nexa-logo-256.png` | ✅ |
| Settings / Providers / Usage / Audit | body background + glass cards | ✅ |
| Android launcher / adaptive icon | mipmap PNGs + adaptive XML | ✅ |
| **Image Studio** | `backgrounds/image-studio/image-studio-bg.webp` | ⚠️ **staged only** — screen not implemented in this build |
| **Video Studio** | `backgrounds/video-studio/video-studio-bg.webp` | ⚠️ **staged only** — screen not implemented |
| **API Discovery Center** | `backgrounds/api-hub/api-hub-bg.webp` | ⚠️ **staged only** — screen not implemented |

## 4. Missing assets (not provided — nothing fabricated)

| Missing asset | Status / mitigation |
|---|---|
| Transparent isolated logo (PNG/SVG) | Not in the set (all JPEG). A transparent **adaptive foreground** was derived for the launcher only; the in-app logo uses the supplied artwork as-is. |
| Main branding poster / wordmark lockup | Not provided. Wordmark is rendered as CSS text (`NEXA AI`) in the brand gradient. |
| Dedicated splash-screen artwork | Not provided. Splash is composed from `ribbons` background + overlaid logo/text (kept separate). |
| Agent-specific artwork (Researcher/Developer/Automation/Reviewer/General) | Not provided. The NEXA mark is used as the avatar fallback; documented rather than invented. |
| Image Studio / Video Studio / API Discovery Center screens | Not implemented in this build. Their backgrounds are stored at the requested paths and are ready to wire. |
| Round/maskable icon source with transparency | Not provided; adaptive foreground derived from the icon tile. |

## 5. Notes
- No image was stretched: all resizes preserve aspect ratio (`fit`/`pad`/`cover`).
- Transparent derivatives have a real alpha channel; no transparent logo was flattened onto a solid background.
- Backgrounds are WebP; logos/icons are PNG. Originals remain JPEG under `originals/`.
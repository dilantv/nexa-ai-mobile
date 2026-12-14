# NEXA AI — Brand Guidelines

Derived from the four supplied NEXA artworks (see `NEXA_ASSET_INVENTORY.md`). The goal is a
consistent, premium, mobile-first identity without redesigning the supplied brand.

## 1. Brand essence
- **Feel:** deep-space, futuristic, premium, calm-but-electric.
- **Motifs:** orbital ring, glossy 3D monogram, glass light-ribbons, particles/bokeh, circuit lines.
- **Voice:** concise, technical, confident. No hype, no fake claims.

## 2. Colour system

Sampled from the actual artwork:

| Role | Observed in art | Hex | Use |
|---|---|---|---|
| Deep space (base) | icon / ribbons | `#05040f` · `#090b23` | app background base |
| Navy surface | space bg | `#0e0e2b` · `#14183c` | cards / surfaces |
| Electric blue | ribbons / logo | `#415f98` · `#5a6e9f` | primary accents |
| Brand blue (UI) | — | `#5b8cff` | buttons, links, focus |
| Cyan | ribbons | `#65a9d2` | highlights, glow |
| Violet | icon / logo | `#5a51ae` · `#542b60` | secondary accent |
| Purple (deep) | logo bg | `#3d1047` · `#361242` | logo plate, gradients |
| Brand violet (UI) | — | `#8b5bff` | gradient end, active states |

**Gradient:** `linear-gradient(135deg, #5b8cff, #8b5bff)` for primary actions, active tabs, splash bar.
**Text:** `#e8eef7` on dark; muted `#8ea0bb`. Never place body text directly on busy artwork.

## 3. Typography
- System sans stack: `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, system-ui, sans-serif`.
- Wordmark: weight 800, letter-spacing ~0.4px, `NEXA` + gradient `AI`.
- Body 15px / 1.5; small 12.5px; section labels 13px uppercase, letter-spacing 0.6px.
- Monospace only for logs/IDs: `ui-monospace, SFMono-Regular, Menlo, monospace`.

## 4. Logo usage
- **Primary logo:** `branding/logo/nexa-logo-512.png` (and 256/128). It has a solid purple plate — treat it as a *badge*, not a transparent mark.
- **App icon:** `branding/icons/nexa-app-icon-512.png` (tile). Used for launcher, splash, header mark, avatars.
- **Minimum sizes:** header mark 28px; avatars 42px; splash 104–128px; never below 24px.
- **Clear space:** ≥ 25% of the mark's width on all sides.
- **Do:** preserve aspect ratio; keep on dark surfaces; use the supplied artwork unchanged.
- **Don't:** stretch, rotate, recolour, add outlines, place on light/busy backgrounds, or crop into the monogram.

## 5. Backgrounds & contrast (mobile-first)
- Global background: `backgrounds/app-bg.webp` at **≤ 55% visual weight** behind a dark overlay
  (`rgba(8,12,20,.78–.96)`). Text must stay on solid/glass panels.
- Section/hero art (chat, studios, API hub) uses `object-fit: cover` with a dark bottom veil
  (`.hero > .hero-veil`). Important content sits in `.hero-body`, never on raw artwork.
- Chat watermark: logo at **5–6% opacity**, non-interactive, top-right.
- Maintain ≥ 4.5:1 contrast for body text and ≥ 3:1 for large text/UI on the composited result.
- On ≤ 360px screens reduce splash logo to ~104px and card padding to 12px.

## 6. Glassmorphism tokens
- Card: `linear-gradient(180deg, rgba(21,29,43,.84), rgba(24,33,49,.80))`,
  border `1px solid rgba(120,150,200,.18)`, `backdrop-filter: blur(10px)`.
- Radius: 14px cards, 11–13px controls, 99px pills.
- Shadow: `0 24px 70px rgba(0,0,0,.55)` for modals/login; `0 8px 22px rgba(80,120,255,.22)` for glow.

## 7. Layout
- Mobile-first, single column, max width 820px centered.
- Sticky top bar + safe-area padding; bottom tab bar with `env(safe-area-inset-bottom)`.
- Portrait-first; backgrounds use `cover` so the focal monogram stays visible.
- Spacing scale: 6 / 10 / 12 / 14 / 16 / 22 px.

## 8. Imagery rules
- Backgrounds → **WebP** (q80–82). Logos/icons → **PNG**. Originals stay JPEG in `originals/`.
- Never upscale beyond source; never distort. Crops use `fit`/`cover` with intentional centering.
- If one image serves several sections, reuse with a different crop/veil (done for studios/API hub),
  don't duplicate identical files.

## 9. Performance
- Lazy considerations: large creative backgrounds are only referenced where used; the shell caches
  the icon/logo/splash in the service worker (`nexa-shell-v2`), not the large section art.
- Serve with long cache headers (static assets, 1h) and `no-store` for HTML/API.
- Android: launcher icons generated at all densities; adaptive icon uses a 108dp safe zone.

## 10. Accessibility
- Interactive elements never sit on raw artwork; they sit on glass panels or solid fills.
- Focus ring: `0 0 0 3px rgba(91,140,255,.18)` + brand border.
- Motion is limited to the splash progress bar and spinner; no auto-playing media.
- All brand images that are decorative use empty `alt=""`; the login/splash logo has descriptive `alt`.

## 11. File naming
- `nexa-logo-{size}.png`, `nexa-app-icon-{size}.png`, `nexa-adaptive-foreground-432.png`
- `app-bg.webp`, `chat-bg.webp`, `image-studio-bg.webp`, `video-studio-bg.webp`, `api-hub-bg.webp`
- `splash-bg.webp`, `splash-bg-square.webp`
- Originals: unchanged hashed filenames under `public/assets/originals/`.
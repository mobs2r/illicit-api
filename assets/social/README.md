# Social marks

These are flat, transparent PNG exports for social avatars and small profile
cards. They use the actual UI glyphs (`⚡` and `🔱`), not replacement geometric
logos. Omerta is green in light mode and red in dark mode; Atlantis is gold in
light mode and blue in dark mode. The banner exports are 2400×900 with a quiet
grid and generous safe space for platform crops.

Files:

- `omerta-zap-light.png`, `omerta-zap-dark.png`
- `atlantis-trident-light.png`, `atlantis-trident-dark.png`
- `omerta-banner-light.png`, `omerta-banner-dark.png`
- `atlantis-banner-light.png`, `atlantis-banner-dark.png`
- `atlantis-banner-tumblr-light.png`, `atlantis-banner-tumblr-dark.png`

The Tumblr exports are 2048×1152 (16:9), matching Tumblr Help Center's
recommended header size, and use `mobs2r.tumblr.com` as the temporary URL.

Regenerate from the Windows glyph source with:

```text
powershell -NoProfile -ExecutionPolicy Bypass -File support/build-social-glyph-assets.ps1
```

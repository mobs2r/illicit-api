# Export the actual UI glyphs, not a replacement logo. This keeps the social
# marks identical to the live ⚡ and 🔱 controls while allowing a solid brand
# color instead of the platform's multicolor emoji rendering.
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Drawing.Common -ErrorAction SilentlyContinue

$root = Join-Path $PSScriptRoot '..\assets\social'
New-Item -ItemType Directory -Force -Path $root | Out-Null

$themes = @(
  @{ site='omerta'; glyph=([char]0x26A1); light='#39ff14'; dark='#a51f24'; lightBg='#f8fff8'; darkBg='#100e0d'; lightInk='#18351d'; darkInk='#f4efea' },
  @{ site='atlantis'; glyph=([char]::ConvertFromUtf32(0x1F531)); light='#d9a94a'; dark='#65b5ff'; lightBg='#f5fbff'; darkBg='#09111c'; lightInk='#173247'; darkInk='#eaf6ff' }
)

function HexColor([string]$hex) {
  return [Drawing.ColorTranslator]::FromHtml($hex)
}

function DrawCenteredGlyph($graphics, [string]$glyph, [string]$fontName, [float]$size, $brush, [float]$cx, [float]$cy) {
  $font = New-Object Drawing.Font($fontName, $size, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
  $measure = $graphics.MeasureString($glyph, $font)
  $graphics.DrawString($glyph, $font, $brush, $cx - ($measure.Width / 2), $cy - ($measure.Height / 2) - 18)
  $font.Dispose()
}

function DrawArcLetters($graphics, [string]$text, [float]$cx, [float]$cy, [float]$radius, [float]$startAngle, [float]$endAngle, $brush) {
  $font = New-Object Drawing.Font('Segoe UI Semibold', 34, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
  $step = if ($text.Length -gt 1) { ($endAngle - $startAngle) / ($text.Length - 1) } else { 0 }
  for ($i = 0; $i -lt $text.Length; $i++) {
    $angle = $startAngle + ($step * $i)
    $radians = $angle * [Math]::PI / 180
    $measure = $graphics.MeasureString($text[$i], $font)
    $x = $cx + ([Math]::Cos($radians) * $radius)
    $y = $cy + ([Math]::Sin($radians) * $radius)
    $state = $graphics.Save()
    $graphics.TranslateTransform([float]$x, [float]$y)
    $graphics.RotateTransform($angle + 90)
    $graphics.DrawString([string]$text[$i], $font, $brush, -($measure.Width / 2), -($measure.Height / 2) - 5)
    $graphics.Restore($state)
  }
  $font.Dispose()
}

function SaveIcon($theme, [string]$mode) {
  $bmp = New-Object Drawing.Bitmap(1024, 1024, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.CompositingMode = [Drawing.Drawing2D.CompositingMode]::SourceCopy
  $g.Clear([Drawing.Color]::Transparent)
  $g.CompositingMode = [Drawing.Drawing2D.CompositingMode]::SourceOver
  $g.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $brush = New-Object Drawing.SolidBrush (HexColor $theme.$mode)
  DrawCenteredGlyph $g $theme.glyph 'Segoe UI Emoji' 760 $brush 512 512
  $path = Join-Path $root ("{0}-{1}-{2}.png" -f $theme.site, ($(if ($theme.site -eq 'omerta') { 'zap' } else { 'trident' })), $mode)
  $bmp.Save($path, [Drawing.Imaging.ImageFormat]::Png)
  $brush.Dispose(); $g.Dispose(); $bmp.Dispose()
}

function SaveBanner($theme, [string]$mode) {
  $bmp = New-Object Drawing.Bitmap(2400, 900, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $bg = HexColor $theme."${mode}Bg"; $mark = HexColor $theme.$mode; $ink = HexColor $theme."${mode}Ink"
  $g.Clear($bg)
  $linePen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(26, $mark.R, $mark.G, $mark.B), 2)
  # Keep the navigation grid concentrated around the mark and let it dissolve
  # before the wordmark, matching the homepage instead of filling the banner.
  for ($x = 0; $x -lt 860; $x += 72) { $g.DrawLine($linePen, $x, 0, $x, 900) }
  for ($y = 0; $y -lt 900; $y += 72) { $g.DrawLine($linePen, 0, $y, 860, $y) }
  $ringPen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(160, $mark.R, $mark.G, $mark.B), 3)
  $g.DrawEllipse($ringPen, 120, 110, 680, 680)
  $g.DrawEllipse($ringPen, 220, 210, 480, 480)
  $g.DrawEllipse((New-Object Drawing.Pen ([Drawing.Color]::FromArgb(72, $mark.R, $mark.G, $mark.B), 2)), 290, 280, 340, 340)
  $brush = New-Object Drawing.SolidBrush $mark
  DrawCenteredGlyph $g $theme.glyph 'Segoe UI Emoji' 430 $brush 460 450
  $arcName = if ($theme.site -eq 'omerta') { 'OMERTA' } else { 'ATLANTIS' }
  DrawArcLetters $g $arcName 460 450 318 -142 -38 (New-Object Drawing.SolidBrush $ink)
  $wordFont = New-Object Drawing.Font('Segoe UI Semibold', 96, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
  $smallFont = New-Object Drawing.Font('Segoe UI', 34, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
  $name = if ($theme.site -eq 'omerta') { 'OMERTA CHAT' } else { 'ATLANTIS CHAT' }
  $url = if ($theme.site -eq 'omerta') { 'omerta.chat' } else { 'ill.up.railway.app' }
  $inkBrush = New-Object Drawing.SolidBrush $ink
  $g.DrawString($name, $wordFont, $inkBrush, 990, 290)
  $g.DrawString($url, $smallFont, $inkBrush, 996, 420)
  $railPen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(190, $mark.R, $mark.G, $mark.B), 5)
  $g.DrawLine($railPen, 996, 520, 2150, 520)
  $g.DrawString('PLAY  /  COLLECT  /  CONNECT', $smallFont, $inkBrush, 996, 565)
  $path = Join-Path $root ("{0}-banner-{1}.png" -f $theme.site, $mode)
  $bmp.Save($path, [Drawing.Imaging.ImageFormat]::Png)
  $inkBrush.Dispose(); $railPen.Dispose(); $smallFont.Dispose(); $wordFont.Dispose(); $brush.Dispose(); $ringPen.Dispose(); $linePen.Dispose(); $g.Dispose(); $bmp.Dispose()
}

function SaveTumblrBanner($theme, [string]$mode) {
  # Tumblr's current Help Center recommends a 2048x1152 (16:9) header.
  $bmp = New-Object Drawing.Bitmap(2048, 1152, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $bg = HexColor $theme."${mode}Bg"; $mark = HexColor $theme.$mode; $ink = HexColor $theme."${mode}Ink"
  $g.Clear($bg)
  $linePen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(28, $mark.R, $mark.G, $mark.B), 2)
  for ($x = 0; $x -lt 900; $x += 80) { $g.DrawLine($linePen, $x, 0, $x, 1152) }
  for ($y = 0; $y -lt 1152; $y += 80) { $g.DrawLine($linePen, 0, $y, 900, $y) }
  $ringPen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(150, $mark.R, $mark.G, $mark.B), 4)
  $g.DrawEllipse($ringPen, 110, 176, 620, 620)
  $g.DrawEllipse($ringPen, 205, 271, 430, 430)
  $g.DrawEllipse((New-Object Drawing.Pen ([Drawing.Color]::FromArgb(72, $mark.R, $mark.G, $mark.B), 2)), 270, 336, 300, 300)
  $brush = New-Object Drawing.SolidBrush $mark
  DrawCenteredGlyph $g $theme.glyph 'Segoe UI Emoji' 390 $brush 420 486
  $arcBrush = New-Object Drawing.SolidBrush $ink
  DrawArcLetters $g 'ATLANTIS' 420 486 294 -142 -38 $arcBrush
  $inkBrush = New-Object Drawing.SolidBrush $ink
  $wordFont = New-Object Drawing.Font('Segoe UI Semibold', 94, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
  $smallFont = New-Object Drawing.Font('Segoe UI', 34, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
  $g.DrawString('ATLANTIS CHAT', $wordFont, $inkBrush, 850, 345)
  $g.DrawString('mobs2r.tumblr.com', $smallFont, $inkBrush, 855, 485)
  $railPen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(190, $mark.R, $mark.G, $mark.B), 5)
  $g.DrawLine($railPen, 855, 585, 1900, 585)
  $g.DrawString('PG ARCADE  /  COMMUNITY CHAT', $smallFont, $inkBrush, 855, 640)
  $path = Join-Path $root ("atlantis-banner-tumblr-{0}.png" -f $mode)
  $bmp.Save($path, [Drawing.Imaging.ImageFormat]::Png)
  $inkBrush.Dispose(); $arcBrush.Dispose(); $railPen.Dispose(); $smallFont.Dispose(); $wordFont.Dispose(); $brush.Dispose(); $ringPen.Dispose(); $linePen.Dispose(); $g.Dispose(); $bmp.Dispose()
}

foreach ($theme in $themes) {
  SaveIcon $theme 'light'; SaveIcon $theme 'dark'
  SaveBanner $theme 'light'; SaveBanner $theme 'dark'
}
# Atlantis has a dedicated Tumblr header export in the platform's 16:9 size.
SaveTumblrBanner $themes[1] 'light'; SaveTumblrBanner $themes[1] 'dark'
Write-Output "Wrote corrected glyph assets to $root"

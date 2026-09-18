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
  $linePen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(38, $mark.R, $mark.G, $mark.B), 2)
  for ($x = 0; $x -lt 2400; $x += 96) { $g.DrawLine($linePen, $x, 0, $x, 900) }
  for ($y = 0; $y -lt 900; $y += 96) { $g.DrawLine($linePen, 0, $y, 2400, $y) }
  $ringPen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(140, $mark.R, $mark.G, $mark.B), 4)
  $g.DrawEllipse($ringPen, 120, 110, 680, 680)
  $g.DrawEllipse($ringPen, 220, 210, 480, 480)
  $brush = New-Object Drawing.SolidBrush $mark
  DrawCenteredGlyph $g $theme.glyph 'Segoe UI Emoji' 500 $brush 460 450
  $wordFont = New-Object Drawing.Font('Segoe UI Semibold', 92, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
  $name = if ($theme.site -eq 'omerta') { 'OMERTA CHAT' } else { 'ATLANTIS CHAT' }
  $g.DrawString($name, $wordFont, (New-Object Drawing.SolidBrush $ink), 980, 320)
  $railPen = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(180, $mark.R, $mark.G, $mark.B), 8)
  $g.DrawLine($railPen, 980, 500, 2040, 500)
  $path = Join-Path $root ("{0}-banner-{1}.png" -f $theme.site, $mode)
  $bmp.Save($path, [Drawing.Imaging.ImageFormat]::Png)
  $railPen.Dispose(); $wordFont.Dispose(); $brush.Dispose(); $ringPen.Dispose(); $linePen.Dispose(); $g.Dispose(); $bmp.Dispose()
}

foreach ($theme in $themes) {
  SaveIcon $theme 'light'; SaveIcon $theme 'dark'
  SaveBanner $theme 'light'; SaveBanner $theme 'dark'
}
Write-Output "Wrote corrected glyph assets to $root"

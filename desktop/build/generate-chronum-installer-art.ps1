Add-Type -AssemblyName System.Drawing

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$mascotPath = Join-Path $root 'frontend\public\chronomancer-mascot.png'
$welcomePath = Join-Path $PSScriptRoot 'chronum-installer-welcome.bmp'
$headerPath = Join-Path $PSScriptRoot 'chronum-installer-header.bmp'

function New-Scene([int]$width, [int]$height) {
  $bitmap = [System.Drawing.Bitmap]::new($width, $height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $graphics.Clear([System.Drawing.Color]::FromArgb(255, 13, 10, 12))

  $wash = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
    [System.Drawing.Rectangle]::new(0, 0, $width, $height),
    [System.Drawing.Color]::FromArgb(255, 15, 10, 12),
    [System.Drawing.Color]::FromArgb(255, 37, 11, 17),
    [System.Drawing.Drawing2D.LinearGradientMode]::Vertical)
  $graphics.FillRectangle($wash, 0, 0, $width, $height)
  $wash.Dispose()

  $glowPath = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $glowPath.AddEllipse([single]($width * .12), [single]($height * .08), [single]($width * .82), [single]($height * .72))
  $glow = [System.Drawing.Drawing2D.PathGradientBrush]::new($glowPath)
  $glow.CenterColor = [System.Drawing.Color]::FromArgb(65, 193, 27, 48)
  $glow.SurroundColors = @([System.Drawing.Color]::FromArgb(0, 19, 11, 14))
  $graphics.FillPath($glow, $glowPath)
  $glow.Dispose()
  $glowPath.Dispose()

  $glyphFont = [System.Drawing.Font]::new('Consolas', 8, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $glyphBrush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(27, 255, 74, 91))
  $glyphs = @('<', '>', '/', '\', '[', ']', '{', '}', '(', ')', '#', '*')
  for ($y = 2; $y -lt $height; $y += 10) {
    for ($x = 1; $x -lt $width; $x += 9) {
      $index = (($x * 5) + ($y * 3) + [int]($x * $y / 13)) % $glyphs.Length
      $graphics.DrawString($glyphs[$index], $glyphFont, $glyphBrush, [single]$x, [single]$y)
    }
  }
  $glyphFont.Dispose()
  $glyphBrush.Dispose()

  return @{ Bitmap = $bitmap; Graphics = $graphics }
}

function Draw-ClockField($graphics, [int]$centerX, [int]$centerY, [int]$radius, [int]$alpha) {
  $outer = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb($alpha, 246, 51, 72), 1)
  $outer.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash
  $graphics.DrawArc($outer, [single]($centerX - $radius), [single]($centerY - $radius), [single]($radius * 2), [single]($radius * 2), 194, 147)
  $graphics.DrawArc($outer, [single]($centerX - $radius), [single]($centerY - $radius), [single]($radius * 2), [single]($radius * 2), 13, 108)
  $outer.Dispose()
  $tick = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb([int]($alpha * .72), 255, 116, 128), 1)
  foreach ($angle in @(214, 252, 294, 330, 28, 63, 101, 143)) {
    $radians = $angle * [Math]::PI / 180
    $inner = $radius - 3
    $x1 = $centerX + [Math]::Cos($radians) * $inner
    $y1 = $centerY + [Math]::Sin($radians) * $inner
    $x2 = $centerX + [Math]::Cos($radians) * ($radius + 2)
    $y2 = $centerY + [Math]::Sin($radians) * ($radius + 2)
    $graphics.DrawLine($tick, [single]$x1, [single]$y1, [single]$x2, [single]$y2)
  }
  $tick.Dispose()
}

$portrait = New-Scene 164 314
$g = $portrait.Graphics
Draw-ClockField $g 82 77 83 42
Draw-ClockField $g 82 77 73 28

# The fine rail and its open nodes frame the existing mascot without covering it.
$rail = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(74, 229, 44, 64), 1)
$rail.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dot
$g.DrawLine($rail, 12, 26, 12, 286)
foreach ($point in @(@(12, 50), @(12, 174), @(12, 267))) {
  $g.DrawEllipse($rail, [single]($point[0] - 2), [single]($point[1] - 2), 4, 4)
}
$rail.Dispose()

$mascot = [System.Drawing.Image]::FromFile($mascotPath)
$dest = [System.Drawing.Rectangle]::new(-24, 7, 212, 301)
$shadowMatrix = [System.Drawing.Imaging.ColorMatrix]::new()
$shadowMatrix.Matrix00 = 0
$shadowMatrix.Matrix11 = 0
$shadowMatrix.Matrix22 = 0
$shadowMatrix.Matrix33 = .36
$shadowMatrix.Matrix40 = .035
$shadowMatrix.Matrix41 = .015
$shadowMatrix.Matrix42 = .02
$shadowAttributes = [System.Drawing.Imaging.ImageAttributes]::new()
$shadowAttributes.SetColorMatrix($shadowMatrix)
$g.DrawImage($mascot, [System.Drawing.Rectangle]::new(-21, 10, 212, 301), 0, 0, $mascot.Width, $mascot.Height, [System.Drawing.GraphicsUnit]::Pixel, $shadowAttributes)
$g.DrawImage($mascot, $dest, 0, 0, $mascot.Width, $mascot.Height, [System.Drawing.GraphicsUnit]::Pixel)
$shadowAttributes.Dispose()
$mascot.Dispose()

# A short dark falloff protects the final silhouette against the bitmap edge.
$foot = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
  [System.Drawing.Rectangle]::new(0, 264, 164, 50),
  [System.Drawing.Color]::FromArgb(0, 13, 10, 12),
  [System.Drawing.Color]::FromArgb(156, 13, 10, 12),
  [System.Drawing.Drawing2D.LinearGradientMode]::Vertical)
$g.FillRectangle($foot, 0, 264, 164, 50)
$foot.Dispose()
$g.Dispose()
$portrait.Bitmap.Save($welcomePath, [System.Drawing.Imaging.ImageFormat]::Bmp)
$portrait.Bitmap.Dispose()

$header = New-Scene 150 57
$h = $header.Graphics
Draw-ClockField $h 115 28 24 72
Draw-ClockField $h 115 28 16 42
$signal = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(126, 246, 51, 72), 1)
$signal.DashStyle = [System.Drawing.Drawing2D.DashStyle]::Dash
$route = [System.Drawing.PointF[]]@(
  [System.Drawing.PointF]::new(0, 43),
  [System.Drawing.PointF]::new(28, 43),
  [System.Drawing.PointF]::new(38, 33),
  [System.Drawing.PointF]::new(54, 33),
  [System.Drawing.PointF]::new(63, 22),
  [System.Drawing.PointF]::new(76, 22),
  [System.Drawing.PointF]::new(88, 34),
  [System.Drawing.PointF]::new(103, 34),
  [System.Drawing.PointF]::new(113, 27),
  [System.Drawing.PointF]::new(150, 27)
)
$h.DrawLines($signal, $route)
$signal.Dispose()
$h.Dispose()
$header.Bitmap.Save($headerPath, [System.Drawing.Imaging.ImageFormat]::Bmp)
$header.Bitmap.Dispose()

Write-Output "Created $welcomePath and $headerPath from the approved Chronum mascot."

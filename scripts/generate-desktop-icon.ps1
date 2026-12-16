param(
  [string]$OutputDirectory = (Join-Path $PSScriptRoot "..\desktop\assets"),
  [string]$Source = (Join-Path $PSScriptRoot "..\desktop\assets\dashbear.png")
)
# Package the original DashBear white bear into PNG-backed Windows icon sizes.
Add-Type -AssemblyName System.Drawing
$output = [System.IO.Path]::GetFullPath($OutputDirectory)
[System.IO.Directory]::CreateDirectory($output) | Out-Null
$sourceImage = [System.Drawing.Bitmap]::FromFile((Resolve-Path -LiteralPath $Source).Path)
$sizes = @(16, 24, 32, 48, 64, 128, 256)
$frames = [System.Collections.Generic.List[byte[]]]::new()
try {
  foreach ($size in $sizes) {
    $bitmap = [System.Drawing.Bitmap]::new($size, $size)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $stream = [System.IO.MemoryStream]::new()
    try {
      $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $graphics.DrawImage($sourceImage, 0, 0, $size, $size)
      $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
      $frames.Add($stream.ToArray())
    } finally {
      $graphics.Dispose()
      $bitmap.Dispose()
      $stream.Dispose()
    }
  }
} finally { $sourceImage.Dispose() }

[System.IO.File]::WriteAllBytes((Join-Path $output 'dashbear.png'), $frames[-1])
$writer = [System.IO.BinaryWriter]::new([System.IO.File]::Create((Join-Path $output 'dashbear.ico')))
try {
  $writer.Write([uint16]0)
  $writer.Write([uint16]1)
  $writer.Write([uint16]$sizes.Count)
  $offset = 6 + 16 * $sizes.Count
  for ($i = 0; $i -lt $sizes.Count; $i++) {
    $edge = [byte]($sizes[$i] % 256)
    $writer.Write([byte[]]@($edge, $edge, 0, 0))
    $writer.Write([uint16]1)
    $writer.Write([uint16]32)
    $writer.Write([uint32]$frames[$i].Length)
    $writer.Write([uint32]$offset)
    $offset += $frames[$i].Length
  }
  foreach ($frame in $frames) { $writer.Write($frame) }
} finally { $writer.Dispose() }

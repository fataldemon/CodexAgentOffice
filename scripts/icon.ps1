# Compile the vector app mark into a multiresolution Windows icon for PyInstaller.
param([Parameter(Mandatory=$true)][string]$Source, [Parameter(Mandatory=$true)][string]$Destination)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
[xml]$art = Get-Content -LiteralPath $Source -Raw -Encoding UTF8
$sizes = 16,24,32,48,64,128,256
$images = @()
foreach ($size in $sizes) {
    $visual = [Windows.Media.DrawingVisual]::new()
    $context = $visual.RenderOpen()
    $context.PushTransform([Windows.Media.ScaleTransform]::new($size / 64.0,$size / 64.0))
    foreach ($shape in $art.svg.path) {
        $brush = [Windows.Media.SolidColorBrush]::new([Windows.Media.ColorConverter]::ConvertFromString($shape.fill))
        $context.DrawGeometry($brush,$null,[Windows.Media.Geometry]::Parse($shape.d))
    }
    $context.Pop()
    $context.Close()
    $bitmap = [Windows.Media.Imaging.RenderTargetBitmap]::new($size,$size,96,96,[Windows.Media.PixelFormats]::Pbgra32)
    $bitmap.Render($visual)
    $png = [Windows.Media.Imaging.PngBitmapEncoder]::new()
    $png.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
    $stream = [IO.MemoryStream]::new()
    $png.Save($stream)
    $images += ,$stream.ToArray()
    $stream.Dispose()
}
$file = [IO.BinaryWriter]::new([IO.File]::Open($Destination,[IO.FileMode]::CreateNew))
try {
    $file.Write([uint16]0)
    $file.Write([uint16]1)
    $file.Write([uint16]$sizes.Length)
    $offset = 6 + 16 * $sizes.Length
    for ($i = 0; $i -lt $sizes.Length; $i++) {
        $side = [byte]($sizes[$i] % 256)
        $file.Write([byte[]]($side,$side,0,0))
        $file.Write([uint16]1)
        $file.Write([uint16]32)
        $file.Write([int]$images[$i].Length)
        $file.Write([int]$offset)
        $offset += $images[$i].Length
    }
    foreach ($bytes in $images) { $file.Write([byte[]]$bytes) }
} finally { $file.Dispose() }

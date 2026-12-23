$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationCore,WindowsBase
function New-IconFrame([int]$size) {
    $v=[Windows.Media.DrawingVisual]::new()
    $ctx=$v.RenderOpen()
    $ctx.PushTransform([Windows.Media.ScaleTransform]::new($size/256,$size/256))
    $bg=[Windows.Media.LinearGradientBrush]::new([Windows.Media.ColorConverter]::ConvertFromString('#20C5A7'),[Windows.Media.ColorConverter]::ConvertFromString('#07385B'),68)
    $bg.GradientStops.Add([Windows.Media.GradientStop]::new([Windows.Media.ColorConverter]::ConvertFromString('#00817F'),0.49))
    $ctx.DrawRoundedRectangle($bg,$null,[Windows.Rect]::new(4,4,248,248),57,57)
    # Serif T and an amber annotation pencil.
    $ctx.DrawGeometry([Windows.Media.Brushes]::White,$null,[Windows.Media.Geometry]::Parse('M32 52 H180 L183 98 H172 Q165 69 143 69 H121 V166 Q121 181 132 181 V194 H64 V181 Q85 181 85 166 V69 H69 Q47 69 40 98 H29 Z'))
    $gold=[Windows.Media.BrushConverter]::new().ConvertFromString('#FFCE70')
    $ctx.DrawGeometry($gold,$null,[Windows.Media.Geometry]::Parse('M147 163 L196 114 L220 138 L171 187 L141 194 Z M202 108 L209 101 Q215 95 221 101 L233 113 Q239 119 233 125 L226 132 Z'))
    if($size -ge 32){
        $ctx.DrawGeometry([Windows.Media.Brushes]::Ivory,$null,[Windows.Media.Geometry]::Parse('M147 163 L171 187 L141 194 Z'))
        $ctx.DrawRoundedRectangle($gold,$null,[Windows.Rect]::new(68,208,141,8),4,4)
    }
    $ctx.Pop()
    $ctx.Close()
    $bmp=[Windows.Media.Imaging.RenderTargetBitmap]::new($size,$size,96,96,[Windows.Media.PixelFormats]::Pbgra32)
    $bmp.Render($v)
    $enc=[Windows.Media.Imaging.PngBitmapEncoder]::new()
    $enc.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bmp))
    $stream=[IO.MemoryStream]::new()
    $enc.Save($stream)
    return ,$stream.ToArray()
}
$sizes=16,20,24,32,40,48,64,96,128,256
$frames=@{}
$writer=[IO.BinaryWriter]::new([IO.MemoryStream]::new())
$writer.Write([int16]0)
$writer.Write([int16]1)
$writer.Write([int16]$sizes.Count)
$offset=6+16*$sizes.Count
foreach($s in $sizes){
    $frames[$s]=New-IconFrame $s
    $writer.Write([byte]($s%256))
    $writer.Write([byte]($s%256))
    $writer.Write([int16]0)
    $writer.Write([int16]1)
    $writer.Write([int16]32)
    $writer.Write([int]$frames[$s].Length)
    $writer.Write([int]$offset)
    $offset+=$frames[$s].Length
}
foreach($s in $sizes){$writer.Write($frames[$s])}
[IO.File]::WriteAllBytes("$PSScriptRoot\..\App\desktop.ico",$writer.BaseStream.ToArray())
[IO.File]::WriteAllBytes("$PSScriptRoot\..\App\web\brand.png",$frames[256])
$writer.Dispose()

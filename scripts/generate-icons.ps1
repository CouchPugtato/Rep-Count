$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$iconDirectory = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\icons'))
[System.IO.Directory]::CreateDirectory($iconDirectory) | Out-Null
foreach ($size in @(180, 192, 512)) {
    $bitmap = [System.Drawing.Bitmap]::new($size, $size)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $brush = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml('#c9f06a'))
    try {
        $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $graphics.Clear([System.Drawing.ColorTranslator]::FromHtml('#155f42'))
        $graphics.ScaleTransform($size / 512.0, $size / 512.0)
        foreach ($rect in @(@(128,240,256,32,8), @(128,176,40,160,10), @(88,200,40,112,10), @(344,176,40,160,10), @(384,200,40,112,10))) {
            $shape = [System.Drawing.Drawing2D.GraphicsPath]::new()
            try {
                $x, $y, $width, $height, $radius = $rect
                $diameter = $radius * 2
                $shape.AddArc($x, $y, $diameter, $diameter, 180, 90)
                $shape.AddArc($x + $width - $diameter, $y, $diameter, $diameter, 270, 90)
                $shape.AddArc($x + $width - $diameter, $y + $height - $diameter, $diameter, $diameter, 0, 90)
                $shape.AddArc($x, $y + $height - $diameter, $diameter, $diameter, 90, 90)
                $shape.CloseFigure()
                $graphics.FillPath($brush, $shape)
            } finally { $shape.Dispose() }
        }
        $filename = if ($size -eq 180) { 'apple-touch-icon.png' } else { "icon-$size.png" }
        $bitmap.Save((Join-Path $iconDirectory $filename), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $brush.Dispose()
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

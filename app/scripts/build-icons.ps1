Add-Type -AssemblyName System.Drawing

$RootDir = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$AssetsDir = Join-Path $RootDir 'app\assets'
$WebDir = Join-Path $RootDir 'web'
New-Item -ItemType Directory -Force -Path $AssetsDir | Out-Null

function New-RoundedRectPath {
  param([float]$x, [float]$y, [float]$w, [float]$h, [float]$r)
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Render-AppIconBitmap {
  param([int]$Size, [ValidateSet('main', 'stop')][string]$Variant = 'main')
  $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $s = $Size / 256.0

  # Obsidian squircle background with refined subtle sheen
  $tileRect = New-RoundedRectPath (8 * $s) (8 * $s) (240 * $s) (240 * $s) (56 * $s)
  $gradBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(0, 0)),
    (New-Object System.Drawing.PointF($Size, $Size)),
    ([System.Drawing.Color]::FromArgb(255, 36, 36, 34)),
    ([System.Drawing.Color]::FromArgb(255, 16, 16, 15))
  )
  $g.FillPath($gradBrush, $tileRect)

  # Subtle specular inner rim
  $rimRect = New-RoundedRectPath (10 * $s) (10 * $s) (236 * $s) (236 * $s) (54 * $s)
  $rimPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(38, 255, 255, 255), [Math]::Max(1.0, 2.5 * $s))
  $g.DrawPath($rimPen, $rimRect)

  if ($Variant -eq 'main') {
    # Three precision ascending warm-ivory signal bars
    $b1 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(175, 247, 247, 245))
    $b2 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(225, 247, 247, 245))
    $b3 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 247, 247, 245))

    $p1 = New-RoundedRectPath (56 * $s) (142 * $s) (28 * $s) (58 * $s) (14 * $s)
    $p2 = New-RoundedRectPath (102 * $s) (106 * $s) (28 * $s) (94 * $s) (14 * $s)
    $p3 = New-RoundedRectPath (148 * $s) (72 * $s) (28 * $s) (128 * $s) (14 * $s)

    $g.FillPath($b1, $p1)
    $g.FillPath($b2, $p2)
    $g.FillPath($b3, $p3)

    # Refined warm amber-vermilion beacon dot at peak
    $pt1 = New-Object System.Drawing.PointF(([float](172 * $s)), ([float](46 * $s)))
    $pt2 = New-Object System.Drawing.PointF(([float](210 * $s)), ([float](84 * $s)))
    $dotBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
      $pt1,
      $pt2,
      ([System.Drawing.Color]::FromArgb(255, 245, 158, 11)),
      ([System.Drawing.Color]::FromArgb(255, 217, 72, 38))
    )
    $g.FillEllipse($dotBrush, ([float](174 * $s)), ([float](46 * $s)), ([float](36 * $s)), ([float](36 * $s)))

    $b1.Dispose(); $b2.Dispose(); $b3.Dispose(); $dotBrush.Dispose()
    $p1.Dispose(); $p2.Dispose(); $p3.Dispose()
  } else {
    # Minimalist stop square in muted warm ivory
    $stopBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(225, 235, 233, 226))
    $stopPath = New-RoundedRectPath (84 * $s) (84 * $s) (88 * $s) (88 * $s) (20 * $s)
    $g.FillPath($stopBrush, $stopPath)
    $stopBrush.Dispose(); $stopPath.Dispose()
  }

  $gradBrush.Dispose(); $rimPen.Dispose(); $tileRect.Dispose(); $rimRect.Dispose()
  $g.Dispose()
  return $bmp
}

function Save-MultiSizeIco {
  param([string]$OutPath, [string]$Variant = 'main')
  $sizes = @(256, 64, 48, 32, 16)
  $pngBytesList = @()

  foreach ($sz in $sizes) {
    $bmp = Render-AppIconBitmap -Size $sz -Variant $Variant
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngBytesList += ,($ms.ToArray())
    $ms.Dispose()
    $bmp.Dispose()
  }

  $fs = New-Object System.IO.FileStream($OutPath, [System.IO.FileMode]::Create)
  $bw = New-Object System.IO.BinaryWriter($fs)

  # ICONDIR header
  $bw.Write([uint16]0)
  $bw.Write([uint16]1)
  $bw.Write([uint16]$sizes.Count)

  $offset = 6 + (16 * $sizes.Count)
  for ($i = 0; $i -lt $sizes.Count; $i++) {
    $sz = $sizes[$i]
    $data = $pngBytesList[$i]
    $bw.Write([byte]($(if ($sz -eq 256) { 0 } else { $sz })))
    $bw.Write([byte]($(if ($sz -eq 256) { 0 } else { $sz })))
    $bw.Write([byte]0)
    $bw.Write([byte]0)
    $bw.Write([uint16]1)
    $bw.Write([uint16]32)
    $bw.Write([uint32]$data.Length)
    $bw.Write([uint32]$offset)
    $offset += $data.Length
  }

  foreach ($data in $pngBytesList) {
    $bw.Write($data)
  }

  $bw.Close()
  $fs.Close()
}

$mainIco = Join-Path $AssetsDir 'fin-aihot.ico'
$stopIco = Join-Path $AssetsDir 'fin-aihot-stop.ico'
$webIco = Join-Path $WebDir 'favicon.ico'
$previewPng = Join-Path $AssetsDir 'icon-preview.png'

Save-MultiSizeIco -OutPath $mainIco -Variant 'main'
Save-MultiSizeIco -OutPath $stopIco -Variant 'stop'
Copy-Item -Path $mainIco -Destination $webIco -Force

# Save preview PNG for visual inspection
$previewBmp = Render-AppIconBitmap -Size 256 -Variant 'main'
$previewBmp.Save($previewPng, [System.Drawing.Imaging.ImageFormat]::Png)
$previewBmp.Dispose()

# Archive raw .bat files into app/scripts and create sleek .lnk shortcuts with custom icons
$ScriptsDir = Join-Path $RootDir 'app\scripts'
New-Item -ItemType Directory -Force -Path $ScriptsDir | Out-Null
foreach ($oldBat in @('启动金融AI-HOT.bat', '停止金融AI-HOT.bat')) {
  $srcBat = Join-Path $RootDir $oldBat
  if (Test-Path $srcBat) {
    Move-Item -Path $srcBat -Destination (Join-Path $ScriptsDir $oldBat) -Force
  }
}

$wsh = New-Object -ComObject WScript.Shell
$launchPs1 = Join-Path $RootDir 'app\launch-win.ps1'

$startLnk = $wsh.CreateShortcut((Join-Path $RootDir '金融 AI HOT.lnk'))
$startLnk.TargetPath = 'powershell.exe'
$startLnk.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launchPs1`" -Action start"
$startLnk.WorkingDirectory = $RootDir
$startLnk.IconLocation = "$mainIco,0"
$startLnk.WindowStyle = 7
$startLnk.Description = '启动 金融 AI HOT 并自动打开网页研究终端'
$startLnk.Save()

$stopLnk = $wsh.CreateShortcut((Join-Path $RootDir '停止 金融 AI HOT.lnk'))
$stopLnk.TargetPath = 'powershell.exe'
$stopLnk.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launchPs1`" -Action stop"
$stopLnk.WorkingDirectory = $RootDir
$stopLnk.IconLocation = "$stopIco,0"
$stopLnk.WindowStyle = 7
$stopLnk.Description = '停止后台运行的 金融 AI HOT 服务'
$stopLnk.Save()

Write-Output 'ICONS_AND_SHORTCUTS_CREATED_OK'

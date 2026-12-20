param(
  [Parameter(Mandatory = $true)][int]$Port,
  [Parameter(Mandatory = $true)][int]$ServerPid,
  [Parameter(Mandatory = $true)][string]$Title,
  [Parameter(Mandatory = $true)][string]$Token,
  [Parameter(Mandatory = $true)][string]$DataDir
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$script:HubUrl = "http://localhost:$Port"
$script:HealthUrl = "http://127.0.0.1:$Port/api/health"
$script:ShutdownUrl = "http://127.0.0.1:$Port/api/shutdown"
$script:ServerPid = $ServerPid
$script:Token = $Token
$script:DataDir = $DataDir
$script:Title = $Title
$script:notify = $null
$script:timer = $null
$script:hubIcon = $null
$script:watch = $null
$script:serverProc = $null
$script:closed = $false

function New-HubIcon {
  try {
    $size = 32
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::Transparent)
    $bg = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 99, 102, 241))
    $g.FillEllipse($bg, 0, 0, $size, $size)
    $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 3
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $points = @(
      (New-Object System.Drawing.PointF 10, 21),
      (New-Object System.Drawing.PointF 10, 11),
      (New-Object System.Drawing.PointF 16, 17),
      (New-Object System.Drawing.PointF 22, 11),
      (New-Object System.Drawing.PointF 22, 21)
    )
    $g.DrawLines($pen, $points)
    $g.Dispose()
    $hIcon = $bmp.GetHicon()
    $icon = [System.Drawing.Icon]::FromHandle($hIcon)
    $bmp.Dispose()
    $bg.Dispose()
    $pen.Dispose()
    return $icon
  } catch {
    return [System.Drawing.SystemIcons]::Application
  }
}

function Close-Tray {
  if ($script:closed) { return }
  $script:closed = $true
  try { if ($script:timer) { $script:timer.Stop() } } catch {}
  try { if ($script:watch) { $script:watch.Stop() } } catch {}
  try {
    if ($script:notify) {
      $script:notify.Visible = $false
      $script:notify.Dispose()
    }
  } catch {}
  [System.Windows.Forms.Application]::Exit()
}

function Open-Hub {
  try {
    Start-Process $script:HubUrl
  } catch {
    try {
      $script:notify.ShowBalloonTip(4000, $script:Title, "Could not open a browser. Open $script:HubUrl", [System.Windows.Forms.ToolTipIcon]::Warning)
    } catch {}
  }
}

function Quit-Hub {
  try {
    Invoke-WebRequest -UseBasicParsing -Uri $script:ShutdownUrl -Method POST -Headers @{ "x-hub-token" = $script:Token } -TimeoutSec 3 | Out-Null
  } catch {}
  Start-Sleep -Milliseconds 250
  try {
    if (Get-Process -Id $script:ServerPid -ErrorAction SilentlyContinue) {
      Stop-Process -Id $script:ServerPid -Force -ErrorAction SilentlyContinue
    }
  } catch {}
  Close-Tray
}

# The tray outlives nothing: without its server it has no reason to exist.
try {
  $script:serverProc = [System.Diagnostics.Process]::GetProcessById($ServerPid)
} catch {
  exit 0
}

$tooltip = "$Title - localhost:$Port"
if ($tooltip.Length -gt 63) { $tooltip = $tooltip.Substring(0, 63) }

$script:hubIcon = New-HubIcon
$script:notify = New-Object System.Windows.Forms.NotifyIcon
$script:notify.Icon = $script:hubIcon
$script:notify.Text = $tooltip
$script:notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$openItem = $menu.Items.Add("Open Mockup Hub")
$openItem.add_Click({ Open-Hub })
$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator)) | Out-Null
$dataItem = $menu.Items.Add("Open data folder")
$dataItem.add_Click({ try { Start-Process $script:DataDir } catch {} })
$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator)) | Out-Null
$quitItem = $menu.Items.Add("Quit Mockup Hub")
$quitItem.add_Click({ Quit-Hub })

$script:notify.ContextMenuStrip = $menu
# One left click opens the site (a double click would open it twice). Right click shows the menu.
$script:notify.add_MouseClick({
  param($src, $e)
  if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Open-Hub }
})

# However the server ends (tray Quit, `cli.mjs stop`, Ctrl+C, a crash), remove the icon cleanly,
# so no dead icon stays in the notification area until the mouse passes over it.
$script:watch = New-Object System.Windows.Forms.Timer
$script:watch.Interval = 1000
$script:watch.add_Tick({
  try {
    if ($script:serverProc.HasExited) { Close-Tray }
  } catch {
    Close-Tray
  }
})
$script:watch.Start()

$script:timer = New-Object System.Windows.Forms.Timer
$script:timer.Interval = 4000
$script:timer.add_Tick({
  # A request to a closed port blocks this (UI) thread for about 2 s on Windows; skip it when the server is gone.
  try { if ($script:serverProc.HasExited) { Close-Tray; return } } catch {}
  try {
    $health = Invoke-RestMethod -Uri $script:HealthUrl -TimeoutSec 2
    if ($health.pid -and [int]$health.pid -ne [int]$script:ServerPid) {
      Close-Tray
    }
  } catch {
    Close-Tray
  }
})
$script:timer.Start()

[System.Windows.Forms.Application]::Run()

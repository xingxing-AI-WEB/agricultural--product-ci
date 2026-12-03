# 批量截图：把 页面重构/设计稿/运营端/html/*.html 渲染为同目录 PNG
# 用法：powershell -File 本脚本（需完整访问权限，Chrome 的 mojo IPC 被沙箱拦截）
$ErrorActionPreference = 'Stop'
$root    = 'C:\Users\EDY\Desktop\agricultural--product'
$htmlDir = Join-Path $root '页面重构\设计稿\运营端\html'
$outDir  = Join-Path $root '页面重构\设计稿\运营端'
$chrome  = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$profile = Join-Path $env:TEMP 'chrome-design-shots'

# 个别宽页需要更大的窗口
$windowMap = @{
    'goods-edit.html'      = '1440,2600'
    'freight.html'         = '1440,2600'
    'settlement-config.html' = '1600,2800'
    'farmer-detail.html'   = '1440,2600'
    'user-detail.html'     = '1440,2800'
    'order-detail.html'    = '1440,2800'
}
$defaultWin = '1440,2400'

$files = Get-ChildItem $htmlDir -Filter *.html | Sort-Object Name
Write-Output ("待截图 {0} 个文件" -f $files.Count)
$ok = 0; $fail = @()

foreach ($f in $files) {
    $name  = [System.IO.Path]::GetFileNameWithoutExtension($f.Name)
    $png   = Join-Path $outDir ("{0}.png" -f $name)
    $win   = if ($windowMap.ContainsKey($f.Name)) { $windowMap[$f.Name] } else { $defaultWin }
    $url   = 'file:///' + ($f.FullName -replace '\\', '/')
    $args = @(
        '--headless=new', '--disable-gpu', '--no-sandbox',
        '--disable-crash-reporter', '--disable-crashpad',
        "--user-data-dir=$profile",
        '--hide-scrollbars', '--virtual-time-budget=4000',
        "--window-size=$win",
        "--screenshot=$png", $url
    )
    & $chrome @args 2>&1 | Out-Null
    if (Test-Path $png) {
        $size = (Get-Item $png).Length
        Write-Output ("OK  {0,-28} {1,8} bytes" -f $name, $size)
        $ok++
    } else {
        Write-Output ("FAIL {0}" -f $name)
        $fail += $name
    }
}

Write-Output ("完成：成功 {0}，失败 {1}" -f $ok, $fail.Count)
if ($fail.Count -gt 0) { Write-Output ('失败列表: ' + ($fail -join ', ')) }

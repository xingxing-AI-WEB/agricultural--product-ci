# 截图脚本：把 admin 运行中的页面按路由截图为 PNG，供与设计稿对比
# 用法：powershell -ExecutionPolicy Bypass -File shot-pages.ps1 -BaseUrl http://127.0.0.1:5199 -Pages login,dashboard
param(
    [string]$BaseUrl = 'http://127.0.0.1:5199',
    [string]$OutDir  = 'C:\Users\EDY\Desktop\agricultural--product\.shots',
    [string[]]$Pages = @()
)

$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$profile = Join-Path $env:TEMP 'chrome-admin-shots'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# 路由表：每项 "名称|路径"
$routes = @(
    'login|/#/adm',
    'dashboard|/#/dashboard',
    'goods|/#/goods',
    'goods-edit|/#/goods/edit',
    'order|/#/order',
    'farmer|/#/farmer',
    'finance|/#/finance',
    'settlement|/#/settlement',
    'stats|/#/stats',
    'users|/#/users',
    'stores|/#/stores',
    'freight|/#/freight',
    'merchant-dashboard|/#/merchant/dashboard',
    'merchant-shop|/#/merchant/shop',
    'merchant-stats|/#/merchant/stats',
    'merchant-care|/#/merchant/care',
    'love|/#/fund/love',
    'commission|/#/commission',
    'fulfill|/#/fulfill',
    'cert|/#/content/cert',
    'role|/#/system/role',
    'admin|/#/system/admin',
    'audit|/#/system/audit',
    'message|/#/message',
    'charity|/#/charity/projects'
)

$map = @{}
foreach ($r in $routes) {
    $parts = $r.Split('|')
    $map[$parts[0]] = $parts[1]
}

if ($Pages.Count -eq 0) { $Pages = $map.Keys | Sort-Object }

foreach ($p in $Pages) {
    if (-not $map.ContainsKey($p)) { Write-Output "SKIP unknown: $p"; continue }
    $url = "$BaseUrl$($map[$p])"
    $png = Join-Path $OutDir "$p.png"
    if (Test-Path $png) { Remove-Item $png -Force }
    $chromeArgs = @(
        '--headless=new', '--disable-gpu', '--no-sandbox',
        '--disable-crash-reporter', '--disable-crashpad',
        "--user-data-dir=$profile", '--hide-scrollbars',
        '--virtual-time-budget=8000', '--window-size=1440,900',
        "--screenshot=$png", $url
    )
    & $chrome @chromeArgs 2>&1 | Out-Null
    if (Test-Path $png) {
        Write-Output ("OK   {0,-22} {1,8} bytes" -f $p, (Get-Item $png).Length)
    } else {
        Write-Output ("FAIL {0}" -f $p)
    }
}

param(
    [int]$Port = 4173,
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverEntry = Join-Path $projectRoot 'dist\server\server\http\server.js'

if (-not (Test-Path -LiteralPath $serverEntry -PathType Leaf)) {
    throw "未找到构建后的服务入口：$serverEntry。请先运行 构建发布包.ps1。"
}

$localAppData = $env:LOCALAPPDATA
if ([string]::IsNullOrWhiteSpace($localAppData)) {
    $localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
}

$env:IMAGE_REFINE_DATA_ROOT = Join-Path $localAppData 'ImageTileRefineCanvas'
$env:PORT = [string]$Port

$bundledNode = Join-Path $projectRoot 'runtime\node.exe'
if (Test-Path -LiteralPath $bundledNode -PathType Leaf) {
    $nodePath = $bundledNode
}
else {
    $nodePath = (Get-Command node.exe -ErrorAction Stop).Source
}
if (-not $NoBrowser) {
    Start-Process -FilePath "http://localhost:$Port"
}

Write-Host "图片分块 AI 细化自由画布：http://localhost:$Port"
Write-Host "运行数据：$env:IMAGE_REFINE_DATA_ROOT"
# 网页服务从当前目录定位 dist/client，允许从快捷方式或其他目录启动。
Push-Location -LiteralPath $projectRoot
try {
    & $nodePath $serverEntry
}
finally {
    Pop-Location
}

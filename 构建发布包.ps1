param(
    [switch]$SkipTests,
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$releaseRoot = Join-Path $projectRoot 'release'
$stagingRoot = Join-Path $releaseRoot 'staging'
$packageRoot = Join-Path $stagingRoot '图片分块AI细化自由画布'
$version = (Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw '发布版本号无效。' }
$zipPath = Join-Path $releaseRoot "image-tile-refine-canvas-windows-x64-v$version.zip"

function Assert-ChildPath {
    param([string]$Root, [string]$Path)
    $resolvedRoot = [System.IO.Path]::GetFullPath($Root).TrimEnd('\') + '\'
    $resolvedPath = [System.IO.Path]::GetFullPath($Path)
    if (-not $resolvedPath.StartsWith($resolvedRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "路径越界：$resolvedPath"
    }
}

function Copy-ReleaseItem {
    param([string]$Source, [string]$Destination)
    if (Test-Path -LiteralPath $Source) {
        Copy-Item -LiteralPath $Source -Destination $Destination -Recurse
    }
}

Push-Location $projectRoot
try {
    if (-not $SkipBuild) {
        if (-not $SkipTests) {
            & npm.cmd test
            if ($LASTEXITCODE -ne 0) { throw '测试失败，停止构建发布包。' }
        }
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw '构建失败，停止生成发布包。' }
    }
}
finally {
    Pop-Location
}

Assert-ChildPath -Root $releaseRoot -Path $stagingRoot
if (Test-Path -LiteralPath $stagingRoot) {
    Remove-Item -LiteralPath $stagingRoot -Recurse -Force
}
New-Item -ItemType Directory -Path $packageRoot -Force | Out-Null

Copy-ReleaseItem -Source (Join-Path $projectRoot 'dist') -Destination $packageRoot
Copy-ReleaseItem -Source (Join-Path $projectRoot 'package.json') -Destination $packageRoot
Copy-ReleaseItem -Source (Join-Path $projectRoot 'package-lock.json') -Destination $packageRoot
Copy-ReleaseItem -Source (Join-Path $projectRoot 'run.ps1') -Destination $packageRoot
Copy-ReleaseItem -Source (Join-Path $projectRoot 'README.md') -Destination $packageRoot

$nodeCommand = Get-Command node.exe -ErrorAction Stop
$runtimeDestination = Join-Path $packageRoot 'runtime'
New-Item -ItemType Directory -Path $runtimeDestination -Force | Out-Null
Copy-Item -LiteralPath $nodeCommand.Source -Destination (Join-Path $runtimeDestination 'node.exe')
$nodeVersion = (& $nodeCommand.Source --version).Trim()
[System.IO.File]::WriteAllText((Join-Path $runtimeDestination 'runtime-version.txt'), "Node.js $nodeVersion`nWindows x64`n", [System.Text.UTF8Encoding]::new($false))

$scriptsDestination = Join-Path $packageRoot 'scripts'
New-Item -ItemType Directory -Path $scriptsDestination -Force | Out-Null
Copy-ReleaseItem -Source (Join-Path $projectRoot 'scripts\smoke-test.mjs') -Destination $scriptsDestination

Push-Location $projectRoot
try {
    $dependencyPaths = @(& npm.cmd ls --omit=dev --all --parseable)
    if ($LASTEXITCODE -ne 0) { throw '无法解析当前已验证的生产依赖。' }
}
finally {
    Pop-Location
}

$resolvedProjectRoot = [System.IO.Path]::GetFullPath($projectRoot).TrimEnd('\')
$nodeModulesRoot = Join-Path $resolvedProjectRoot 'node_modules'
foreach ($dependencyPath in ($dependencyPaths | Sort-Object Length)) {
    if ([string]::IsNullOrWhiteSpace($dependencyPath)) { continue }
    $resolvedDependency = [System.IO.Path]::GetFullPath($dependencyPath)
    if ($resolvedDependency -eq $resolvedProjectRoot) { continue }
    Assert-ChildPath -Root $nodeModulesRoot -Path $resolvedDependency
    $relativeDependency = $resolvedDependency.Substring($resolvedProjectRoot.Length + 1)
    $destination = Join-Path $packageRoot $relativeDependency
    if (Test-Path -LiteralPath $destination) { continue }
    New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
    Copy-Item -LiteralPath $resolvedDependency -Destination $destination -Recurse
}

$productionModules = Join-Path $packageRoot 'node_modules'
if (-not (Test-Path -LiteralPath $productionModules -PathType Container)) {
    throw "发布包缺少生产 node_modules：$productionModules"
}

$inventoryPath = Join-Path $packageRoot 'release-files.sha256'
$inventoryLines = Get-ChildItem -LiteralPath $packageRoot -Recurse -File |
    Where-Object { $_.FullName -ne $inventoryPath } |
    Sort-Object FullName |
    ForEach-Object {
        $relative = $_.FullName.Substring($packageRoot.Length + 1).Replace('\', '/')
        $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        "$hash  $relative"
    }
[System.IO.File]::WriteAllLines($inventoryPath, $inventoryLines, [System.Text.UTF8Encoding]::new($false))

if (Test-Path -LiteralPath $zipPath) {
    Remove-Item -LiteralPath $zipPath -Force
}
Compress-Archive -LiteralPath $packageRoot -DestinationPath $zipPath -CompressionLevel Optimal
Write-Host "部署包：$zipPath"

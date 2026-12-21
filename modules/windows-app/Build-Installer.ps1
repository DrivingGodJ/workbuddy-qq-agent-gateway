[CmdletBinding()]
param(
    [string] $DotNetPath,
    [string] $IsccPath
)

$ErrorActionPreference = 'Stop'
$projectDir = $PSScriptRoot
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $projectDir '../..')).Path

if (!$DotNetPath) {
    $candidates = @(
        (Get-Command dotnet.exe -ErrorAction SilentlyContinue).Source
        (Join-Path $env:LOCALAPPDATA 'Programs/dotnet/dotnet.exe')
    )
    $DotNetPath = $candidates | Where-Object {
        $_ -and (Test-Path -LiteralPath $_) -and ((& $_ --list-sdks) -match '^10\.')
    } | Select-Object -First 1
}
if (!$DotNetPath) { throw 'The .NET 10 SDK is required. Set -DotNetPath if it is installed outside PATH.' }

if (!$IsccPath) {
    $IsccPath = @(
        (Get-Command ISCC.exe -ErrorAction SilentlyContinue).Source
        (Join-Path $env:LOCALAPPDATA 'Programs/Inno Setup 6/ISCC.exe')
        (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Inno Setup 6/ISCC.exe')
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
}
if (!$IsccPath) { throw 'Inno Setup 6 is required. Set -IsccPath to its compiler.' }

$stageName = 'windows-installer-payload-' + [guid]::NewGuid().ToString('N')
$build = (New-Item -Path (Join-Path $repoRoot 'build') -ItemType Directory -Force).FullName
$stage = (New-Item -Path (Join-Path $build $stageName) -ItemType Directory).FullName
$output = (New-Item -Path (Join-Path $repoRoot 'dist') -ItemType Directory -Force).FullName
$version = (Get-Content -LiteralPath (Join-Path $repoRoot 'package.json') -Raw | ConvertFrom-Json).version

Push-Location -LiteralPath $repoRoot
try {
    & npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw 'Installing locked gateway dependencies failed.' }
    & $DotNetPath publish (Join-Path $projectDir 'WorkBuddyQQGateway.csproj') -c Release -o $stage -p:DebugType=None -p:DebugSymbols=false
    if ($LASTEXITCODE -ne 0) { throw 'Publishing the WinUI app failed.' }
    & node.exe scripts/prepare-voice.mjs (Join-Path $stage 'gateway')
    if ($LASTEXITCODE -ne 0) { throw 'Offline speech recognition packaging or verification failed.' }
    Copy-Item -LiteralPath 'docs/WINDOWS.zh-CN.md','docs/WINDOWS.en.md' -Destination $stage
    & $IsccPath /Qp "/DAppVersion=$version" "/DPayloadDir=$stage" "/DDestination=$output" (Join-Path $projectDir 'Installer.iss')
    if ($LASTEXITCODE -ne 0) { throw 'Compiling the Windows installer failed.' }
    Get-Item -LiteralPath (Join-Path $output "WorkBuddyQQGateway-$version-win-x64-setup.exe")
}
finally {
    Pop-Location
    if (Test-Path -LiteralPath $stage) {
        $resolvedStage = (Resolve-Path -LiteralPath $stage).Path
        if ([IO.Path]::GetDirectoryName($resolvedStage) -eq $build -and
            [IO.Path]::GetFileName($resolvedStage) -eq $stageName -and
            !((Get-Item -LiteralPath $resolvedStage).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint))) {
            Remove-Item -LiteralPath $resolvedStage -Recurse -Force
        }
    }
}

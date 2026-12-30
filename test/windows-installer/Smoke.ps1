# Run on a clean hosted Windows runner. Never install into a developer's profile.
[CmdletBinding()]
param([Parameter(Mandatory)][string[]] $Installers)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !$IsWindows) {
    throw 'Installer checks require a clean hosted Windows runner.'
}
$base = (New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ('QQ install ' + [guid]::NewGuid()))).FullName
$products = foreach ($file in $Installers) {
    $package = Get-Item -LiteralPath $file
    if ($package.Name -notmatch '^(WorkBuddyQQGateway|DoubaoQQGateway)-.+-win-x64-setup\.exe$') {
        throw "Unknown installer $file"
    }
    $name = $Matches[1]
    $key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$($name)_is1"
    if (Test-Path -LiteralPath $key) { throw "Existing installation of $name" }
    $folder = Join-Path $base $name
    [pscustomobject]@{
        Name = $name
        Installer = $package.FullName
        Folder = $folder
        App = Join-Path $folder "$name.exe"
        Remove = Join-Path $folder 'uninstall\unins000.exe'
        Key = $key
    }
}

function Invoke-SetupCheck([string]$File, [string]$Arguments, [bool]$ExpectFailure = $false) {
    $log = Join-Path $base ("setup-" + [guid]::NewGuid() + '.log')
    $process = Start-Process -FilePath $File -ArgumentList ("/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG=`"$log`" " + $Arguments) -Wait -PassThru
    if (($process.ExitCode -ne 0) -ne $ExpectFailure) {
        if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 20 | Write-Host }
        throw "Unexpected setup result for $File ($($process.ExitCode))"
    }
}

function Assert-Installed($Product, [bool]$Expected) {
    foreach ($path in @($Product.App, $Product.Remove, $Product.Key)) {
        if ((Test-Path -LiteralPath $path) -ne $Expected) { throw "Unexpected installation state for $path" }
    }
    if ($Expected) {
        foreach ($module in @('docker-cleanup.js','turn-dispatch.js')) {
            if (!(Test-Path -LiteralPath (Join-Path $Product.Folder "gateway\src\qq\$module"))) {
                throw "Missing packaged module $module"
            }
        }
    }
}

$products = @($products)
if ($products.Count -lt 1 -or $products.Count -gt 2) { throw 'Expected one or two installers' }
for ($round = 0; $round -lt $products.Count; $round++) {
    if ($round) { [array]::Reverse($products) }
    foreach ($product in $products) {
        Invoke-SetupCheck $product.Installer ('/DIR="' + $product.Folder + '"')
        Assert-Installed $product $true
        Write-Host "Installed $($product.Name)"
    }
    $first = $products[0]
    if ($products.Count -eq 2) {
        $other = $products[1]
        $hash = (Get-FileHash -LiteralPath $other.App).Hash
        Invoke-SetupCheck $first.Installer ('/DIR="' + $other.Folder + '"') $true
        Write-Host 'Rejected the directory of the other edition'
    }
    Invoke-SetupCheck $first.Installer ('/DIR="' + $first.Folder + '"')
    Assert-Installed $first $true
    Write-Host "Reinstalled $($first.Name)"
    foreach ($product in $products) {
        Invoke-SetupCheck $product.Remove ''
        Assert-Installed $product $false
        if ($products.Count -eq 2 -and $product.Name -eq $first.Name) {
            Assert-Installed $other $true
            if ((Get-FileHash -LiteralPath $other.App).Hash -ne $hash) { throw 'Other edition changed' }
        }
        Write-Host "Removed $($product.Name)"
    }
}

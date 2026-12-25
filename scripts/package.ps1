$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Split-Path -Parent $PSScriptRoot
$project = Join-Path $root 'LiveChanger.csproj'
$version = ([xml](Get-Content $project -Raw)).Project.PropertyGroup.Version
$output = Join-Path $root 'artifacts'
$stage = Join-Path $output ([guid]::NewGuid().ToString('N'))
New-Item $stage -ItemType Directory -Force | Out-Null

try {
    $checksums = foreach ($edition in 'Portable', 'Lite') {
        $publish = Join-Path (Join-Path $stage $edition) 'LiveChanger'
        $options = if ($edition -eq 'Portable') {
            '--self-contained', 'true', '-p:EnableCompressionInSingleFile=true'
        } else {
            '--self-contained', 'false'
        }
        dotnet publish $project -c Release -r win-x64 @options -o $publish `
            -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true `
            -p:DebugType=None | Out-Host
        if ($LASTEXITCODE) { throw "Publish failed: $edition" }

        foreach ($file in 'LiveChanger.exe', 'LICENSE', 'licenses/README.txt', 'licenses/ByeDPI.txt', 'licenses/LiquidGlass.txt', 'licenses/YamlDotNet.txt', 'licenses/VST3.txt') {
            if (!(Test-Path (Join-Path $publish $file))) { throw "Missing $file" }
        }
        if (Get-ChildItem $publish -Recurse -File -Include '*.settings.json', '*.pdb') {
            throw 'Unexpected settings file or debug symbols in release'
        }

        $name = "LiveChanger-$version-win-x64-$edition.zip"
        $zip = Join-Path $stage $name
        [IO.Compression.ZipFile]::CreateFromDirectory(
            $publish, $zip, [IO.Compression.CompressionLevel]::Optimal, $true)
        $hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
        "$hash  $name"
    }
    Set-Content (Join-Path $stage 'SHA256SUMS.txt') $checksums -Encoding Ascii
    Get-ChildItem $stage -File | Move-Item -Destination $output -Force
    $checksums
} finally {
    Remove-Item $stage -Force -Recurse
}

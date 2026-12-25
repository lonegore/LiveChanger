param([string]$Sdk, [string]$Build, [switch]$Test)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (!$Build) { $Build = "$root\artifacts\vst-build" }
if (!$Sdk) {
    $Sdk = "$Build\steinberg"
    if (!(Test-Path "$Sdk\.git")) {
        git clone --branch v3.8.1_build_84 --depth 1 --recurse-submodules=base --recurse-submodules=public.sdk --recurse-submodules=pluginterfaces --recurse-submodules=cmake --shallow-submodules --jobs 4 https://github.com/steinbergmedia/vst3sdk.git $Sdk
        if ($LASTEXITCODE) { throw 'SDK download failed' }
    }
}
if ((git -C $Sdk rev-parse HEAD) -ne '3cdf9ca5d1f5b1b21e0a86832aa4abe55607bd96') { throw 'Expected Steinberg SDK 3.8.1 build 84' }
$vs = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw 'Install Visual Studio with Desktop development with C++' }
Import-Module "$vs\Common7\Tools\Microsoft.VisualStudio.DevShell.dll"
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64'
cmake -S "$root\VstHost" -B $Build -G Ninja "-DSDK=$($Sdk.Replace('\','/'))" -DCMAKE_BUILD_TYPE=Release "-DTEST_PLUGIN=$($Test.IsPresent)"
if ($LASTEXITCODE) { throw 'CMake configuration failed' }
cmake --build $Build --target LiveChanger.VstHost --parallel 6
if ($LASTEXITCODE) { throw 'Native build failed' }
Copy-Item "$Build\LiveChanger.VstHost.exe" "$root\src\Assets"
if ($Test) {
    cmake --build $Build --target again-sample-accurate --parallel 6
    if ($LASTEXITCODE) { throw 'SDK example build failed' }
}

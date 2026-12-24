<#
.SYNOPSIS
Installs Android command line tools, the emulator, an API 35 x86_64 system
image and a Kagami AVD under the repository's ignored build directory.

.DESCRIPTION
This script does not enable Windows Hypervisor Platform, install a kernel
driver, change device settings or claim hardware acceleration. It checks
acceleration after setup and prints the remaining requirement if no
accelerator is available. Run it from an elevated PowerShell only if
sdkmanager needs to write to the chosen SDK directory.
#>
param(
  [string]$SdkRoot = "",
  [string]$AvdName = "kagami-webview-api35",
  [string]$SystemImage = "system-images;android-35;google_apis;x86_64",
  [string]$CmdlineToolsUrl = "https://dl.google.com/android/repository/commandlinetools-win-13114758_latest.zip",
  [switch]$IgnoreAccelCheck
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "../../..")).Path
if (-not $SdkRoot) { $SdkRoot = Join-Path $repoRoot "build/android-sdk" }
$sdkRoot = [System.IO.Path]::GetFullPath($SdkRoot)
New-Item -ItemType Directory -Force -Path $sdkRoot | Out-Null

$sdkmanager = Join-Path $sdkRoot "cmdline-tools/latest/bin/sdkmanager.bat"
if (-not (Test-Path $sdkmanager)) {
  $zip = Join-Path $env:TEMP "kagami-commandlinetools.zip"
  Write-Host "Downloading Android command line tools..."
  Invoke-WebRequest -Uri $CmdlineToolsUrl -OutFile $zip
  $extract = Join-Path $env:TEMP "kagami-commandlinetools"
  if (Test-Path $extract) { Remove-Item -Recurse -Force $extract }
  Expand-Archive -Path $zip -DestinationPath $extract -Force
  New-Item -ItemType Directory -Force -Path (Join-Path $sdkRoot "cmdline-tools/latest") | Out-Null
  Copy-Item -Recurse -Force (Join-Path $extract "cmdline-tools/*") (Join-Path $sdkRoot "cmdline-tools/latest")
  Remove-Item -Force $zip
  Remove-Item -Recurse -Force $extract
}

$env:ANDROID_HOME = $sdkRoot
$env:ANDROID_SDK_ROOT = $sdkRoot
$env:JAVA_HOME = if ($env:JAVA_HOME) { $env:JAVA_HOME } else { (Get-Command java).Source | Split-Path -Parent | Split-Path -Parent }

Write-Host "Installing SDK packages into $sdkRoot..."
$answers = ("y`n" * 40)
$answers | & $sdkmanager --sdk_root=$sdkRoot --licenses | Out-Null
$answers | & $sdkmanager --sdk_root=$sdkRoot "platform-tools" "platforms;android-35" "build-tools;35.0.0" "emulator"

$emulator = Join-Path $sdkRoot "emulator/emulator.exe"
& $emulator -accel-check
if ($LASTEXITCODE -ne 0 -and -not $IgnoreAccelCheck) {
  Write-Host ""
  Write-Host "Emulator acceleration is not available (exit $LASTEXITCODE). Skipping the large system-image download."
  Write-Host "Enable Windows Hypervisor Platform (reboot required) or install the Android Emulator Hypervisor Driver, verify -accel-check, then rerun this script."
  Write-Host "For a software-emulated functional setup only, rerun with -IgnoreAccelCheck; do not use its frame numbers as real-device results."
  exit 1
}
$answers | & $sdkmanager --sdk_root=$sdkRoot $SystemImage

$avdmanager = Join-Path $sdkRoot "cmdline-tools/latest/bin/avdmanager.bat"
$avdHome = Join-Path $repoRoot "build/android-avd"
New-Item -ItemType Directory -Force -Path $avdHome | Out-Null
$env:ANDROID_AVD_HOME = $avdHome
$existing = & $avdmanager list avd -c 2>$null
if ($existing -notcontains $AvdName) {
  "no" | & $avdmanager create avd -n $AvdName -k $SystemImage -d pixel_6 --force --path (Join-Path $avdHome "$AvdName.avd")
}

$adb = Join-Path $sdkRoot "platform-tools/adb.exe"
Write-Host "Android SDK: $sdkRoot"
Write-Host "AVD: $AvdName (ANDROID_AVD_HOME=$avdHome)"
& $adb version
& $emulator -list-avds
Write-Host "Android SDK: $sdkRoot"
Write-Host "Start the prepared AVD with:"
Write-Host "  `$env:ANDROID_HOME = '$sdkRoot'; `$env:ANDROID_AVD_HOME = '$avdHome'; & '$emulator' -avd $AvdName -no-snapshot -no-boot-anim -no-audio"

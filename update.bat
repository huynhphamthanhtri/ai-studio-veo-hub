@echo off
chcp 65001 >nul
setlocal EnableExtensions

if /i not "%~1"=="--worker" (
  cd /d "%~dp0"
  copy /y "%~f0" "%TEMP%\ai-studio-veo-update.bat" >nul
  cmd /c ""%TEMP%\ai-studio-veo-update.bat" --worker"
  if errorlevel 1 (
    del "%TEMP%\ai-studio-veo-update.bat" >nul 2>nul
    exit /b 1
  ) else (
    del "%TEMP%\ai-studio-veo-update.bat" >nul 2>nul
    exit /b 0
  )
)

set "VEO_ROOT=%CD%"

echo ========================================================
echo   AI STUDIO VEO HUB - Cap nhat ban moi (1-Click Update)
echo ========================================================
echo.
echo LUU Y: Neu ung dung dang mo, hay "Thoat hoan toan" tu System Tray truoc!
echo Toan bo tai khoan, profile Chrome va video tai %%USERPROFILE%%\.aistudio_veo duoc giu nguyen 100%%.
echo.

where node >nul 2>nul
if errorlevel 1 (
  if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
)
where node >nul 2>nul
if errorlevel 1 (
  echo [LOI] Chua tim thay Node.js! Hay tai Node.js 20+ tai: https://nodejs.org
  pause
  exit /b 1
)

set "GIT_BIN="
for /f "delims=" %%g in ('where git 2^>nul') do if not defined GIT_BIN set "GIT_BIN=%%g"
if not defined GIT_BIN if exist "%ProgramFiles%\Git\cmd\git.exe" set "GIT_BIN=%ProgramFiles%\Git\cmd\git.exe"
if not defined GIT_BIN if exist "%ProgramFiles(x86)%\Git\cmd\git.exe" set "GIT_BIN=%ProgramFiles(x86)%\Git\cmd\git.exe"
if not defined GIT_BIN if exist "%LocalAppData%\Programs\Git\cmd\git.exe" set "GIT_BIN=%LocalAppData%\Programs\Git\cmd\git.exe"

set "DID_PULL=0"
if defined GIT_BIN if exist "%VEO_ROOT%\.git" (
  echo [1/3] Dang tai ban cap nhat tu GitHub bang Git...
  "%GIT_BIN%" pull --ff-only
  if not errorlevel 1 set "DID_PULL=1"
  if errorlevel 1 (
    echo [CANH BAO] git pull khong ap dung duoc, dang chuyen sang che do tai goi ZIP...
  )
)

if "%DID_PULL%"=="0" (
  echo [1/3] May chua cai Git - dang tu dong tai ban cap nhat ZIP tu GitHub...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $zipUrl='https://github.com/huynhphamthanhtri/ai-studio-veo-hub/archive/refs/heads/main.zip'; $tmp=Join-Path $env:TEMP ('veo_hub_upd_' + [guid]::NewGuid().ToString('N').Substring(0,8)); New-Item -ItemType Directory -Path $tmp -Force | Out-Null; $zip=Join-Path $tmp 'main.zip'; $ext=Join-Path $tmp 'ext'; try { Write-Host ('Dang tai: ' + $zipUrl); Invoke-WebRequest -Uri $zipUrl -OutFile $zip -UseBasicParsing; New-Item -ItemType Directory -Path $ext -Force | Out-Null; $sysTar=Join-Path $env:SystemRoot 'System32\tar.exe'; if (Test-Path $sysTar) { & $sysTar -xf $zip -C $ext; if ($LASTEXITCODE -ne 0) { throw 'Giai nen tar.exe that bai.' } } else { Expand-Archive -Path $zip -DestinationPath $ext -Force }; $src=$ext; if (-not (Test-Path (Join-Path $src 'package.json'))) { $sub=Get-ChildItem -Path $ext -Directory | Select-Object -First 1; if ($sub) { $src=$sub.FullName } }; if (-not (Test-Path (Join-Path $src 'package.json'))) { throw 'Goi ZIP khong hop le (thieu package.json).' }; robocopy $src $env:VEO_ROOT /E /R:2 /W:1 /NFL /NDL /NJH /NJS /NP /XD '.git' 'node_modules' 'release' 'bundled_data' '_staging_bundle' /XF '.env' '.env.*' | Out-Null; if ($LASTEXITCODE -ge 8) { throw ('Copy file that bai (robocopy exit ' + $LASTEXITCODE + ')') }; Write-Host '[OK] Da giai nen va cap nhat ma nguon moi nhat.' } finally { Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue }"
  if errorlevel 1 (
    echo [LOI] Tai va giai nen ban cap nhat that bai. Vui long kiem tra ket noi mang.
    pause
    exit /b 1
  )
)

echo.
echo [2/3] Dang dong bo thu vien npm...
call npm install
if errorlevel 1 (
  echo [LOI] npm install that bai. Neu app dang mo, hay Thoat hoan toan tu System Tray roi thu lai.
  pause
  exit /b 1
)

echo.
echo [3/3] Dang build lai ung dung...
call npm run build
if errorlevel 1 (
  echo [LOI] npm run build that bai.
  pause
  exit /b 1
)

echo.
echo ========================================================
for /f "tokens=*" %%v in ('node -p "require('./package.json').version"') do echo   DA CAP NHAT THANH CONG LEN PHIEN BAN v%%v!
echo   Hay bam dup start.bat de mo lai ung dung.
echo ========================================================
pause

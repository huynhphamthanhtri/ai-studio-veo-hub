@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [LOI] Chua tim thay Node.js! Hay cai Node.js >= 20 tai: https://nodejs.org
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [THONG BAO] Chua cai thu vien, vui long chay install.bat truoc.
  pause
  exit /b 1
)

if not exist "dist\electron\main.js" (
  echo [BUILD] Dang build lan dau...
  call npm run build
  if %errorlevel% neq 0 (
    echo [LOI] Build that bai.
    pause
    exit /b %errorlevel%
  )
)

echo Dang mo AI Studio Veo Hub...
call npm run app:only

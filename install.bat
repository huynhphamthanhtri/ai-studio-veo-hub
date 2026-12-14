@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================================
echo   AI STUDIO VEO HUB - Cai dat lan dau (Setup)
echo ========================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [LOI] Chua tim thay Node.js! Hay tai Node.js >= 20 tai: https://nodejs.org
  pause
  exit /b 1
)

where ffmpeg >nul 2>nul
if %errorlevel% neq 0 (
  echo [LUU Y] Chua thay FFmpeg trong PATH.
  echo Ban van co the tao video/anh, nhung can cai FFmpeg neu dung tinh nang noi Start Frame va ghep video.
  echo.
)

echo [1/3] Dang cai dat cac goi npm...
call npm install
if %errorlevel% neq 0 (
  echo [LOI] npm install that bai.
  pause
  exit /b %errorlevel%
)

echo.
echo [2/3] Dang cai dat Chromium cho Worker...
call npx playwright install chromium
if %errorlevel% neq 0 (
  echo [LOI] Khong cai duoc Chromium.
  pause
  exit /b %errorlevel%
)

echo.
echo [3/3] Dang build TypeScript...
call npm run build
if %errorlevel% neq 0 (
  echo [LOI] npm run build that bai.
  pause
  exit /b %errorlevel%
)

echo.
echo ========================================================
echo   HOAN TAT! Hay bam dup vao start.bat de mo ung dung.
echo ========================================================
pause

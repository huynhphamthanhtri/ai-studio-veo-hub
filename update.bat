@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================================
echo   AI STUDIO VEO HUB - Cap nhat ban moi (1-Click Update)
echo ========================================================
echo.
echo LUU Y: Neu ung dung dang mo, hay "Thoat hoan toan" tu System Tray truoc!
echo Toan bo tai khoan, profile Chrome va video tai ~/.aistudio_veo duoc giu nguyen 100%%.
echo.

where git >nul 2>nul
if %errorlevel% neq 0 (
  echo [LOI] Chua cai Git! Hay tai Git tai: https://git-scm.com
  pause
  exit /b 1
)

echo [1/3] Dang tai ban cap nhat tu GitHub...
git pull --ff-only
if %errorlevel% neq 0 (
  echo [LOI] git pull that bai. Kiem tra ket noi mang hoac thay doi chua commit.
  pause
  exit /b %errorlevel%
)

echo.
echo [2/3] Dang dong bo thu vien npm...
call npm install
if %errorlevel% neq 0 (
  echo [LOI] npm install that bai.
  pause
  exit /b %errorlevel%
)

echo.
echo [3/3] Dang build lai ung dung...
call npm run build
if %errorlevel% neq 0 (
  echo [LOI] npm run build that bai.
  pause
  exit /b %errorlevel%
)

echo.
echo ========================================================
for /f "tokens=*" %%v in ('node -p "require('./package.json').version"') do echo   DA CAP NHAT THANH CONG LEN PHIEN BAN v%%v!
echo   Hay bam dup start.bat de mo lai ung dung.
echo ========================================================
pause

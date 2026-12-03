@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
if /i not "%PROCESSOR_ARCHITECTURE%"=="AMD64" (
  echo 此发布包仅支持 Windows x64 原生终端。
  pause
  exit /b 1
)
if not exist "runtime\node.exe" (
  echo 缺少便携运行时，请使用完整发布包。
  pause
  exit /b 1
)
"%~dp0runtime\node.exe" "%~dp0bootstrap.mjs" %*
if errorlevel 1 pause

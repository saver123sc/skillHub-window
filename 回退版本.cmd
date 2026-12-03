@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
echo 仅切换本工具的程序版本，不修改客户端技能、配置或用户数据。
set /p "confirm=输入 YES 确认回退："
if not "%confirm%"=="YES" exit /b 0
"%~dp0runtime\node.exe" "%~dp0bootstrap.mjs" --rollback
pause

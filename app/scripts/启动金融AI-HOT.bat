@echo off
chcp 65001 >nul
powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0app\launch-win.ps1" -Action start

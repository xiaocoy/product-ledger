@echo off
chcp 65001 >nul
set ELECTRON_RUN_AS_NODE=
start "" "%~dp0release\ProductLedger-win32-x64\商品账单.exe"

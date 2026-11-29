@echo off
cd /d "%~dp0"
start "" /b node "%~dp0src\sidecar-host.mjs"

@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在啟動【花蓮縣防災監控系統】本機伺服器 (http://localhost:8765)...
start "" "http://localhost:8765"
python -m http.server 8765
pause

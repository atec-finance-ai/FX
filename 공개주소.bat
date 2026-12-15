@echo off
chcp 65001 >nul
cd /d "%~dp0"
netstat -ano | findstr "127.0.0.1:8765" | findstr "LISTENING" >nul
if errorlevel 1 start "환율 감시 서버" /MIN cmd /c "node server.js"
echo 공개 주소를 준비합니다. 아래 https 주소를 다른 사람에게 보내세요.
echo 이 창을 닫으면 그 주소는 꺼집니다.
"%LOCALAPPDATA%\atec-fx\cloudflared.exe" tunnel --url http://127.0.0.1:8765 --no-autoupdate

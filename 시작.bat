@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 환율 감시 화면을 엽니다. 이 창을 닫으면 알림도 멈춥니다.
start "" "http://127.0.0.1:8765/"
node server.js

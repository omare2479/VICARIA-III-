@echo off
chcp 65001 >nul
title Inscripciones Cursos - Vicaria III
cd /d "%~dp0"

echo =========================================================
echo   Sistema de Inscripciones - Cursos de Vicaria III
echo =========================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] No se encontro Node.js instalado en esta computadora.
    echo Instala Node.js 22+ desde https://nodejs.org/ y vuelve a intentarlo.
    pause
    exit /b 1
)

echo Iniciando servidor local en http://127.0.0.1:3033 ...
echo.
start "" http://127.0.0.1:3033
node server.js

pause

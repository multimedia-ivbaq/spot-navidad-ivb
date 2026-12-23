@echo off
chcp 65001 >nul
title Spot navideño IVB - Subidor de fotos
cd /d "%~dp0"
where py >nul 2>nul && (py subir_fotos.py) || (python subir_fotos.py)
pause

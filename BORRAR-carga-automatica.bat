@echo off
cd /d "%~dp0"
del /q "backend\src\views\pages\carga_automatica.ejs" 2>nul
del /q "backend\src\services\carga_automatica.service.js" 2>nul
echo Listo: se borraron los archivos de la carga automatica (si existian).
echo Ya podes borrar este archivo.
pause

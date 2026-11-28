@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "APP_ROOT=%%~fI"

if not exist "%APP_ROOT%\.venv\Scripts\python.exe" (
    echo Creating Python virtual environment...
    python -m venv "%APP_ROOT%\.venv"
    "%APP_ROOT%\.venv\Scripts\pip.exe" install -r "%APP_ROOT%\requirements.txt"
)

"%APP_ROOT%\.venv\Scripts\python.exe" "%APP_ROOT%\app.py"
endlocal

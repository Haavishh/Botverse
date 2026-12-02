@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "APP_ROOT=%%~fI"

if not exist "%APP_ROOT%\.venv\Scripts\python.exe" (
    set "PY_CMD="
    where python >nul 2>&1
    if %errorlevel%==0 (
        set "PY_CMD=python"
    ) else (
        where py >nul 2>&1
        if %errorlevel%==0 (
            set "PY_CMD=py -3"
        )
    )
    if "%PY_CMD%"=="" (
        echo Python 3.11+ was not found on PATH. Install Python from python.org or run Botverse.exe.
        exit /b 1
    )
    echo Creating Python virtual environment...
    %PY_CMD% -m venv "%APP_ROOT%\.venv"
    "%APP_ROOT%\.venv\Scripts\python.exe" -m pip install --no-warn-script-location -r "%APP_ROOT%\requirements.txt"
)

"%APP_ROOT%\.venv\Scripts\python.exe" "%APP_ROOT%\app.py" %*
endlocal

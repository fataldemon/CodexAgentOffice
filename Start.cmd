@echo off
setlocal
set "folder="
if not "%~1"=="" set "folder=%~f1"
pushd "%~dp0" || exit /b 1
set "launcher=python"
python -c "import sys; sys.exit(sys.version_info < (3,10))" >nul 2>&1
if errorlevel 1 (
    py -3 -c "import sys; sys.exit(sys.version_info < (3,10))" >nul 2>&1
    if errorlevel 1 (
        echo Python 3.10+ is required for source users. For the portable build, run AgentOffice.exe.
        popd
        pause
        exit /b 1
    )
    set "launcher=py -3"
)
if defined folder (
    %launcher% -B -X utf8 -m codex_agent_office --project "%folder%"
) else (
    %launcher% -B -X utf8 -m codex_agent_office
)
if errorlevel 1 pause
popd
endlocal

@echo off
rem The PC sender, started by Windows Task Scheduler every 10 minutes (docs/sending-domains.md).
rem Runs one pass and appends its output to agents\sender\sender.log.
cd /d "%~dp0.."
echo ==== %date% %time% >> "%~dp0sender.log"
call npm run sender >> "%~dp0sender.log" 2>&1

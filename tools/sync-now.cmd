@echo off
rem Keeps the Russian PortWatch VI in step with the original site: pulls the upstream data, translates
rem what the translation memory knows, and rebuilds the news pages. Logs every run to tools\sync-log.txt.
cd /d "%~dp0.."
echo [%date% %time%] sync start>> "tools\sync-log.txt"
node "tools\sync-upstream.mjs" >> "tools\sync-log.txt" 2>&1
echo [%date% %time%] sync done>> "tools\sync-log.txt"

#!/usr/bin/env bash
# 调用 exceldraw Pi 会话同步 LingoPal 运行线路图。
# 用法: sync-diagram.sh <提示词文件路径(Windows 绝对路径或 /c|/d 风格路径均可)>
set -u

PROMPT_FILE="${1:-}"
if [ -z "$PROMPT_FILE" ]; then
  echo "usage: sync-diagram.sh <prompt-md-file>" >&2
  exit 2
fi
if [ ! -f "$PROMPT_FILE" ]; then
  echo "prompt file not found: $PROMPT_FILE" >&2
  exit 2
fi

# 统一成 Windows 绝对路径，供 pi @file 读取
PROMPT_WIN="$(cygpath -w "$PROMPT_FILE" 2>/dev/null || echo "$PROMPT_FILE")"

HELPER="C:/Users/23652/.pi/agent/skills/cmder-background-agent/scripts/cmder-agent.mjs"
SESSION="C:/Users/23652/.pi/agent/sessions/--D--_APP-_program-LingoPal--/2026-12-31T12-56-47-022Z_01a2cc2c-a2ae-74b7-9bb8-d7d96497299a.jsonl"
EXT="C:/Users/23652/.pi/agent/session-profiles/exceldraw/node_modules/pi-mcp-adapter/index.ts"
CFG="C:/Users/23652/.pi/agent/session-profiles/exceldraw/mcp.json"
LOG="C:/Users/23652/AppData/Local/Temp/pi-temp/cmder-agents/exceldraw/out.log"

if [ ! -f "$SESSION" ]; then echo "exceldraw session file missing: $SESSION" >&2; exit 3; fi
if [ ! -f "$EXT" ]; then echo "scoped pi-mcp-adapter missing: $EXT" >&2; exit 3; fi
if [ ! -f "$CFG" ]; then echo "exceldraw mcp.json missing: $CFG" >&2; exit 3; fi

CMD="\"C:\\Users\\23652\\.pi\\agent\\win-git-bash\\bin\\bash.exe\" -lic \"pi -p --session $SESSION --name exceldraw -e $EXT --mcp-config $CFG @$PROMPT_WIN\""

node "$HELPER" launch --name exceldraw --cwd "D:/_APP/_program-LingoPal" --cmd "$CMD" >/dev/null || { echo "launch failed" >&2; exit 4; }
node "$HELPER" wait --name exceldraw --timeout 280 --interval 4 >/dev/null 2>&1 || true
echo "---- exceldraw out.log (tail) ----"
tail -n 40 "$LOG" 2>/dev/null || echo "(no log at $LOG)"
echo "---- diagram file ----"
ls -la "D:/_APP/_program-LingoPal/dos/LingoPal-运行线路图-MCP.excalidraw" 2>/dev/null || true

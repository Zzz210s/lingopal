---
name: lingopal-diagram-sync
description: LingoPal 项目（D:/_APP/_program-LingoPal）每次完成代码/接口/流程/配置更新后，必须调用名为 exceldraw（用户称"调用-exceldraw"）的 Pi 会话同步更新运行线路图 dos/LingoPal-运行线路图-MCP.excalidraw。当在本项目修改 server/、web/、voice/ 或架构、数据流、配置界面、版本号后，或用户说"适配图/更新线路图/同步图"时立即使用。
---

# LingoPal 更新后必须同步运行线路图

本项目约定：**每次项目更新（功能、接口、数据流、配置项、语音引擎、启动方式、版本号变化）完成后，在提交/收尾之前必须调用 `exceldraw` Pi 会话适配运行线路图**，除非用户明确说本次不用改图。不要静默跳过。

- 图文件：`D:/_APP/_program-LingoPal/dos/LingoPal-运行线路图-MCP.excalidraw`（标准 Excalidraw JSON，随项目提交）。
- 目标图风格（已由用户确认）：
  - 一张中等图（**≤ 约 20 节点**），主线按 **①→⑩** 单列从上到下推进，回答「我说一句话 → 声音经过哪些地方、按什么顺序回来」；
  - 文字用「中文标准术语（英文/组件名）」格式；字号大、颜色分区 + 7 色图例、主链路粗箭头 + 数字徽章、旁支灰色虚线；
  - 允许大画布但分块清晰，标题/副标题/脚注随版本更新。

## 调用方式（禁止全局安装适配器）

`exceldraw` 会话固定参数（不要改，除非文件不存在）：

- 会话文件：`C:/Users/23652/.pi/agent/sessions/--D--_APP-_program-LingoPal--/2026-12-31T12-56-47-022Z_01a2cc2c-a2ae-74b7-9bb8-d7d96497299a.jsonl`
- 会话名：`exceldraw`
- 该会话专属的 MCP 适配器（**只通过 `-e` + `--mcp-config` 传给这个会话，严禁 `pi install` 成全局包**）：
  - `C:/Users/23652/.pi/agent/session-profiles/exceldraw/node_modules/pi-mcp-adapter/index.ts`
  - `C:/Users/23652/.pi/agent/session-profiles/exceldraw/mcp.json`（配置了 excalidraw MCP：`https://mcp.excalidraw.com`）
- 通过技能 `cmder-background-agent` 的 helper 在 cmder 中后台启动：
  - `C:/Users/23652/.pi/agent/skills/cmder-background-agent/scripts/cmder-agent.mjs`

可以直接用本技能自带脚本（推荐）：

```bash
bash "D:/_APP/_program-LingoPal/.pi/skills/lingopal-diagram-sync/scripts/sync-diagram.sh" "<完整提示词文件的 Windows 绝对路径>"
```

或手动执行：

```bash
HELPER="C:/Users/23652/.pi/agent/skills/cmder-background-agent/scripts/cmder-agent.mjs"
S="C:/Users/23652/.pi/agent/sessions/--D--_APP-_program-LingoPal--/2026-12-31T12-56-47-022Z_01a2cc2c-a2ae-74b7-9bb8-d7d96497299a.jsonl"
EXT="C:/Users/23652/.pi/agent/session-profiles/exceldraw/node_modules/pi-mcp-adapter/index.ts"
CFG="C:/Users/23652/.pi/agent/session-profiles/exceldraw/mcp.json"
P="<提示词文件路径>"
CMD="\"C:\\Users\\23652\\.pi\\agent\\win-git-bash\\bin\\bash.exe\" -lic \"pi -p --session $S --name exceldraw -e $EXT --mcp-config $CFG @$P\""
node "$HELPER" launch --name exceldraw --cwd "D:/_APP/_program-LingoPal" --cmd "$CMD"
node "$HELPER" wait --name exceldraw --timeout 280 --interval 4
tail -n 30 "C:/Users/23652/AppData/Local/Temp/pi-temp/cmder-agents/exceldraw/out.log"
```

## 步骤

1. **先完成代码、测试、版本号等全部改动**，整理出「本次变更摘要」：
   - 改了哪些文件/组件（server/、web/、voice/、脚本/启动器…）；
   - 接口/事件/数据流变化（新增/删除/改名的 HTTP 端点、WS 消息、音频格式、语音引擎、模型、本地/云端分工）；
   - 配置界面变化（保留/删除的设置项，默认值）；
   - 版本号（如 `v0.10.2`）及用户可见行为变化。
2. 把提示词写到 Windows 绝对路径文件（不要用 Git Bash 的 `/tmp`——Windows Python 读不到；写到 `C:/Users/23652/AppData/Local/Temp/pi-temp/exceldraw-update-<时间>.md` 或项目内 `_tmp/`），内容必须包含：
   - 「请阅读当前 `D:/_APP/_program-LingoPal/dos/LingoPal-运行线路图-MCP.excalidraw`，按以下变更更新线路图」+ 变更摘要；
   - 明确的图约束（保持 15 节点/①→⑩ 主线/中文标准术语+英文括注/颜色图例/大字号；只在必要时增删节点，优先改文字与编号；更新版本号脚注）；
   - 要求它：覆盖保存原路径、`node -e "JSON.parse(...)"` 验证合法并打印元素数、调用 excalidraw MCP 的 `excalidraw_create_view` 渲染验证（若 adapter 的 MCP 连接失败，则用 JSON-RPC 直连 `https://mcp.excalidraw.com` 的 `tools/call` `create_view`）；**不要改项目源码**，最后简短中文汇报改动 / 元素数 / checkpointId。
3. 调用 `sync-diagram.sh` 等待完成（默认约 0.5–4 分钟；超时 280s）。之后检查：
   - `out.log` 末尾有汇报与 checkpointId；
   - `ls -la` 图文件 mtime 已更新，且 `node -e "JSON.parse(require('fs').readFileSync(...))"` 合法；
   - 图文件变化纳入本次 `git add -A` 一起提交（提交信息里提到 diagram）。
4. **失败处理**：会话超时/失败先看 `out.log` 诊断，最多重试 1 次；若仍失败，不要谎称已同步——在最终回复中明确写「线路图同步失败 + 原因」，并保留给用户手动重试。
5. 最终回复里附一行：`线路图：已由 exceldraw 同步（元素 N，checkpointId …）/ 未同步（原因）`。

## 注意

- 只在 `exceldraw` 会话使用 `-e ...pi-mcp-adapter/index.ts --mcp-config ...`；不要把它装回全局 `settings.json` 的 `packages`，也不要把 excalidraw 写进全局 `~/.pi/agent/mcp.json`。
- 不要修改 `D:/_APP/_program-LingoPal/server/docs.ts`（用户明确要求保留），这条与本技能无关但仍是项目约束。
- 如果用户明确说「这次不用改图 / 只改文案」，可以跳过并在回复里说明；除此之外，每次项目更新都要执行本流程。

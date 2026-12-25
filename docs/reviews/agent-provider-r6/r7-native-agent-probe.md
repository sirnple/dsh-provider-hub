# r7 原生 Agent 目标：Grok Build 真机探针

日期：2026-12-23，Asia/Shanghai。产品负责人明确最终目标是原生 Agent。本记录保留加入兼容传输之前的调查结果；后续修复与完整验收见 [r7-native-agent-proof.md](r7-native-agent-proof.md)。插件发布版本保持 `0.4.0`；上游 ACP peer 为独立安装的 `@zaimokuza/dsh-acp-adapter@0.3.0-rc.4.5`。

## 官方能力

- `grok --version`：`grok 1.0.77 (50ca579fa996)`。
- `grok agent --help` 提供长驻 `stdio` ACP、`serve` WebSocket 等；`grok agent stdio --help` 可用。
- 官方文档 `~/.grok/docs/user-guide/15-agent-mode.md` 说明 ACP 覆盖 session new/load/resume、prompt、工具更新、思考流、权限请求。
- 直接 ACP `initialize` 返回 `protocolVersion=1`、`loadSession=true`、`sessionCapabilities` 含 `list/resume/close`、`promptCapabilities.image=true`。`session/new` 返回 `grok-4.7` 等模型及推理档位。

## 接入配置

通过 `plugin_manager install_bundle` 安装上游 peer，pnpm `exitCode=0`，运行中显示 `include:dsh-acp-adapter` active。profile 补丁追加：

```yaml
- id: dsh-acp-adapter
  config:
    agents:
      grok:
        name: Grok Build
        command: 'C:\Users\Administrator\.grok\bin\grok.exe'
        args: [agent, stdio]
        env: {}
        loginHint: 'grok login'
    aiApproval: false
    createAgentSessionTool: false
    handoffHistoryTool: false
    highRiskAction: deny
```

未添加 `--always-approve`，由上游向 Grok 回报权限请求。配置前备份 `%TEMP%\cordis.patch.before-grok-native-c7b789031bec40a6a0f871e648e4ade5.yml`。

`pstack_models` 的真实运行列表新增：

```text
acp-grok (Grok Build · ACP)
  grok-4.7 — efforts: xhigh, high, medium, low; default: high
  grok-4.7-build-fast — efforts: xhigh, high, medium, low; default: high
  grok-4.6 — efforts: xhigh, high, medium, low; default: high
  grok-4.5 — efforts: xhigh, high, medium, low; default: high
```

DSH profile 的 `subagent-model-selection-settings.allowedModels` 临时加入 `acp-grok/grok-4.7`、`grok-4.7-build-fast`、`grok-4.6` 供原生子代理探针。

## 原生路径实际结果

### 已成功：原生成员首回合

- `subagent(provider="acp-grok", model="grok-4.7", name="grok-native-probe", prompt="只回复 NATIVE_GROK_ACP_OK，不要调用任何工具或读取文件。")` 创建 DSH 原生 continuable child。
- `list_agents` 显示 `grok-native-probe [inactive] — Probe Grok native ACP subagent`，区别于 L1 `grok_subagent` 外部运行。
- DSH 主日志 `session-d69f445a-df39-41d6-a173-d236dbd780cd` 的 `seq=33556 subagent/catalog` 记录 `childId=07cc61a8-1136-4962-ac61-016be7aafbd8`、`mode=continuable`、`name=grok-native-probe`。
- 原生子代理最终回传 `NATIVE_GROK_ACP_OK`。
- 上游 sidecar 的 `bindings` 记录：`dsh_session_id=07cc61a8-1136-4962-ac61-016be7aafbd8`、`acp_provider_id=acp-grok`、`acp_session_id=01a2a1de-00e3-7b82-bcef-4f6d26079a82`。官方 Grok 保存了对应会话、模型 `grok-4.7` 和首条回复。

### 失败：同一原生成员继续第二回合

`send_message(agent="grok-native-probe", ...)` 显示 delivered，但 DSH 最终报告：

```text
Subagent failure (code: ACP_RECOVERY_REQUIRED)
```

DSH 主日志与子日志实际错误：

```text
ACP dispatch is blocked by a durable recovery guard; review the session before continuing
ACP dispatch was not started because its durable guard rejected the request: ACP_RECOVERY_REQUIRED: dispatch 9d3aa0b34a491b25 already exists
```

sidecar `dispatch_ledger`：该子会话的 key `9d3aa0b34a491b25` 最终为 `state=settled`，created_at `1798012041705`、settled_at `1798012048984`。第二个错误是失败后的重试撞到已存在 key；第一个错误的上游根因在官方 Grok CLI 自己的会话事件里：

```text
sessionUpdate=retry_state type=failed error_type=api
API error (status 403 Forbidden): permission-denied: I'm sorry, I can't help with that request.
```

第二个新成员 `grok-native-probe-b` 用更短英文提示做同样测试：首回合 `GROK_TURN_ONE` 成功，第二回合同样在 DSH 报 `ACP_RECOVERY_REQUIRED`，官方 Grok 会话 `01a2a1e0-04d0-7b43-b478-fa619160dda1` 在第二个 `promptIndex=1` 明确记录相同 HTTP 403。因此一次成功不是偶然，第二回合失败可复现。

其他模型：`grok-4.7-build-fast` 新成员首回合即返回官方 CLI 403；`grok-4.6` 新成员未通过。未把这些路由标为验收。

## 控制实验：官方 CLI 和 ACP 本身支持继续

1. **官方 headless CLI 的 `--session-id` / `--resume`**：新 UUID `576f0b76-31b5-44fe-84c8-a15f1b6bf3f3`。首回合提示记住 `ALPHA-7` 并只回复 OK，退出码 0，返回 `OK`；第二回合 `--resume` 要求复述，退出码 0，返回 `ALPHA-7\nFAREWELL`。
2. **原始 ACP 同连接两回合**：`scratch/grok-acp-probe.mjs same` 直接启动 `grok agent --always-approve stdio`，不注入 DSH 内容。首回合 `OK`，第二回合正确返回 `BETA-9\nFAREWELL`，`stopReason=end_turn`，没有 403。
3. **原始 ACP 关闭进程后 `session/resume`**：`scratch/grok-acp-probe.mjs resume` 同样首回合 `OK`，关闭后用新进程 `initialize` → `session/resume` → 第二回合，返回 `BETA-9\nFAREWELL`，说明官方 ACP 的跨进程会话继续本身可用。

## 当前结论

- 原生 ACP 路线确实已把 Grok 投影成 DSH native child，有正式 continuable id、绑定和可观察第一条回复；这不同于先前 L1 `grok_subagent`。
- 当前阻塞位于 DSH 发给 Grok 的多轮提示内容：含大量 DSH 宿主说明、项目指令和工具目录。官方 Grok CLI 在成功后第二回合对该请求内容返回 403；空上下文或直接调用 ACP 的同连接与 resume 均成功。上游 durable guard 又使失败后的重试不可继续，并保留已结算 key。
- 这份探针记录时，直接连接不能继续两回合以上。后续加入的本包 `grok-acp-proxy.js` 仅过滤 DSH 生成的宿主运输文本块，保留官方 CLI 自己的系统提示与会话；同一原生成员已实际完成多轮记忆、共享任务、取消后恢复和安装版复验，见协议与真机证据 [r7-native-agent-proof.md](r7-native-agent-proof.md)。

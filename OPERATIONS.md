# 操作约定（不进 npm 包）

本文件是三仓协同的**操作层约定**，不是协议词汇，所以不放进 `files`、不随包发布。
协议词汇在 `schemas/` 与 `typescript/types.ts`，操作约定在这里。

## 下一次迭代：manifest 驱动（① → ② → ③，顺序不可反）

### 2026-11-29：① 已部署并验收通过，②a 已随之自动发生

| | 状态 |
|---|---|
| ① `dreammate-node` 放宽上限 + 回 413 | ✅ **已部署**（0.23.0，tag `v0.23.0` → CI publish 带 provenance），探针全绿 |
| ②a 网关自动回到 `:36908/manifest` | ✅ **已发生**——网关下一次 15s 重报即成功，**70 个方法**全在 |
| ②b `:36814` 暴露 `GET /manifest` + 补 `returns` | ⏳ 1acp 认领，等 ① 闸口转绿（已转绿） |
| ③ `HttpCoachGateway` 切 manifest 驱动 | ⏳ dsh-superagent 认领，等 ①② |

**部署过程（两步走，风险分开）**：

1. **0.22.4 冒烟**：先装已发布的 0.22.4 + `launchctl kickstart -k gui/502/work.dreammate.node`
   → 确认 health 200、**23 个服务一个不少**、网关仍不在（0.22.4 上限仍 64 KiB，符合预期）
2. **0.23.0 带修复**：发布 → 装 → 重启 → 探针

**当前实测事实**：

| | |
|---|---|
| 报备体 | **87,979 bytes**（旧上限 65,536 → 新上限 **524,288**） |
| 网关的 70 个方法 | **70/70** 带 `parameters.type === 'object'`（符合 L0 0.10.0 新规则）、70/70 带非空 description |
| 核心跨仓 RPC | 44 个（`execution_*` / `session_message_send` / `ticket_*`） |
| `returns` | **0/70** —— ②b 要补的（补完约 140 KiB，仍远在 512 KiB 之下 ✓） |
| 机器上跑的 node agent | **0.23.0**（此前是 0.17.0，落后 npm 最新 0.22.4 五个 minor） |
| 回滚快照 | `~/.local/share/1agents/a2a-gateway/profile-backups/node-agent-pre-deploy-20261129-102742/`（27 MB，含 0.17.0） |

**验收闸口**：`node scripts/check-registration.mjs`（在 dreammate-network 仓，不进 npm 包）
——修复前第 2 项红（`ECONNRESET`），修复后**四项全绿、exit=0**。

### 网关的错误约定（2026-11-29 实探核实，写下来免得再踩）

`a2a-gateway` 的 `POST /invoke` **方法失败一律是 HTTP 400 + `{ error: string }`**：

- 参数不合法（zod 解析失败）→ **400**
- 业务失败（方法内部 `throw`，如「这个任务还没有任务单」）→ **400**
- 成功结果里带**领域 `error` 字段** → **200**

代码依据（1acp 现场核实）：`gateway.ts:3473-3474` —— `/invoke` **只在
`gateway.invoke(...)` 正常返回时**写 HTTP 200；`TicketError` / `ProcessRequestError` /
`ZodError` 等一切抛错统一落进 `catch` → **HTTP 400** `{ error }`。

**33 个核心方法里，只有两处会在 HTTP 200 的返回值里带 `error` 字段**，
且都已在 `returns` 里用 `anyOf: [safeError, { type: "string" }]` 覆盖：

| 来源 | 覆盖它的方法（6 + 3 = 9） |
|---|---|
| `gateway.ts:1208` 派发失败 catch 返回 `{ ...ledgerView, error: diagnostic }`，及 `ledgerView` 自身的 `SafeErrorSummary` | `execution_get` / `execution_submit` / `execution_continue` / `execution_cancel` / `execution_rewatch` / `execution_unwatch` |
| `SessionDeliveryReceipt.error` | `session_send` / `session_delivery_get` / `session_delivery_resolve` |

⇒ **其余 24 个方法在业务失败时抛异常走 400，不会返回裸 `{ error }`**，
所以它们的 `returns` 只声明成功形状是**对的**。

⇒ **manifest 里没有任何地方说明失败形状**——消费方只能靠试错知道。
建议服务方写进自己服务的 `description` 或 `metadata`（L0 不强收）。

> ⚠️ 我曾据「`ticket_get` 返回 200 + `{error}`」推断出"24 个 `returns` 会误报"，
> **那个结论不成立**：那次探测**没打印 HTTP 状态码**就下了结论（响应体其实一直是
> `{"error":"这个任务还没有任务单"}`，状态码是 400；没有任何包装把 400 吞成 200）。
> 教训：交叉验证时能打一次实机就别靠推理。

| | 做什么 | Owner | 依赖 |
|---|---|---|---|
| ① | `dreammate-node` 的 `POST /services` 上限放宽（64 KiB → 512 KiB/1 MiB）+ 超限回 **413**（不再静默断连）+ 客户端区分「agent 未运行」与「报备体过大」 | dreammate-node 仓维护方 | 无 |
| ② | `a2a-gateway` 的 70 个方法**自动**回到 `:36908/manifest`（① 一生效即发生）+ 在 `:36814` 暴露只读 `GET /manifest` 并为核心 RPC 补 `returns` | 1acp | ① |
| ③ | `dsh-superagent` 升 `^0.9.0`，`HttpCoachGateway` 改 manifest 驱动，**契约校验前移到客户端** | dsh-superagent | ② |

**关键事实（2026-11-29 核实）**：

- 跑在 `:36908` 的 node agent 是**全局 npm 安装的 0.17.0**
  （`/opt/homebrew/lib/node_modules/@1agents/dreammate-node`），**落后 npm 最新 0.22.4 五个 minor**，
  由 launchd 托管（`work.dreammate.node`，`KeepAlive: true`）。
  ⇒ ① 不是「改完源码就生效」，要 **发布 → `npm i -g` → `launchctl kickstart -k gui/502/work.dreammate.node`**。
  建议**版本跳跃与代码改动拆成两次部署**，出问题时能分得清是哪一个。
- ① 的上限要**一次给够**：②b 补完 `returns` 后报备体约 140 KiB。
- ②a 是**自动**的：网关每 15s 重报一次（`gateway.ts:3466`），不用手工注册。

**L0 侧验证闸口**（每次都亲自核，不听转述）：

| 节点 | 核什么 |
|---|---|
| ① 后 | >64 KiB 报备体得到 413 而非断连；`:36908/manifest` 的 23 个服务一个不少 |
| ② 后 | 网关在 manifest 里 + 70 个方法 + `parameters` 与实现一致 |
| ③ 后 | 线上载荷仍能通过**已发布 L0 0.9.0** 的 `delegation.schema.json` 校验；枚举值一一对得上 |

## Stage 2 切换窗口

### 2026-11-29：切换已完成并通过 L0 侧验收

第 1~4 步全部完成（1acp 构建部署 → 桌面 profile 落盘 → 用户重启 DSH 桌面 →
重载 a2a-gateway），L0 侧独立复验：

- **线上载荷通过已发布 L0 0.8.1 的 `delegation.schema.json` 校验**（ajv draft 2020-12，
  schema 取自 npm 上装下来的包）：14 字段、`a2a_task_id` 在、`task_id` 不在、
  全 snake_case、`status` 取自 L0 六态、可空字段为显式 null ✓
- **零回归**：不传 `includeDelegationMirror` 时返回里完全不含该字段 ✓
- **依赖隔离有效**：gateway 运行时顶层 L0 = 0.8.1（acp-service 解析）、
  `dreammate-node` 嵌套 L0 = 0.5.0（不受影响）✓
- `/health` 全绿：333 条投递全部 accepted，pending/dispatching/retrying/unknown/rejected 全 0，
  taskSlot 0/8 ✓

**Stage 0（定词汇）→ Stage 2（真实链路消费）的契约闭环完成。**

### 三阶段（顺序不能乱）

1. **各仓把当前手上的任务做完**（不接新活）
2. **暂停** —— 三方都停在"可切换"的状态
3. **重启 DSH 桌面 → 再升 a2a-gateway** → 才进 Stage 2 实机联调

窗口的进入条件由用户定：两仓当前任务全部收尾并回执后，才进入。
窗口通知里会同时给出：停哪些进程、确认网关无在途投递、执行顺序、回滚办法。

### 顺序铁律：先 DSH 桌面，后 a2a-gateway

**反了会出事**，原因在代码里：

- 新版 `a2a-gateway` 对 `readOnly: true` 路由会发 `metadata.1agents.sandboxMode="read-only"`
- 本机 1.1.4 的 `parseA2AInput` 对 `metadata.1agents` 是**严格白名单**
  （`cwd` / `agentPreset` / `workspace` / `preflight` / `resultContract` / `roleId` /
  `agentFile` / `provider` / `model` / `execution`），任何别的 key 直接抛
  `RequestMalformedError("Unknown metadata.1agents field: sandboxMode")`
- ⇒ **只升网关、不重启 DSH 桌面，readOnly 消息会被整片拒收**

窗口期间网关仍是旧代码，不会发 `sandboxMode`，现有联调路径照常可用。
**唯一的纪律：别单独升网关。**

### 「重启」其实是三步（2026-11-29 预检结论）

**光重启不够**——磁盘上的安装都还没有那段新代码。窗口当天的完整步骤：

| # | 步骤 | 谁负责 | 依据 |
|---|---|---|---|
| 1 | 构建/发布**含 `sandboxMode` 白名单**的 `@1agents/acp-service` | 1acp | 该白名单目前只存在于 `agent-workflow` 仓库 main（`packages/service/src/a2a/executor.ts`，且 `sandboxMode` 只允许 `"read-only"`，其他值 fail-closed） |
| 2 | 部署到**桌面 profile**（`~/.dsh/profiles/desktop`） | 1acp | 桌面上现装的是 1.1.4，白名单是旧 10 键 |
| 3 | **重启 DSH 桌面** | 用户 | 加载新插件 |
| 4 | 升级 **a2a-gateway 运行时**（`~/.local/share/1agents/a2a-gateway/current`） | 1acp | 现装 1.1.4，同样是旧 10 键 |
| 5 | Stage 2 实机联调 | 三方 | |

预检时的现场事实（窗口前请复核，可能已变）：

| 位置 | 版本 | 有 `sandboxMode` 白名单 |
|---|---|---|
| `~/.dsh/profiles/desktop/node_modules/@1agents/acp-service` | 1.1.4 | ❌ |
| `~/.dsh/profiles/web/node_modules/@1agents/acp-service` | 1.1.1 | ❌ |
| `~/.local/share/1agents/a2a-gateway/current/...`（本地 tarball 部署） | 1.1.4 | ❌ |
| npm 上 `@1agents/acp-service` 最新发布版 | 1.1.1 | ❌ |

> 建议新版本走 npm 正式发布而不是只做本地 tarball 部署——
> 否则「桌面 profile 升级」只在某一台机器上成立，别人复现不了。

### 回滚快照（窗口开启前已备好）

```
~/.local/share/1agents/a2a-gateway/profile-backups/pre-window-snapshot-20261129-092504/
├── desktop-acp-service-1.1.4/          ← 桌面 profile 的回滚目标
└── gateway-runtime-acp-service-1.1.4/   ← gateway 运行时的回滚目标
```

**为什么必须先做**：gateway 运行时原来依赖的旧 tarball
（`test/.deploy-TmPmgW/release/1agents-acp-service-1.1.4.tgz`）已被清理，
「升上去再退回来」本来是退不回来的。回滚 = 对应目录 `cp -a` 回原位 + 重启对应进程。

### 窗口的验证闸口

第 2 步（部署新包到桌面 profile）之后、第 3 步（重启桌面）之前，先确认：

```bash
grep -c sandboxMode ~/.dsh/profiles/desktop/node_modules/@1agents/acp-service/dist/src/a2a/executor.js
```

命中数必须 ≥ 1（`metadata.1agents` 白名单里要有 `sandboxMode`）。
这一道不过，第 3 步就没有意义——重启了加载的还是旧白名单。

### 现实约束

重启 DSH 桌面会中断这台机器上的 DSH 桌面进程（`:3466` 与 GUI），
也会打断跨会话通道本身（它走同一个网关）。因此窗口时间由用户定，
Agent 不自行重启。

## L0 的发版流程

tag 驱动，详见 [README.md](README.md) 的「发布流程」：

```bash
npm run release        # 预检 → 打 tag → 推送 → 等 CI 发版 → 验证 npm 上真的可见
npm run release:tag    # 只补 tag（幂等）
npm run release:check  # 体检：npm 已发布版本 与 git tag 是否一一对齐
```

`npm publish` 由 CI 执行（带 provenance），本地只负责打 tag。
**版本纪律**：schema 变更递进 minor；枚举新增成员必须在 CHANGELOG 公告；
**发布后必做验收**（把已发布的 tarball 装进干净项目，按消费方的方式用一遍）。

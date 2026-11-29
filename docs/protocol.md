# DreamMate Network Protocol v0.10.0

> L0 协议层。**零依赖，不含业务逻辑。**
> 设计依据：1agents 工作区的 `docs/architecture/dreammate-network/`（10 篇设计册，不随本包发布）
> 本文件只写「协议是什么」，不写「为什么这么设计」——后者在设计册里。

## 1. 定位

**DreamMate Network 不是 Agent Network，是 Capability Network。**
它让设备和软件向智能体公开自己的能力，并提供统一的发现与调用入口。

运行时入口是每台机器上的 `@1agents/dreammate-node`：负责**登记、发现、执行调用**。
什么时候处理新录音、如何判断客户、如何生成跟进事项，仍由业务流程或智能体承担。

- **Agent** 负责思考与编排
- **设备 / 节点** 负责提供能力与数据
- **Session** 负责留下认知轨迹
- **Execution** 负责记录现实中到底发生了什么
- **Task** 负责表达我们原本想做什么（可选，不是执行的前提）

本包是四层架构里的 L0，所有其他层都可以 import 它，它不 import 任何人：

```
L4  节点宿主  desktop / phone / mini / server
L3  控制面    control-plane
L2  服务      session-reader / data-service / tingqi-adapter
L1  运行时    1acp / HarnessKit / cc-connect / happy-cli
L0  协议      dreammate-network        ← 本包
```

## 2. 六个核心对象

第一版只定义这六个，**Task 是可选关联对象，不是执行链的前置条件**：

```
Node        在哪里执行
Service     节点上的一组能力聚合
Capability  能做什么
Resource    拥有什么
Execution   某一次具体发生的工作行为
Session     这一次的工作上下文
```

关系：

```
Node
 ├─ Services
 │    ├─ Capabilities
 │    └─ Resources
 │
 └─ Agent Runtime?          （Service 的一种特殊 kind）
       └─ Sessions

Execution
 ├─ node?
 ├─ service?
 ├─ session?
 └─ task?                   ← 可空，且是独立关联表
```

三条不能破的规则：

| 规则 | 破了会怎样 |
|------|-----------|
| **Node ≠ Agent** | 无 Agent 的录音硬件就进不了网络 |
| **Capability ≠ Resource** | 调度侧与检索侧路径缠在一起 |
| **Execution 不含 task_id** | 体外循环（想到了直接干）变成非法状态 |

## 3. 七个 Schema

| 文件 | 对应类型 | 用在哪 |
|------|----------|--------|
| [`schemas/node.schema.json`](../schemas/node.schema.json) | `NodeManifest` | `GET /manifest`、`POST /nodes/register` |
| [`schemas/service.schema.json`](../schemas/service.schema.json) | `Service`、`AccessDescriptor` | 嵌在 Node Manifest 内 |
| [`schemas/execution.schema.json`](../schemas/execution.schema.json) | `Execution` | `POST /executions`、`PATCH /executions/:id` |
| [`schemas/session-ref.schema.json`](../schemas/session-ref.schema.json) | `SessionRef` | 跨机 Session 引用与图的边 |
| [`schemas/governance.schema.json`](../schemas/governance.schema.json) | `ActorRef`（+ 8 个 `$defs`） | 谁在行动、以什么模式、验收结论、角色引用 |
| [`schemas/delegation.schema.json`](../schemas/delegation.schema.json) | `DelegationMirror`（+ `DelegationSpec`） | 一次委派的只读投影 |
| [`schemas/message.schema.json`](../schemas/message.schema.json) | `SessionMessageEnvelope`（+ 3 个 `$defs`） | 跨会话投递与外部事件信封 |

Schema 与 [`typescript/types.ts`](../typescript/types.ts) 一一对应，**改动必须同步两边**。

`TaskExecutionLink` 与 `PlanningClass` 只在 types.ts 里，没有对应 schema——
前者是 Control Plane 侧的存储关系（不在节点间传输），后者是从时间事实推导出的
分类命名（协议不存储它，也不在 L0 实现推导）。

### null 容忍度必须两边一致

改 schema 就得同时改 `typescript/types.ts`，反之亦然。具体的硬约束：

| 字段形态 | schema 怎么写 | types.ts 怎么写 |
|---|---|---|
| 必填 | `"type": "X"` | `x: X` |
| 可选、可为 null | `"type": ["X", "null"]` | `x?: X \| null` |
| 可选、不接受 null | `"type": "X"` | `x?: X` |
| 可选、可为 null、**用 `$ref` 指向别处** | `"anyOf": [{ "$ref": … }, { "type": "null" }]` | `x?: X \| null` |

⚠️ 最后一行最容易漏：**裸 `$ref` 只指向 `type: "string"` / `type: "object"`，
不会带上 null**。数据库/JSON 行里带出来的是显式 null，不是「没这个字段」，
消费方按类型合法传出 null 时校验就会报错。`test/schemas.test.js` 有一条
逐字段门禁钉住这件事（硬规则七），新增 `$ref` 字段时请一并想清楚。

## 4. URI 方案

```
session://<node>/<runtime>/<session_id>

session://mac/codex/01a0907c
session://iphone/yima/abc123
```

资源同理：

```
recording://tingqi-01/abc
transcript://tingqi-01/abc
speaker://tingqi-001/speaker-23
```

`session://iphone/yima/abc123` 与 `session://mac/codex/01a0907c` 是**同等级实体**，
引用关系完全对称。设备类型不影响 Session Graph。

## 5. 节点侧必须实现的接口

```
GET   /manifest                      返回 NodeManifest
GET   /health
POST  /capabilities/:name/invoke
```

外加向**本机 node agent** 报备（见 §6）。注意这里已经不是早期草案里的
`register / heartbeat / update manifest` 三件套：heartbeat 被砍了——存活由
tailnet（Node 层）加 agent 探 `/health`（Service 层）负责，push 心跳既多余
又让 L2 反过来依赖 L3。

**不要为了统一而把一切硬塞进 `/invoke`。** 特殊 Service 保留原生协议：

| Service kind | 协议 |
|--------------|------|
| `session_registry` | session-reader HTTP（`1session serve`） |
| `agent_runtime` | ACP |
| `mcp` | MCP |

Capability Manifest 只负责告诉调用方：**我有什么，以及应该怎么访问。**

## 6. 节点与服务的发现

发现分两层，各有各的事实源：

```
有哪些节点         ← tailnet（tailscale status --json）
节点是不是开着     ← tailnet 的 Online
节点上有什么服务   ← 探测约定端口的 GET /manifest
服务还活着吗       ← 定期探 GET /health
```

**方向永远是 L3 → L2（pull），不是 L2 → L3（push）。** 服务不需要知道
Control Plane 存在，也不需要心跳定时器；Control Plane 挂了，服务毫无感觉。
这与「上层通过 HTTP 调用下层」的单向依赖一致。

⚠️ **Node 在线 ≠ Service 在线。** tailnet 的 `Online` 只说明机器开着；
进程被 kill 了它照样报在线。Service 级的存活只能靠探 `/health`。

### 约定端口

pull 要知道探哪儿，所以端口是公共词汇的一部分：

| 端口 | Service | 层 |
|------|---------|-----|
| **36908** | **`node-agent`（dreammate-node）** | **本机基础设施** |
| 7777 | `session-registry`（session-reader） | L2 |
| 7778 | `data-service` | L2 |
| 7779 | `control-plane` | L3 |
| 7780 | `tingqi-adapter` 等 Resource Provider | L2 |
| 7781–7789 | 预留给后续 L2 服务 | — |

这是**默认值，不是强制**。服务可以跑在别的端口，代价是探测发现不了它，
得由它自己 `POST /nodes/register` 告知——register 因此是可选的加速/兜底，
不是必需品。

### 本机 node agent

每台机器跑一个 `@1agents/dreammate-node`，固定监听 **36908**。它是这台机器
对网络的唯一入口：设备和软件向它登记能力，智能体通过它发现并调用。

```
        Control Plane / 任意节点 / 智能体
                  │  探 36908（每台机器只探一个端口）
                  ▼
        node-agent :36908
         ├─ GET  /manifest                      本机聚合视图：节点身份 + 已报备服务
         ├─ GET  /health
         ├─ GET  /nodes                         本 tailnet 内的设备节点
         ├─ GET  /services                      各服务的存活与可达性
         ├─ POST /services                      服务报备（**仅接受 localhost**）
         ├─ POST /services/:id/invoke           统一调用（转发到本机 HTTP 或 CLI）
         ├─ POST /capabilities/:name/invoke
         ├─ POST /services/:id/start|stop       部分服务的启停
         └─ GET  /services/:id/skills/:name/archive
                  ▲
      ┌───────────┴───────────┐  localhost 报备
 session-reader :7777    task-service :xxxx
```

这把 pull 探测的成本从「N 个节点 × M 个端口」降到「N × 1」，
并把「找到能力」和「执行调用」收成同一个入口。

**报备是可选的。** 服务不报备也能工作，只是外部得靠约定端口才找得到它。
报备时必须声明**可达性**——这描述的是服务自己怎么监听，不是「能不能被调用」：

| `reachability` | 含义 |
|---|---|
| `localhost` | 服务只监听回环，外部节点**不能直连其端口** |
| `network` | 服务监听 0.0.0.0 或 tailnet 地址，外部可直连 |

agent 在 manifest 里如实转述这个声明。跨节点调用走 agent 自己的统一入口
（`POST /services/:id/invoke` 或 MCP `dreammate_invoke`）：本机 agent 把请求
转发到回环 HTTP 或本机命令，调用方不必直连服务端口。因此
`reachability: localhost` 的服务仍然可以被远端智能体使用。

> ⚠️ `POST /services` 只接受来自回环的请求。否则网络上任何人都能往你的节点
> 里塞一个假服务，把调用方引到别处去。

### 跨仓调用的方法必须机器可读

服务在 manifest 里报备自己的方法时，`Service.methods` 的每一项要凑齐四样东西：

| 要素 | 回答什么问题 | 缺了会怎样 |
|---|---|---|
| `description` | 这个方法**做什么** | 消费方看不懂它该不该用 |
| `parameters` | **入参长什么样**（完整 JSON Schema，**v0.9.0 起必填**） | 消费方只能靠猜，然后猜错 |
| `returns` | **返回长什么样**（推荐 JSON Schema：顶层形状、字段大小写、外包信封） | 消费方拆错响应层级、认错字段大小写 |
| `access[]` | **怎么调到它**（协议 / 端点 / tool） | 消费方自己拼 URL、拼信封，然后拼错 |

**四者缺一，消费者就只能手写；手写就会漂。**

这不是理论风险——2026-11-29 的 Stage 2 联调里，跨仓调用方因为手写某个服务的
RPC 方法名与线格式，一次就撞出 8 处偏差（方法名写错、参数名写错、
把响应的 `body.result` 拆错层级、漏读 `requestId`、camelCase/snake_case 混用）。
**根因不是谁写得不小心，是那份方法契约当时根本没有机器可读地发布出来。**

同一条链上还有一类坑：**同一个操作在两层各起一个名字**。比如 MCP 包装层叫
`a2a_task_get`，底层服务实际的方法叫 `execution_get`——包装层的 `description`
里得靠一句话把两者说清楚，消费者才敢照着调。

> **v0.9.0 起，`parameters` 是必填的**（v0.8.1 及更早只强制 `description`，
> 实践中已有 342/342 个方法都带了它——所以这次收紧对现有注册零阻力）。
> 无参方法显式声明空 object schema：
> `{"type":"object","properties":{},"additionalProperties":false}`。
> 迁移说明见 §14。
>
> **`returns` 还不必填**，但它是**跨仓响应契约的标准字段**，推荐写成 JSON Schema。
> 取舍依据（两仓一致同意）：实测 `parameters` 现网 **342/342** 已有，
> `returns` 只有 **197/342（57.6%）**——`a2a-gateway` 的 70 个方法更是 **0/70**。
> 此时硬收紧只会逼出一堆空洞的 `{"type":"object"}` stub，反而稀释 schema 的可信度；
> 而且报备体会直接翻倍（~70 KiB → ~140 KiB+），在 `dreammate-node` 放宽上限之前
> 等于主动去撞那堵暗墙。
>
> **收紧的门槛（两条都要满足，届时再议）：**
>
> 1. **实测覆盖率 ≥ 95%**——当前基线 197/342（57.6%）、`a2a-gateway` 0/70。
>    沿用这次的好纪律：**先有现网事实、再锁 schema**。
> 2. **报备体上限已放宽**——否则一收紧，报备体再翻一倍，又去撞同一堵暗墙。
>
> 收紧时还要一并规定：`returns` 必须是**带 `type` 的 JSON Schema**（顶层形状），
> 不是散文描述——否则只是把「没有契约」换成了「有假装契约」。
>
> **但要注意**：per-method 的 `returns` 只能治「这个方法返回什么」；
> 响应**信封**（顶层是 `{ok, result, error}` 还是别的）与**传输层自己的字段名**
> 是全局约定，不该让每个方法重复声明——那属于传输层自己的契约，
> 由它在自己的 manifest 里可发现地说清楚（见 §6 与 §13 的边界说明）。

### 报备体的大小与超限语义

服务报备的 manifest 片段会被完整 POST 给 node agent。**报备体有多大，取决于方法契约写得有多全**——
`parameters` 的 JSON Schema 写得越细，报备体越大（a2a-gateway 的 70 个方法写全后约 70 KiB）。

所以两件事必须成立：

- **超限必须可区分**：报备体超限时，node agent 必须返回 **413 Payload Too Large**，
  **不得直接断开连接**。断连会让客户端把它误读成「agent 没在运行」。
- **客户端不得吞掉错误**：连接失败（`ECONNREFUSED`）与载荷超限（413）必须分开报。

> **真实事故（2026-11-27）**：本机 `@1agents/dreammate-node` 的 `POST /services`
> 走 `readBody(req)`，默认上限 **64 KiB**；超限时直接 `req.destroy()` 撕断 TCP，
> 客户端的 `catch {}` 又把一切 socket 异常统一报成「agent 未运行」。
> 于是 a2a-gateway 从 04:18Z 起每 15 秒一次被静默掐断，
> **从 `:36908/manifest` 里消失了整整两天**——
> 排查的人只看到「agent 未运行」，完全想不到是报备体越过了 64 KiB。

这不是「某个服务写得太啰嗦」，是**越认真补全 `parameters` 的服务，越容易一头撞上暗墙**——
所以它必须由协议来定规矩，而不是各服务自己踩。

node 注册与探活下沉成了每台机器的基础设施（就是上面的 agent），原本设想中
Control Plane 的其余职责——Task、Agent 编排、Execution 账本——**降级为平级的
普通服务**，各自独立起进程、各自向本机 agent 报备。

```
以前：Control Plane = Node Registry + Execution Ledger + Task + Orchestrator
                      （一个大进程）

现在：node-agent      = Node Registry + 探活        （每机一个，基础设施）
      task-service    ┐
      agent-service   ├ 平级服务，各自解耦运行，都向本机 agent 报备
      execution-*     ┘
```

好处是任何一个服务挂掉都不会让整个控制面消失，也不存在"必须先起 Control Plane
才能用"的启动顺序。代价是全网视图需要有人聚合——那也只是另一个服务，它靠
tailnet + 探 36908 自己拼出来。

### 节点身份取自 tailnet

节点的 `node_id` / `name` / `type` 应该直接用 tailnet 的事实，而不是自己生成：

| Manifest 字段 | tailscale status 的来源 |
|---|---|
| `node_id` | `Self.ID`（稳定，重启不变） |
| `name` | `Self.DNSName` 的第一段 |
| `type` | `Self.OS`（macOS→macos，iOS→ios，…） |
| `tailscale_name` | `Self.DNSName` |

> ⚠️ **不要用 `HostName`。** iOS 设备的 HostName 全是 `localhost`——实测一个
> 11 节点的 tailnet 里只有 9 个 HostName 唯一，而 DNSName 是 11/11 唯一且可读
> （`iphone-15-pro`）。用 HostName 做 `session://<node>/...` 的第一段，几台
> 手机接进来就会全部撞在 `session://localhost/...`。

本机所有服务读同一份 tailnet 状态，所以不会各自生成 id 把一台机器裂成几个 Node。
拿不到 tailscale 时可以回退到本地身份，但要在 `metadata.identity_source` 里
如实标明，因为回退身份的 `name` 不保证跨设备唯一。

### `/manifest` 永远是部分视图

一个节点上跑着多个服务时，每个服务的 `/manifest` 只报**自己**那一个 service，
但 `node_id` 是相同的。完整的节点视图（把同一 `node_id` 下的 services 合并）
只存在于 Control Plane 的 `GET /nodes/:id/manifest`。

消费方看到两份 `node_id` 相同、`services` 不同的 manifest 是**正常的**，
不是冲突。

## 7. 传输只出现在 `access` 里

数据模型里**不存在** MCP Capability / CLI Capability / HTTP Capability。
一个 Capability 可以有多种 access，调用方不关心底层是谁：

```json
{
  "id": "transcripts",
  "capabilities": ["transcript.read"],
  "access": [
    { "protocol": "mcp",  "tool": "transcript_read" },
    { "protocol": "http", "endpoint": "GET /transcripts/:id" },
    { "protocol": "cli",  "command": "tingqi transcript get" }
  ]
}
```

包装优先级 `MCP > CLI > HTTP`，但**第一版不做自动 fallback 编排**，手工声明即可。

**`access` 数组是有序的：靠前的优先，靠后的是 fallback。** 同一个 protocol
出现多次是合法且有用的：

```json
"access": [
  { "protocol": "http", "base_url": "http://scott-mac.tailfb4720.ts.net:7777/v1" },
  { "protocol": "http", "base_url": "http://100.88.227.56:7777/v1" }
]
```

MagicDNS 名放前面（可读，IP 变了也不用改 manifest），tailnet IP 兜底。
**这不是多余的**——调用方的 DNS 可能被劫持：实测一台装了 fake-ip 代理的 Mac
会把 `iclaw-6e78b1` 解析到 `198.18.1.113`，直连 `100.75.105.79` 才通。
只给 DNS 名的话，那台机器就永远连不上这个服务。

调用方按顺序试，第一个连通的就用。

`acp` 与前三者不是一回事：MCP/CLI/HTTP 面向 Capability 与 Resource，
ACP 面向 Agent Runtime 的 Session 控制（`agent.session.new` / `prompt` / `cancel` /
`status` / `resume`）。

## 8. 图的边由事件实时写入

不跑后台扫库猜 DAG。调用发生时就写边：

| 边 | 何时写 |
|----|--------|
| `Session B --references--> Session A` | B 调用 `sessions.read(A)` 时 |
| `Session O --initiates--> Execution E` | 总管创建执行时 |
| `Execution E --opens--> Session S` | Agent Session 建立时 |
| `Execution E1 --delegates--> Execution E2` | 子 Agent 派生时 |
| `Session A --produces--> Artifact` | 产出时 |
| `Execution E --accesses--> Resource R` | 访问时 |

整体 Work Graph **不是** DAG（Session 之间可以成环）；DAG 只是它的投影视图。

## 9. Execution 的粒度边界

| 层级 | 记录为 |
|------|--------|
| Session 内的低层行为（`cat README`、`grep foo`、`npm test`） | Session Event / Tool Call |
| 跨系统边界、跨调度边界 | **Execution** |

否则一个 338 次 tool call 的 Codex Session 会生成 338 个 Execution，
Work Graph 立刻失去意义。

## 10. 怎么消费本包

**TypeScript**（工作区内直接引源码，不引入构建链，从而保持真正零依赖）：

```ts
import type { NodeManifest, Execution, SessionURI } from "dreammate-network";

const manifest: NodeManifest = {
  node_id: "iphone_xxx",
  name: "Scott-iPhone",
  type: "ios",
  services: [
    { id: "reminders", capabilities: ["reminders.read", "reminders.create"] },
  ],
};
```

pnpm workspace 里加 `"dreammate-network": "workspace:*"`；其他情况用
`file:` / git 依赖。`exports` 的入口指向 `.ts` 源码，由消费方的 bundler
（vite / esbuild / tsx / webpack）处理；需要独立 JS 产物时再加 build，第一版不加。

**Go / Swift / 其他语言**：读同一份 `schemas/*.json`，手写或代码生成对应结构体。
schema 是唯一事实源，types.ts 只是它的 TS 投影。

**校验**（任意 JSON Schema draft 2020-12 校验器）：

```bash
# Node Manifest（-r 带上被 $ref 的 service schema）
npx -p ajv-cli@5 -p ajv-formats@2 ajv validate --spec=draft2020 -c ajv-formats \
  -s schemas/node.schema.json -r schemas/service.schema.json -d your-manifest.json

# Execution / SessionRef 用到 format: date-time，必须带 -c ajv-formats，
# 否则 ajv 会报 unknown format "date-time"。
npx -p ajv-cli@5 -p ajv-formats@2 ajv validate --spec=draft2020 -c ajv-formats \
  -s schemas/execution.schema.json -d your-execution.json

# DelegationMirror 跨文件 $ref 了 governance 的枚举与 execution 的 status，
# 两个都要用 -r 带进来，否则 ajv 会报 can't resolve reference。
npx -p ajv-cli@5 -p ajv-formats@2 ajv validate --spec=draft2020 -c ajv-formats \
  -s schemas/delegation.schema.json \
  -r schemas/governance.schema.json -r schemas/execution.schema.json \
  -d your-mirror.json
```

每个 schema 自带 `examples`，可以直接抽出来当冒烟用例跑。
**这些 example 是被校验过的**：本仓的 `npm test` 会用真正的 draft 2020-12 校验器
（ajv，仅 devDependency——发布出去的包运行时依然零依赖）验证每个 example 都能通过
自己的 schema，并检查跨文件 `$ref` 能解析。示例不是"示意"，是能跑的冒烟用例。

## 11. 明确不做

- ❌ 不写任何业务逻辑（本包只是公共语言）
- ❌ Capability 不带 provider / permission / availability 元数据
- ❌ 不做自动服务发现（节点手工配 `control_plane`）
- ❌ 不做 MCP→CLI→HTTP 自动 fallback 编排
- ❌ 不做 Capability 调度评分
- ❌ 不要求所有能力统一成 MCP
- ❌ 不存 `planned = true/false`（由时间事实推导）
- ❌ 不收任何一方的**内部状态机**（远端的 `submitted`/`working`/`input_required` 等 10 态不进 L0）
- ❌ 不收 ticket 提案族（`ProposalKind` 的 `check|role|qa|locked`、`ProposalState`）
- ❌ 不收 Coach 动作名——用 `Service.methods` + `MethodDescriptor` 声明发现，不硬编码进数据模型
- ❌ 不收通知的路由参数（`mode: auto|direct|group` / `at` / `team_id` / `fallback`）
- ❌ 不收投递队列的合并算法、绑定表刷新策略、各 RPC 方法名、正文的渲染格式
- ❌ 不把委派词汇塞进 `Execution`

## 12. 版本

`PROTOCOL_VERSION = "0.10.0"`，与 `package.json` 同步。v0.x 期间 schema 仍可能破坏性变更，
以设计册 06-实施路线图的 M1–M5 验收结果为准收敛。

## 13. Stage 0 协作词汇（v0.6.0）

v0.6.0 起，L0 除了六个核心对象，还多出三块**协作词汇**。它们回答的是
「谁在做什么、这次委派到哪了、这条消息挂在哪个上下文上」。

| 块 | 根对象 | 里面有什么 |
|----|--------|-----------|
| 治理 | `ActorRef` | `ActorKind`、`LifecycleMode`、`ReviewStatus`、`RevisionRef`、`RoleRef`、`GovernanceProposalKind`、`ProcessRequestKind`、`ProcessRequestOutcome` |
| 委派 | `DelegationMirror` | 只读投影；`DelegationSpec` 在 `$defs` 里 |
| 消息 | `SessionMessageEnvelope` | `SessionDeliveryMode`、`MessageCorrelation`、`NotificationEvent` |

三条要记住的边界：

1. **`DelegationMirror` 不是 `Execution`。** 它是调用方侧的只读镜像，写不进执行账本。
   `Execution` 也不长出 `delegation` / `lifecycle_mode` 这类字段——那是 `task_id`
   事件的同款重演。
2. **`a2a_task_id` 是远端的外部 id**，和 `TaskExecutionLink.task_id` 是两回事，
   不得混用、不得同现于一个对象。
3. **镜像的 `status` 直接复用 `ExecutionStatus`**，不新造第二套状态词汇。
   审校结论另看 `review_status`。

还有一条消息侧的语义，2026-11 补上（消费方实际接入时问出来的）：

4. **`correlation` 的空对象与缺省等价。** `MessageCorrelation` 的字段全部可选，
   所以 `{}` 与「整个没有这个键」说的是同一件事：这条消息没有关联上下文。
   消费方**要不要**把 `{}` 归一化成缺省，是消费方自己的实现选择（写出来的行里
   带不带 null 各有道理）；但所有消费方都该认这两者等价，别各自长出一套规则。

> 同理，L0 只导出**类型**不导出**运行时枚举数组**（`types.ts` 里没有值，只有
> `PROTOCOL_VERSION` 一个运行时导出）。消费方要拿值就自己写一份，但**要用类型
> 把它钉住**——比如 `['queue', 'steer'] as const satisfies readonly SessionDeliveryMode[]`。
> 写错了编译就红；不钉住的话，L0 将来加了一个成员，消费方那份会静默漂移。

### 治理词汇的落点：三个分类词都已有机器强制的对应物

L0 只定义分类词与语义，不实现裁决流程。但这三个词在 `1acp` 侧都**已经落地成机器强制的
规则**（2026-11 核对 `origin/main` 实读源码）：

| L0 `GovernanceProposalKind` | 1acp 侧的对应物 | 强制方式 |
|---|---|---|
| `eval_change` | `l1-gate.mjs` 的 `evals_immutable` 检查 + `--allow-eval-change` | 默认 fail-closed（`evals/` 不可变）；**只有人**接受 `eval_change` 提案才可放行 |
| `promote_formal` | `roles/asset-lifecycle.ts` 的 promote / rollback | 非 `person` 行动者直接拒绝，错误信息点名「must raise a promote_formal proposal」 |
| `permission_escalation` | `execution/ticket.ts` 的双钥匙提案 + runtime 的 permission policy / prompt | 提案必填 `evidence`，逐条人工裁决 |

三者共同的强制规则：**治理类提案必须带非空 `evidence`，且只能由人逐条裁决**
（1acp 用 `superRefine` 实现）。L0 侧只认这三个词与这条语义，
留证格式、裁决界面、谁有权裁决，都留在各自仓。

1acp 的分类词常量是**从 L0 类型派生**的，不是自己抄一份：

```ts
export const GOVERNANCE_PROPOSAL_KINDS: readonly L0GovernanceProposalKind[] =
  ['eval_change', 'permission_escalation', 'promote_formal'];
```

> 这张表是**核实过的落地清单**，不是设想。新增治理类提案时，先问「它属于这三个里的哪个」；
> 三个之外的新类别需要两仓都认，才进 L0。

### 委派规格怎么落到执行单

`DelegationSpec` 是**请求侧**的词汇：它描述「这次委派是什么」。
执行方**至少必须理解** `target_id` 与 `role_id`；其余字段是可选补充，
执行方不实现时忽略即可。

对着 `1acp` 的 `execution_submit`（当前真实形状）逐字段核过一遍：

| L0 `DelegationSpec` | 1acp `execution_submit` | 状态 |
|---|---|---|
| `target_id` | `targetId` | **直接对应** |
| `role_id` | `input.roleId` | **直接对应**（executor 就是这么取的） |
| `mode`（trial\|formal） | 无对应字段 | **不是执行参数**——它由调用方自己记账，见下 |
| `checks` | 无同名结构化参数 | **调用方声明的可选验收清单**，见下 |
| `outputs` | 无同名结构化参数 | **调用方声明的可选交付清单**，见下 |

⚠️ **`mode` 不是执行参数**，这条最容易误解：它说的是**产出资产处在哪个生命周期档位**
（试跑的产出可丢弃可重来，正式的产出要留痕要审校），不是「这次调用怎么跑」。
`execution_submit` 这类 RPC 描述的是**执行动作**，本身没有生命周期维度。
1acp 侧它落在**角色资产**上（`AssetLifecycle`：trial 可写、formal 快照不可变、
只有 person 能晋升/回滚），dsh-superagent 侧它落在**委派授权**的档位上。

**`mode` 在 `DelegationSpec` 里是可选的**（0.7.0 起）。它决定三件事：

- 这次的产出**能不能丢弃**；
- **能不能跨档位复用同一个 `job_id`**；
- **要不要冻结 `RevisionRef`**（正式档的产出要留痕、要能被验收）。

不声明或为 null 表示「**调用方没有档位概念**」——**不是 trial**。
为什么不强制必填：L0 提供词汇，不替每一方决定「你必须有档位概念」。
没有档位概念的调用方若被迫填一个，要么谎报 `trial`（产出可能被静默丢弃），
要么谎报 `formal`（平白背上审校要求）——**两种谎报都比缺省更糟**。
要强制必填的一方在自己的类型边界上强制即可（dsh-superagent 就在它的委派授权边界上强制）。
它与 `DelegationMirror.lifecycle_mode`（同样可选可空）是对称的：读模型允许「没有档位」，
写模型也得允许。

**`checks` / `outputs` 是调用方声明的可选清单**，语义如下：

- `checks`：这次委派要求执行的**验收清单**（检查项名称）。
- `outputs`：这次委派要求交付的**交付清单**（产物名称）。
- 当执行端**没有同名结构化参数**时，由**调用方适配器**把它们透传进执行 `prompt`，
  或映射进执行端的自检清单 / 结果契约。这不是 L0 管的实现细节，但语义必须一致：
  清单的意思由调用方声明，执行端要么照办、要么明确不接，**不许假装收下了**。

> 在 `1acp` 侧，检查项的实际落点是**角色包**（`checklist.json` + `checks/l1-gate.mjs`
> + `QA.md`）在 `openTicket()` 时注入 `Ticket.selfChecks`，再由 `applyChecks()` 验核；
> 产物核验走 `resultContract` + `artifacts.json` 的 SHA-256 清单。
> 注意别搞混：`ticket.proposals` 里 `kind: 'check'` 的是**提议新增/修订角色检查规则**
> 的演化提议，**不是**单次任务的检查清单。

> 1acp 侧已采纳给 `execution_submit` 加一个可选 `input.lifecycleMode` 校验口
> （与 `input.roleId` 同层，不加顶层参数）：当调用方传 `formal` 而目标角色资产仍处于
> `trial` 时 fail-closed 拒绝，并通过 `projectDelegationMirror({ lifecycleMode })`
> 直出到 `DelegationMirror.lifecycle_mode`。
> 类型直接复用 L0 的 `LifecycleMode`，不造第三份。
> 这是 **1acp 侧的实现选择**，L0 不强制。

⚠️ 顺带一个同名不同义的坑：1acp `resultContract` 里那个 `deliveryMode` 是
**产物怎么落地**（`artifacts` / `workspace_git` / `workspace_files` / `none`），
**不是** L0 的 `SessionDeliveryMode`（`queue` / `steer`）。两者都叫 deliveryMode，
含义正交，见 §15。

### 一个具体映射：`1acp` 的 rsi backlog 行 → 跨仓事件

`acp-service rsi backlog` 产出的是**行**（1acp 本地账本）。这些行要跨仓投递给伴生助手时，
应当**显式映射**到 L0 `NotificationEvent`，而不是按字段名对号入座：

| L0 `NotificationEvent` | 1acp backlog 行 | 注意 |
|---|---|---|
| `source` | —— | **要自己给一个稳定的来源标识**（如 `rsi-evolver`），**不是**行里的 `--source` |
| `event_id` | `sourceRef`（幂等键）或 `id`（`BL-NNN`） | |
| `summary` | `title`（要改什么） | |
| `event_type` | `kind`（`feature` / `harden_check` / `governance` / …） | |
| —— | `acceptance` / `layer` / `priority` / `role_id` | 1acp 自己的字段，不进 L0 |

⚠️ **别把行里的 `--source` 直接当成 L0 的 `source`。** 它的意思是
「这个需求从哪来」（自由文本），而 L0 的 `source` 是**来源标识**——
它要和 `event_id` 一起构成幂等键。两者同名不同义，机械对号入座会让幂等语义悄悄失效。

### 外部事件：`NotificationEvent` 与服务端投递契约的分工

L0 的 `NotificationEvent` 只回答「**发生了什么**」：

| 字段 | 含义 |
|---|---|
| `source` | 事件来源标识 |
| `event_id` | 来源侧的唯一 id；**`source` + `event_id` 是幂等键** |
| `event_type` | 事件类型标签，可省略 |
| `summary` | 一句话说明 |
| `occurred_at` | 事件发生时间，可省略（常常由接收方盖戳） |

它**不回答「投给谁、怎么投」**。以 `mcp-superagent` 的 `superagent_notify`
（对应 `POST /orchestrator/api/events/notify`）为例，两边的分工是：

| superagent_notify 的参数 | 归属 | 说明 |
|---|---|---|
| `source` / `event_id` / `summary` / `event_type` | **L0 `NotificationEvent`** | 一一对应，语义相同 |
| `mode`（auto/direct/group）、`at`、`team_id`、`fallback` | **服务端路由** | 投给谁、投私聊还是群聊、命中不了回不回退——是投递行为 |
| `task_id`、`trigger_id`、`reply_to` | **服务端自己的 id 命名空间** | 见下面的红线 |
| — | L0 `occurred_at` | 发送方一般不传，接收方盖戳 |

⚠️ **红线：服务端那个 `task_id` 不是 L0 的 `task_id`。** 它是那家服务自己的任务 id，
与 `TaskExecutionLink.task_id`、与委派镜像里的 `a2a_task_id` **三者都不是一回事**。
跨仓的事件要指向一次委派，得用 `job_id` / `a2a_task_id`（`MessageCorrelation` 的词汇），
不能拿服务端的 `task_id` 顶替。

**什么时候才给 `NotificationEvent` 加 `correlation`：** 等到**两个仓**都真的需要
在事件里带结构化上下文时再加，且加的是 `correlation?: MessageCorrelation`，
不是自造一套。当前没有任何仓提出这个需求，所以先不加——
L0 不预留用不上的灵活口。

> 封闭世界的契约（严格、字段固定）放在**服务边界**上，比如 `superagent_notify`
> 的入参就是 `additionalProperties: false`；L0 是**开放词汇表**，schema 保持宽松。
> 严格性靠 TypeScript 类型与服务边界保证，不靠 L0 的 schema。

### 枚举怎么钉在 L0 上

**v0.8.0 起：直接 import，别自己抄。** L0 导出每个封闭枚举的运行时元组
（`as const` 精确字面量，schema 是唯一事实源，由测试钉住）：

```ts
import {
  SESSION_DELIVERY_MODES,   // ['queue', 'steer']
  GOVERNANCE_PROPOSAL_KINDS,// ['eval_change', 'permission_escalation', 'promote_formal']
  LIFECYCLE_MODES,          // ['trial', 'formal']
  EXECUTION_STATUSES,       // queued | running | waiting_for_user | completed | failed | canceled
  REVIEW_STATUSES,          // pending | accepted | changes_requested
  ACTOR_KINDS,
} from '@1agents/dreammate-network';
```

元组名 = 类型名大写下划线化 + 复数（`Reachability` 语义上不适用复数，用
`REACHABILITY_VALUES`）。**导出规则**：schema 里有封闭枚举的类型才导出值——
这样每个元组都能被 schema 钉住，不会出现「值与 schema 悄悄漂」。

导出的元组是 `as const` 精确字面量，**可以直接喂给 zod**：

```ts
mode: z.enum(SESSION_DELIVERY_MODES).optional(),
```

类型也由元组派生（`export type SessionDeliveryMode = (typeof SESSION_DELIVERY_MODES)[number]`），
值在 types.ts 里只有一处定义。

**v0.7.0 及更早**：L0 只导出类型，消费方要自己抄一份值。那时候的写法是
「钉住的元组 + 双向 `AssertSame` + 运行时校验器从同一元组派生」：

```ts
import type { SessionDeliveryMode as L0SessionDeliveryMode } from '@1agents/dreammate-network';

type AssertSame<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

export const SESSION_DELIVERY_MODES = ['queue', 'steer'] as const satisfies readonly L0SessionDeliveryMode[];
export type SessionDeliveryMode = L0SessionDeliveryMode;
const _same: AssertSame<(typeof SESSION_DELIVERY_MODES)[number], L0SessionDeliveryMode> = true;
```

⚠️ **`satisfies` 只挡错值，不挡 L0 新增成员。** 这是实测结论：L0 的枚举多出一个成员时，

```ts
type L0Mode = 'queue' | 'steer' | 'broadcast';
const MODES = ['queue','steer'] as const satisfies readonly L0Mode[];   // ← 编译通过！
```

**依然编译通过**——子集也算满足。于是消费方那份会静默落后，运行时校验器把新成员拒掉，
症状是"某个新值莫名其妙被拒绝"。**所以那份写法必须加双向 `AssertSame`**：
它把差异变成编译错（实测报 `Type 'true' is not assignable to type 'never'`），
逼消费方在升级依赖时做一次有意识的决定，而不是默默 divergent。

> 这条历史教训正是 v0.8.0 导出运行时元组的直接理由：**两仓各抄一份 + 各写一道锁，
> 样板与漂移风险都是重复的**。直接 import 就没有第二个来源了。

### 跨仓传递时，L0 的字段保持原名

L0 拥有这些词的名字，于是也拥有**名字怎么过线**的规定。

先分清两层，别混：

| 层 | 谁拥有 | 命名约定 | 举例 |
|---|---|---|---|
| **L0 的模型**（`DelegationMirror` 等） | **L0** | **原样传**：字段名、枚举值都不许改 | `a2a_task_id`、`review_status`、`"trial"` |
| **传输层的 RPC 入参** | 传输层（**不是 L0**，见 §11） | 传输层自己的约定，当前网关是**驼峰** | `reviewStatus`、`decidedBy`、`attemptId` |

规则：

- **L0 的模型字段名原样传**：`a2a_task_id` 就是 `a2a_task_id`，`lifecycle_mode` 就是 `lifecycle_mode`。
  **不得改名、不得转驼峰**（`lifecycleMode`、`a2aTaskId` 都不行）。
- **L0 的枚举值原样传**：`"trial"` 就是 `"trial"`，大小写与拼写都不变。
- **不增删字段**：L0 的模型是完整的一份，增删字段由 L0 决定，不由传输方裁剪。
- **读 L0 的字段请从 L0 的模型读**：`delegationMirror` 里的字段一律原样；
  传输层入参的驼峰拼法**不要**套用到 L0 模型上。
- **传输层的入参拼法不属于 L0**，但必须**可发现**（见 §6）——
  当前 `a2a-gateway` 的方法契约由代码里同一份 zod schema 生成，
  所以 `parameters` 里写的就是驼峰，与实现一致，不会骗人。

这条看着像废话，直到它变成过一次真实故障：2026-11-29 的 Stage 2 联调里，
网关返回的 `reviewStatus` 是驼峰，消费方按 L0 的 `review_status` 去找，
于是读不到——**这类错不会报错，只会静默丢字段**。

> ⚠️ 同一概念在两层有两种拼法（写用驼峰、读用 snake）是**当前传输层的既定事实**，
> 不是 bug。消费方最稳的做法是：**L0 字段一律从 `delegationMirror` 读**。
> 传输层若将来统一改用 L0 的字段名，那是传输层的破坏性变更，由传输层自己决定。

### `ActorRef` 故意不带 `via`
`ActorRef` 只有 `kind` / `id` / `agent` / `session_id` 四个字段，**没有 `via`**。

这不是漏了，是刻意排除的：`via`（这条动作是从哪个入口来的——页面、转发、团队……）
是**路由信息**，属于行为层，不是「谁在行动」这个身份本身。把它放进 `ActorRef`，
等于让 L0 随各家的工作流长出新字段——这正是 L0 要守住的那条线。

需要表达"这条消息挂在哪个上下文上"时，用消息层的 `MessageCorrelation`
（`ticket_id` / `team_id` / `job_id` / `a2a_task_id` / `pending_approval_id`）；
需要在自家仓里记"这个动作从哪来"，记在自家仓，不要往 L0 的 `ActorRef` 上加。

> ⚠️ L0 的 schema 是**宽松**的（不设 `additionalProperties: false`），所以多塞一个
> `via` 之类的字段，**ajv 校验会悄悄放行**——真正的把关是 TypeScript 的类型：
> 对象字面量上的多余字段会被编译期拒绝。消费方若要把自有对象喂给 L0 校验，
> 请确保它是通过 L0 类型标注的，别靠 schema 拦。

## 14. 兼容规则

L0 是被多个仓同时消费的契约，改动前先看这一节。

| 改动 | 允许吗 | 代价 |
|------|-------|------|
| 新增 schema 文件 / 新增可选字段 / 新增独立类型 | ✅ | 版本递进 minor |
| 枚举新增成员 | ✅ 但必须公告 | CHANGELOG 写明「枚举名 + 新增成员」 |
| 删除字段 / 改语义 / 收紧 required / 改字段名 | ⚠️ 0.x 允许 | 必须同版本给迁移说明 |

两条硬约束：

- **每次 schema 变更 = `PROTOCOL_VERSION` 递进 minor**，不允许只改 schema 不升版本。
- **消费方义务：对未知枚举成员必须有 default 分支。** 0.x 允许枚举新增成员，
  就是为了让消费方不用每次都跟着升级；前提是消费方别把未知成员当错误处理。

> ⚠️ 0.x 的 caret 是 minor 锁：`^0.8.1` **不包含** 0.9.0，`^0.7.0` **不包含** 0.8.x。
> 要用新版本必须显式升到当前版本 `^0.9.0`。同一 workspace 内不要同时存在
> 两个 L0 版本，否则同名 enum 会出现两份。

### v0.10.0 迁移说明：`parameters` 必须是 `type: "object"` 的 JSON Schema

**改了什么**：`parameters` 现在**要求** `type: "object"`。
schema 侧 `required: ["type"]` + `properties.type: { const: "object" }`；
TypeScript 侧 `type` 从可选变必填，并去掉了「什么都能塞」的旁路类型。

**为什么**：node agent 的报备校验一直要求
`desc.parameters.type === 'object'`，**而它自己的 `MethodDescriptor` 类型就是从 L0 import 的**
（`dreammate-node/src/registry.ts:19`）。所以这条约束**一直存在于生态里，只是没写进 L0**——
结果是「**TypeScript 说行、运行时说不行**」：照 L0 写出来的服务能过 schema 校验，
却在报备时被 node agent 打回。

**怎么迁**：把 `parameters` 写成带 `type: "object"` 的 JSON Schema。
无参方法写 `{"type":"object","properties":{},"additionalProperties":false}`。

**兼容性**：属 §14 表里的「收紧 required」——0.x 允许，但必须同版本给迁移说明。
实测现网 **342/342** 个方法已带 `type: "object"`，收紧零阻力。

### v0.9.0 迁移说明：`MethodDescriptor.parameters` 变必填

**改了什么**：`service.schema.json` 里 `Service.methods` 的每一项，
`required` 从 `["description"]` 变成 `["description", "parameters"]`；
TypeScript 侧 `MethodDescriptor.parameters` 同步从可选变必填。

**谁受影响**：**注册服务的一方**（把自己的方法报备进 manifest 的服务）。
只消费 manifest 的那一方不受影响——它本来就该假设 `parameters` 在。

**怎么迁**：

```jsonc
// 之前（v0.8.1 及更早）：parameters 可以不写
"methods": { "do_thing": { "description": "做一件事" } }

// 之后（v0.9.0 起）：必须写
"methods": {
  "do_thing": {
    "description": "做一件事",
    "parameters": { "type": "object", "properties": {}, "additionalProperties": false }
  }
}
```

- **无参方法**：显式写空 object schema
  `{"type":"object","properties":{},"additionalProperties":false}`
- **有参方法**：给完整的 JSON Schema（`type` / `properties` / `required`）

**为什么**：2026-11-29 的 Stage 2 联调里，跨仓调用方因为手写某服务的方法名与
线格式，一次撞出 8 处偏差。根因不是谁不小心，是那份方法契约当时根本没有
机器可读地发布出来——**不写 `parameters` 等于没告诉调用方怎么调**。

**兼容性**：这属 §14 表里的「收紧 required」——0.x 允许，但必须同版本给迁移说明
（即本节）。实测现有 342/342 个方法都带了 `parameters`，收紧对现有注册零阻力。

## 15. 消费方命名映射与已知撞名

v0.6.0 是多个仓同时升级的版本，撞名在所难免。这一节把**已经查实的**撞名列清楚，
别名导入是消费方自己的事，协议不替谁改类型名。

### 1acp（`packages/service/src`）

| 1acp 现有 | 与 L0 的关系 | 建议 |
|---|---|---|
| `AssetLifecycle`（`roles/asset-lifecycle.ts:25`，`trial`/`formal`） | **与 L0 `LifecycleMode` 完全一致** | 改用 L0 的 `LifecycleMode`，别再写第二份 |
| `LifecycleActor`（`asset-lifecycle.ts:27`，`person`/`coach`/`executor`） | L0 `ActorKind` 的**子集**（L0 多 `qa`/`host`/`application`） | 只要子集就保留原类型；要覆盖全域就改用 L0 |
| `GOVERNANCE_PROPOSAL_KINDS` / `GovernanceProposalKind`（`execution/ticket.ts:13-14`） | **与 L0 `GovernanceProposalKind` 完全一致** | 从 L0 派生，别再自己写一份 |
| `DeliveryMode`（`a2a/job-directory.ts:11`，`artifacts`/`workspace_git`/`workspace_files`/`none`） | **同名不同义**：那指的是「产物怎么落地」 | 保留原名不动。L0 这边已改名 `SessionDeliveryMode` 避开 |
| `session-delivery.ts:9` 的局部 `deliveryModeSchema`（`queue`/`steer`） | 与 L0 `SessionDeliveryMode` 一致 | 需要跨仓共享时改用 L0 的 |

### dsh-superagent

| dsh-superagent 现有 | 与 L0 的关系 | 建议 |
|---|---|---|
| `src/core/model.ts` 的 `ActorRef { source, id }`（Source 域） | **同名不同义**：那是「来源」不是「行动者」 | 别名导入：`import type { ActorRef as GovernanceActorRef }` |

> 这一节是**迁移期的对照表**，不是长期契约。各仓都迁完之后就把它删掉。
> 新增消费方时，请把自己的撞名补进来——这一节的价值随参与者增加而增加。

## 16. 消费方怎么自检

消费方不需要只靠「我们记得要对齐」。下面这段可以直接抄进自己的测试，
它只依赖已安装的包，钉住 L0 对外承诺的几件事：

```ts
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { PROTOCOL_VERSION } from '@1agents/dreammate-network';

const require = createRequire(import.meta.url);
const pkgPath = require.resolve('@1agents/dreammate-network/package.json');
const installed = JSON.parse(await readFile(pkgPath, 'utf8')) as { version: string };

// 1. 装到的必须就是发布出去的版本（不能是 file:/link 的本地副本）
//    注意别把版本号写死成某个字面量——L0 一发版你这份自检就红了。
//    要钉住具体版本，就跟你 package.json 里声明的依赖范围比对。
assert.equal(installed.version, PROTOCOL_VERSION, 'must resolve the published L0, never a file: link');
assert.ok(
  installed.version === '0.10.0',
  `本仓当前消费的是 0.10.0，实际装到 ${installed.version}——升 L0 时记得同步这里`,
);

// 2. 委派镜像：远端 id 叫 a2a_task_id，镜像里没有 task_id
const delegation = JSON.parse(await readFile(
  require.resolve('@1agents/dreammate-network/schemas/delegation.schema.json'), 'utf8'));
assert.ok('a2a_task_id' in delegation.properties);
assert.ok(!('task_id' in delegation.properties));
assert.deepEqual(delegation.required, ['job_id', 'updated_at']);

// 3. 状态词汇：L0 的六态，不是任何一方的内部状态机
//    （注意 status 在委派镜像里是跨文件 $ref，枚举本体在 execution.schema.json）
const execution = JSON.parse(await readFile(
  require.resolve('@1agents/dreammate-network/schemas/execution.schema.json'), 'utf8'));
assert.deepEqual(execution.properties.status.enum,
  ['queued', 'running', 'waiting_for_user', 'completed', 'failed', 'canceled']);

// 4. 治理提案的三个分类词
const governance = JSON.parse(await readFile(
  require.resolve('@1agents/dreammate-network/schemas/governance.schema.json'), 'utf8'));
assert.deepEqual(governance.$defs.governanceProposalKind.enum,
  ['eval_change', 'permission_escalation', 'promote_formal']);
```

**更稳的钉法（v0.8.0 起）**：直接拿 L0 导出的运行时元组来比，
不用在自检里写死字面量——L0 加成员时你的自检自动跟着变：

```ts
import { EXECUTION_STATUSES, GOVERNANCE_PROPOSAL_KINDS, SESSION_DELIVERY_MODES }
  from '@1agents/dreammate-network';

assert.deepEqual([...execution.properties.status.enum], [...EXECUTION_STATUSES]);
assert.deepEqual([...governance.$defs.governanceProposalKind.enum], [...GOVERNANCE_PROPOSAL_KINDS]);
// 你的运行时校验器也用同一份元组，不必再抄一遍
const messageSchema = z.object({ mode: z.enum(SESSION_DELIVERY_MODES).optional() });
```

三条纪律配套：

- **版本要对得上**：0.x 的 caret 是 minor 锁——`^0.6.0` **不含** 0.7.0 / 0.8.x，
  `^0.7.0` **不含** 0.8.x。要用新版本必须显式升到当前版本 `^0.8.1`。
- **未知枚举成员要有 default 分支**：0.x 允许枚举新增成员，消费方不许把未知成员当错误。
- **别把 L0 的字段喂给宽松 schema 就当过了**：L0 的 schema 不设
  `additionalProperties: false`，多塞字段 ajv 会放行，**真正的把关是 TypeScript 类型**。

> 片段里那行写死版本号的断言，是**故意留的**：它逼消费方在升 L0 时显式改一次，
> 而不是默默跟着漂。嫌烦就删掉那行——第一行 `installed.version === PROTOCOL_VERSION`
> 已经保证了"装到的是发布版而不是 file:/link 的本地副本"。

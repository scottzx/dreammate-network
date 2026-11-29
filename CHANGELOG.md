# Changelog

本包是 L0 协议包：**只放跨仓共用的词汇，不放任何一方的行为。**
改动前先读 [README.md](README.md) 里那条判断标准——是词汇进来，是行为出去。

版本号两处必须同步：`package.json.version` 与 `typescript/types.ts` 的
`PROTOCOL_VERSION`（`test/schemas.test.js` 会钉住这一点）。

## 0.10.0（未发布）

### `parameters` 必须是 `type: "object"` 的 JSON Schema（收紧）

**改了什么**：

- `schemas/service.schema.json`：`Service.methods` 每项的 `parameters`
  现在**要求** `type: "object"`（`required: ["type"]` + `properties.type: { const: "object" }`）
- `typescript/types.ts`：`MethodDescriptor.parameters` 的 `type` 从可选变必填，
  并去掉了 `| Record<string, unknown>` 那条"什么都能塞"的旁路

**为什么**：node agent 的报备校验**一直**要求
`desc.parameters.type === 'object'`（`dreammate-node/src/server.ts` 的 `validate()`，
从 0.17.0 起如此），而它自己的 `MethodDescriptor` 类型**就是从 L0 import 的**
（`dreammate-node/src/registry.ts:19`）。

⇒ **L0 此前既没在 schema 里写这条、也没在类型里写这条**，
于是会出现「**TypeScript 说行、运行时说不行**」：
照 L0 写出来的服务能过 schema 校验，却在报备时被 node agent 打回，
错误消息还是一句不好读的 `parameters must be an object schema with type: "object"`。

**实测依据**：

- 现网 node agent 的 manifest 里 **342/342** 个方法都带 `parameters.type === "object"`
  —— 实践中零阻力
- L0 0.9.0 的 schema 实测**放行** `parameters: {}` 与 `parameters: {foo: 1}`，
  而 node agent **两个都拒**——这就是那个洞

**迁移**：把 `parameters` 写成带 `type: "object"` 的 JSON Schema。
无参方法：`{"type":"object","properties":{},"additionalProperties":false}`。

**测试**：新增 ajv 校验——`{}` / `{foo:1}` / `{type:"array"}` 必须被拒；
`{type:"object"}` 与完整 JSON Schema 必须通过；额外标准关键字
（`$schema` / `additionalProperties`）仍允许（变异测试确认门禁会红）。

## 未发布（0.9.0 之后的文档补充）

### §6 的契约要素表补上 `returns`（两仓一致选定项 B）

`MethodDescriptor.returns` **不变必填**（v0.9.0 只把 `parameters` 收紧为必填），
但它是**跨仓响应契约的标准字段**，推荐写成 JSON Schema——写进 §6 的四要素表：

| 要素 | 回答什么 |
|---|---|
| `description` | 这个方法做什么 |
| `parameters` | 入参长什么样（完整 JSON Schema，**v0.9.0 起必填**） |
| `returns` | 返回长什么样（推荐 JSON Schema：顶层形状、字段大小写、外包信封） |
| `access[]` | 怎么调到它 |

**为什么现在不收紧 `returns`**（取舍依据来自现网实测）：

- `parameters` 现网 **342/342** 已有 → 收紧零阻力
- `returns` 现网仅 **197/342（57.6%）**，`a2a-gateway` 是 **0/70** →
  硬收紧只会逼出一堆空洞的 `{"type":"object"}` stub，稀释 schema 可信度
- 报备体会直接翻倍（~70 KiB → ~140 KiB+），在 `dreammate-node` 放宽上限之前
  等于主动去撞那堵暗墙

**推进路径**：1acp 在补 `:36814/manifest` 时优先为核心跨仓 RPC
（`execution_*` / `session_message_send` / `ticket_*`）补真实 `returns` JSON Schema；
等全网实测普及度逼近 100%，再按实测数据讨论是否收紧必填。

## 0.9.0

### `MethodDescriptor.parameters` 变必填（收紧 required）

**改了什么**：`service.schema.json` 里 `Service.methods` 每一项的 `required`
从 `["description"]` 变成 `["description", "parameters"]`；
TypeScript 侧 `MethodDescriptor.parameters` 同步变必填。

**为什么**：Stage 2 联调里，跨仓调用方因为**手写**某服务的方法名与线格式，
一次撞出 8 处偏差（方法名写错、参数名写错、把响应的 `body.result` 拆错层级、
漏读 `requestId`、camelCase/snake_case 混用）。根因不是谁不小心——
**那份方法契约当时根本没有机器可读地发布出来**。
只写一句 `description` 的方法，等于没告诉调用方怎么调。

**实测依据**：本机 node agent 的 manifest 里 342 个方法，**342/342 都带了
`parameters` JSON Schema**——实践中它早已是事实，只是 schema 没写死。
所以这次收紧对现有注册**零阻力**。

**迁移**：

```jsonc
// 之前
"methods": { "do_thing": { "description": "做一件事" } }

// 之后
"methods": {
  "do_thing": {
    "description": "做一件事",
    "parameters": { "type": "object", "properties": {}, "additionalProperties": false }
  }
}
```

无参方法显式写空 object schema；有参方法给完整 JSON Schema。
只消费 manifest 的一方不受影响。

**测试**：新增 ajv 校验——缺 `parameters` 的方法必须被拒；
空 object schema 与完整 JSON Schema 都必须通过（变异测试确认门禁会红）。

**同版本还更新了协议正文**：§6 新增「跨仓调用的方法必须机器可读」
（`description` + `parameters` + `access[]` 三要素，缺一消费者就只能手写）；
§14 补本迁移说明，并把那句过时 caret 示例改成通式。

## 0.8.1

### 修一个从 0.5.0 起就存在、到 0.8.0 才致命的打包缺陷

**症状**：CJS 消费方 `require('@1agents/dreammate-network')` 直接失败：

```
Error [ERR_PACKAGE_PATH_NOT_EXPORTED]: No "exports" main defined in .../package.json
```

**根因**：`exports` 映射从 0.5.0 起就只有 `types` / `import`，**没有 `require` 条件**。
0.7.0 之前消费方基本只用 `import type`，没人 require 过这个包，所以缺陷一直潜伏；
0.8.0 把运行时元组变成消费方真正要用的东西，它才从「没人碰」变成「拦路虎」——
而消费方的前端是 CJS。

**修法**：

- `exports['.']` 补 `require` 条件，指向同一个 ESM 产物
  （Node ≥22.12 的 `require(esm)` 可直接加载它）
- `engines.node` 从 `>=22.5` 提到 `>=22.12`（`require(esm)` 从该版本起默认开启）
- 新增门禁：`exports['.']` 必须同时声明 `types` / `import` / `require`，
  且产物存在时三个入口指向的文件都要真的在

**验证**：装进干净项目后，CJS `require` 与 ESM `import` 两条路都通；
变异测试确认去掉 `require` 条件会被门禁抓住。

**CI 调整**：`ci.yml` 与 `publish.yml` 把 `build` 提到 `test` 之前——
测试里那条「exports 指向的产物真的存在」要 dist 在场才查得着。

## 0.8.0

### L0 直接导出运行时枚举元组（两仓一致通过）

**问题**：v0.7.0 及更早，L0 只导出类型，消费方要拿枚举值就自己抄一份——
实际已经有两家各抄了一份（`SESSION_DELIVERY_MODES`、`GOVERNANCE_PROPOSAL_KINDS`）。
抄一份的代价是实测出来的：`as const satisfies readonly L0Type[]` **只挡错值、不挡 L0
新增成员**（子集也算满足，编译照样通过），于是消费方那份会静默落后，
运行时校验器把新成员拒掉——症状是"某个新值莫名其妙被拒绝"。
要挡住它，每家都得自己写一道双向 `AssertSame`。样板与漂移风险都是重复的。

**做法**：L0 为**每个 schema 里有封闭枚举的类型**导出对应的 `as const` 精确字面量元组，
类型由元组派生（值在 types.ts 里只有一处定义，schema 仍是总来源）：

| 类型 | 导出的元组 |
|---|---|
| `ServiceKind` / `ExecutionMode` / `Reachability` | `SERVICE_KINDS` / `EXECUTION_MODES` / `REACHABILITY_VALUES` |
| `Protocol` / `ExecutionType` / `ExecutionStatus` / `EdgeRelation` | `PROTOCOLS` / `EXECUTION_TYPES` / `EXECUTION_STATUSES` / `EDGE_RELATIONS` |
| `ActorKind` / `LifecycleMode` / `ReviewStatus` | `ACTOR_KINDS` / `LIFECYCLE_MODES` / `REVIEW_STATUSES` |
| `GovernanceProposalKind` / `ProcessRequestKind` / `ProcessRequestOutcome` | `GOVERNANCE_PROPOSAL_KINDS` / `PROCESS_REQUEST_KINDS` / `PROCESS_REQUEST_OUTCOMES` |
| `SessionDeliveryMode` | `SESSION_DELIVERY_MODES` |

元组名 = 类型名大写下划线化 + 复数（`Reachability` 语义上不适用复数，用 `_VALUES`）。

**约束**：

- `as const` 精确字面量，**不是**宽化的 `readonly string[]`——消费方可直接
  `z.enum(TUPLE)`，不需要额外断言。
- **导出规则**：schema 里有封闭枚举的类型才导出值。这样每个元组都能被 schema 钉住，
  不会出现"值与 schema 悄悄漂"。
- 消费方直接 import 即可，新成员自动跟随；本地那份副本与 `AssertSame` 锁可以删掉。
- 仍然零依赖、`sideEffects: false`、schema 仍是唯一事实源。

**测试**：枚举同步检查从「抓联合类型的字符串」改成「schema 枚举 ↔ 运行时元组逐值
（顺序敏感）比对」，并新增一条「types.ts 里没有未被 schema 钉住的运行时元组」。
变异测试确认：改坏元组里的一个值 → 立刻被抓（并报出是哪个元组与 schema 不一致）。

### 以下是 0.7.0 之后、随 0.8.0 一并发布的改动

#### 治理词汇的落地清单（核实过，不是设想）

L0 的 `GovernanceProposalKind` 三个分类词，在 `1acp` 侧都已有**机器强制**的对应物
（核对 `origin/main` 实读源码后写入 protocol.md §13）：

- `eval_change` → `l1-gate.mjs` 的 `evals_immutable` + `--allow-eval-change`（默认 fail-closed）
- `promote_formal` → `asset-lifecycle.ts` 的 promote/rollback（非 person 直接拒绝）
- `permission_escalation` → ticket 双钥匙提案 + runtime permission policy

三者共同的强制规则：治理类提案必须带非空 `evidence`，只能由人逐条裁决。
1acp 的分类词常量从 L0 类型派生，不是自己抄一份。

## 0.7.0

### 唯一的 schema 变更：`DelegationSpec.mode` 改为可选可空

两仓给完准话后的收敛结果：L0 **不强制每一方都有生命周期档位这个概念**。

- `schemas/delegation.schema.json`：`$defs.delegationSpec` **去掉 `required`**，
  `mode` 从裸 `$ref` 改成 `anyOf: [{$ref}, {type:"null"}]`
- `typescript/types.ts`：`DelegationSpec.mode: LifecycleMode` → `mode?: LifecycleMode | null`

**为什么放宽**：没有档位概念的调用方若被迫填一个，要么谎报 `trial`（产出可能被静默丢弃），
要么谎报 `formal`（平白背上审校要求）——**两种谎报都比缺省更糟**。
要强制必填的一方在自己的类型边界上强制（dsh-superagent 已在它的委派授权边界上强制）。

**向后兼容**：放宽 `required` 不破坏现有生产方（他们照传 `mode` 一样合法），
也不破坏已发布的 0.6.0 消费方。读模型 `DelegationMirror.lifecycle_mode`
本来就是可选可空，现在写模型与它对称了。

语义：`mode` 不声明或为 null = **调用方没有档位概念**，**不是 trial**。

### 委派规格的语义落定（两仓确认）

- `mode` **不是执行参数**，它说的是产出资产处在哪个生命周期档位；
  由调用方记账，不进 `execution_submit`。
- `checks` / `outputs` 是**调用方声明的可选清单**（验收清单 / 交付清单）；
  执行端没有同名结构化参数时，由调用方适配器透传进 `prompt`，
  或映射进执行端的自检清单 / 结果契约。
- 1acp 侧采纳可选的 `input.lifecycleMode` fail-closed 校验口（与 `input.roleId` 同层，
  类型复用 L0 的 `LifecycleMode`），并通过 `projectDelegationMirror({ lifecycleMode })`
  直出到 `DelegationMirror.lifecycle_mode`。**1acp 侧实现选择，L0 不强制。**

### 文档更正

§13 原先写「1acp 用 ticket 的 `check` 类 proposal 表达检查项」——**不准确**：
`ticket.proposals` 里 `kind: 'check'` 的是**提议新增/修订角色检查规则**的演化提议，
不是单次任务的检查清单；单次执行的检查项由角色包 `checklist.json` 在 `openTicket()`
时注入 `Ticket.selfChecks`，再由 `applyChecks()` 验核。已按 1acp 的指正更正。

### 新增两条门禁

- `$defs` 里的 example 也要真的合法（并断言「至少检查到一个」，防这条测试空跑）
- `DelegationSpec` 的字段**全是可选的**（钉住「L0 不强制每一方都有每个概念」）

### 以下是 0.6.0 之后、随 0.7.0 一并发布的改动

#### 本仓自己校验自己的 example（补一个被证实的门禁漏洞）

实测发现：`test/schemas.test.js` 只检查 example 的必填字段齐不齐，**不验证它是否真能
通过自己的 schema**——把 `governance` 的 `example[0].kind` 改成枚举外的 `'robot'`，
本仓测试仍然 17/17 全绿。而 example 是随包发布、且被 README 明确当作冒烟用例的，
一个非法 example 会一路飘到三个仓的冒烟测试里。

- 新增 `test/schemas.validate.test.js`：用真正的 draft 2020-12 校验器（ajv + ajv-formats）
  验证每个 schema 能编译（跨文件 `$ref` 能解析）、每个 example 真的合法，
  并钉住几条必须被拒的反例（远端 10 态不许漏进 `ExecutionStatus`、
  镜像的 `status` 必须复用 L0 枚举、未知 `ActorKind` 被拒、可空字段真能收 null）
- `ajv` / `ajv-formats` 只是 **devDependency**：发布出去的包运行时依然零依赖
- `npm test` 现在跑两个文件：漂移探测 + 真实校验

### 协议正文补两条消费方实际问出来的语义（不改 schema，不改类型）
- **`correlation: {}` 与「没有这个键」等价**：`MessageCorrelation` 的字段全部可选，
  空对象就是「没有关联上下文」。消费方要不要归一化是它自己的实现选择，但都该认这两者等价。
- **L0 只导出类型，不导出运行时枚举数组**：消费方拿值要自己写，但要**用类型钉住**
  （`as const satisfies readonly SessionDeliveryMode[]`），否则 L0 将来加成员时
  消费方那份会静默漂移。这条是从 `1acp` 接入 `SessionDeliveryMode` 时暴露出来的。
- **`ActorRef` 故意不带 `via`**：那是路由信息（从哪个入口来），属于行为层，不是身份本身。
  需要表达"挂在哪个上下文上"请用消息层的 `MessageCorrelation`；要在自家仓里记就从自家仓记。
  同时提醒：L0 的 schema 是宽松的，多塞字段 ajv 会放行，**真正的把关是 TypeScript 类型**。
- **外部事件的分工写清楚了**（对着 `mcp-superagent` 的 `superagent_notify` 真实契约核过）：
  L0 `NotificationEvent` 只管「发生了什么」（source / event_id / event_type / summary /
  occurred_at，`source+event_id` 是幂等键）；`mode`/`at`/`team_id`/`fallback` 是服务端路由，
  `task_id`/`trigger_id`/`reply_to` 是服务端自己的 id 命名空间。
  **红线：服务端那个 `task_id` 不是 L0 的 `task_id`**，跨仓指向委派要用
  `job_id` / `a2a_task_id`。`correlation` 等到真有两个仓需要时再加，不预留。
- **委派规格 ↔ 执行单的对应表写清楚了**（对着 `1acp` 的 `execution_submit` 真实形状核过，
  并经两仓确认）：
  `target_id`→`targetId`、`role_id`→`input.roleId` 直接对应；
  **`mode` 不是执行参数**——它说的是产出资产的生命周期档位（能不能丢弃 /
  能不能跨档位复用 `job_id` / 要不要冻结 `RevisionRef`），由调用方记账，
  因此**在 `DelegationSpec` 里保持必填**；
  **`checks` / `outputs` 是调用方声明的可选验收与交付清单**，执行端没有同名
  结构化参数时由调用方适配器透传进 `prompt` 或映射进自检清单 / 结果契约。
  顺带记下同名不同义的坑：1acp `resultContract` 里的 `deliveryMode` 是产物怎么落地，
  不是 L0 的 `SessionDeliveryMode`。
- **新增 §16「消费方怎么自检」**：一段可直接抄进消费方测试的片段，钉住 L0 对外承诺的
  几件事（装到的是发布版而非 file: link、版本与 `PROTOCOL_VERSION` 一致、
  `a2a_task_id` 在而 `task_id` 不在、六态 `ExecutionStatus`、三类治理提案）。
  片段里的每条断言都对着真实 schema 机器验过一遍。

### 发布流程 tag 驱动化

`publish.yml` 早就是「推 `v*` tag 自动 `npm publish`」，这次把它正式用起来：

- 新增 `scripts/release.mjs`：`release`（预检 → 打 tag → 推送 → 等 CI → 验证 npm）、
  `tag`（幂等补 tag）、`check`（体检 npm 版本与 tag 是否一一对齐）
- `publish.yml` 新增幂等保护：版本已在 registry 上时**跳过发布而不是报错**——
  回填历史 tag、重跑失败的 run、误推重复 tag 都不会把流水线跑红
- 发布走 CI，带 **provenance** 签名；本地不再需要 npm token 参与发版

> 0.3.2 / 0.4.0 / 0.5.0 是早期在本地手动发的 npm（因此当时没有 tag）。
> 0.6.0 起恢复 tag 驱动。

## 0.6.0 — Stage 0 协作词汇

三方（`dsh-superagent` / `1acp` / `dreammate-network`）收敛后的第一版协作词汇。
**纯增量**：现有 schema 的既有字段一律未改，`Execution` / `SessionRef` /
`Service` / `NodeManifest` 的结构与语义不变。

### 新增 schema

| 文件 | 根对象 | 内容 |
|---|---|---|
| `schemas/governance.schema.json` | `ActorRef` | `ActorKind` / `LifecycleMode` / `ReviewStatus` / `RevisionRef` / `RoleRef` / `GovernanceProposalKind` / `ProcessRequestKind` / `ProcessRequestOutcome` |
| `schemas/delegation.schema.json` | `DelegationMirror` | `DelegationSpec`（`$defs`） |
| `schemas/message.schema.json` | `SessionMessageEnvelope` | `SessionDeliveryMode` / `MessageCorrelation` / `NotificationEvent`（`$defs`） |

### 既有 schema 的唯一改动

- `execution.schema.json`：`status` 枚举新增成员 **`canceled`**（被取消的终态，与
  `failed` 并列——取消不是失败；拼写统一单 l）。

### 枚举变更清单（消费方必须逐条核对）

| 枚举 | 变更 |
|---|---|
| `ExecutionStatus` | **新增成员** `canceled` |

消费方义务：**对未知枚举成员必须有 default 分支**（见 [docs/protocol.md](docs/protocol.md) §14）。

### 留在各自仓、不进 L0 的东西（防止下一个人把它们捡回来）

- 远端内部状态机（`submitted` / `working` / `input_required` / `rejected` / `unknown` 等 10 态）
- ticket 提案族（`ProposalKind` 的 `check|role|qa|locked`、`ProposalState`）
- Coach 动作名（`inspect` / `approve` / `reopen` / `stop_or_escalate`）——用
  `Service.methods` + `MethodDescriptor` 声明发现
- 通知的路由参数（`mode: auto|direct|group` / `at` / `team_id` / `fallback`）
- 投递队列的合并算法、绑定表刷新策略、各 RPC 方法名、正文的渲染格式

### 新增的四条硬规则（已写进 `test/schemas.test.js`）

- **委派词汇不进 `Execution`**：`delegation` / `lifecycle_mode` / `job_id` 等一律不许
  出现在 `Execution` 上——那是 `task_id` 事件的同款重演。
- **远端 `a2a_task_id` 与本地 `task_id` 彻底隔离**：两者不得出现在同一个对象里。
- **L0 不导出 `DeliveryMode`**：1acp 已有同名的 `DeliveryMode`（`artifacts` /
  `workspace_git` / `workspace_files` / `none`，指产物怎么落地），与 L0 的投递语义
  同名不同义。L0 这边叫 `SessionDeliveryMode`（`queue` / `steer`）。
- **schema 与 types.ts 的 null 容忍度逐字段对齐**：可选且可为 null 的字段，
  schema 里必须收 null——内联类型写 `["X","null"]`，用 `$ref` 时写
  `anyOf: [{$ref}, {type:"null"}]`。裸 `$ref` 会悄悄丢掉 null。

### 已知撞名与消费方映射

见 [docs/protocol.md §15](docs/protocol.md) —— 1acp 与 dsh-superagent 的逐条对照表。
已查实的：`AssetLifecycle` ≡ L0 `LifecycleMode`；`GovernanceProposalKind` 完全一致；
`LifecycleActor` ⊂ L0 `ActorKind`；1acp 的 `DeliveryMode` 与 dsh-superagent 的
`ActorRef` 均**同名不同义**，前者保留原名、后者用别名导入。

### 消费方升级提示

npm 的 `^0.5.0` **不包含** 0.6.0（0.x 的 caret 是 minor 锁）。要用新词汇必须显式
升到 `"@1agents/dreammate-network": "^0.6.0"`。同一 workspace 内不要同时存在两个
L0 版本，否则同名 enum 会出现两份。

## 0.5.0

- Service 补齐 `methods` / `skills`，`capabilities` 标记 `@deprecated`
- Service 补齐 `execution` / `command` / `lifecycle`
- README 重写为 Capability Network 定位

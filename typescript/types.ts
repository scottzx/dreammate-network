/**
 * DreamMate Network — L0 协议类型
 *
 * 这是所有 repo 共享的「公共语言」，零依赖、不含任何业务逻辑。
 * 每一个类型都与 ../schemas/*.json 一一对应，改动必须同步两边。
 *
 * 运行时导出（v0.8.0 起）：
 * - `PROTOCOL_VERSION`、`DEFAULT_PORTS`
 * - 每个封闭枚举的 `as const` 元组（`SESSION_DELIVERY_MODES` 等）——
 *   消费方直接 import，不必自己抄一份值（抄一份挡不住 L0 新增成员，见 docs/protocol.md §16）
 *
 * 依赖规则（强制单向）：任何层都可以 import 本包，本包不 import 任何人。
 *
 * @packageDocumentation
 */

/**
 * 协议版本，与本包的 package.json 版本保持一致——两个版本号会让人永远猜不准
 * 该看哪个。服务在 `manifest.metadata.protocol_version` 里报告它遵循的版本。
 */
export const PROTOCOL_VERSION = "0.10.0";

/* ------------------------------------------------------------------ *
 * URI
 * ------------------------------------------------------------------ */

/** `session://<node>/<runtime>/<session_id>` */
export type SessionURI = `session://${string}/${string}/${string}`;

/** 资源寻址，如 `recording://tingqi-01/abc`、`speaker://tingqi-001/speaker-23` */
export type ResourceURI = `${string}://${string}`;

/* ------------------------------------------------------------------ *
 * Capability / Resource
 *
 * Capability = 能做什么；Resource = 拥有什么。两者不要混：
 * 检索侧走 resource.search / resource.read，调度侧走 capability.invoke。
 * ------------------------------------------------------------------ */

/**
 * 点分命名的能力标识，如 `sessions.read`、`reminders.create`、`recordings.list`。
 *
 * 第一版刻意就是一个字符串——不带 provider / permission / availability 等元数据。
 * 那些留到真的要做 capability 调度时再说。
 */
export type Capability = string;

/** Service 拥有的资源类别（声明 scheme，而不是逐条枚举资源）。 */
export interface ResourceDescriptor {
  scheme: string;
  description?: string | null;
}

/* ------------------------------------------------------------------ *
 * 传输
 *
 * 传输是「怎么访问」，不是「它是什么」。数据模型里不存在
 * MCP Capability / CLI Capability / HTTP Capability 这种东西。
 * ------------------------------------------------------------------ */

/**
 * `mcp` / `cli` / `http` 面向 Capability 与 Resource；
 * `acp` 面向 Agent Runtime 的 Session 控制，与前三者不是一回事。
 */
export const PROTOCOLS = [
  "mcp",
  "http",
  "cli",
  "acp",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type Protocol = (typeof PROTOCOLS)[number];

/**
 * 同一组能力可以同时有多种 access，调用方不必关心底层是谁。
 * 包装优先级 MCP > CLI > HTTP，但第一版不做自动 fallback 编排，手工声明即可。
 *
 * **数组是有序的：靠前的优先，靠后的是 fallback。** 同一个 protocol 出现多次
 * 是合法且有用的——比如 HTTP 先给 MagicDNS 名（可读、IP 变了也不用改），
 * 再给 tailnet IP 兜底：调用方的 DNS 可能被代理软件劫持（实测一台装了
 * fake-ip 代理的 Mac 会把 MagicDNS 名解析到 198.18.x.x），那时只有 IP 能用。
 */
export interface AccessDescriptor {
  protocol: Protocol;
  /** protocol=http：服务基址，如 `http://scott-mac:7777/v1` */
  base_url?: string;
  /** protocol=http：单个 capability 的相对路由，如 `GET /transcripts/:id` */
  endpoint?: string;
  /** protocol=mcp：对应的 tool 名 */
  tool?: string;
  /** protocol=mcp：MCP server 标识 */
  server?: string;
  /** protocol=cli：命令，如 `tingqi transcript get` */
  command?: string;
}

/* ------------------------------------------------------------------ *
 * 发现
 * ------------------------------------------------------------------ */

/**
 * 约定端口。发现是 pull 的（Control Plane 探测节点的 `/manifest` 与
 * `/health`），所以「哪个服务在哪个端口」必须是公共词汇，否则探测方无从下手。
 *
 * 这是**默认值，不是强制**：服务可以跑在别的端口，代价是探测发现不了它，
 * 得由它自己 `POST /nodes/register` 告知。
 *
 * 与 docs/protocol.md §6 的表格一一对应，改动必须同步两边。
 */
export const DEFAULT_PORTS = {
  /**
   * 本机 node agent（`@1agents/dreammate-node`）。**固定端口**，不可改：
   * 它是整台机器对网络的唯一入口，外部节点靠"探 36908"找到这台机器上的一切。
   */
  "node-agent": 36908,
  "session-registry": 7777,
  "data-service": 7778,
  "control-plane": 7779,
  "tingqi-adapter": 7780,
} as const;

export type WellKnownService = keyof typeof DEFAULT_PORTS;

/**
 * 节点身份是从哪来的。
 *
 * `tailscale` 表示取自 tailnet（`Self.ID` / `DNSName` / `OS`），此时 `name`
 * 跨设备唯一。`local` 是回退，`name` **不保证唯一**——iOS 的 hostname 全是
 * `localhost`——只适合单机自用。放进 `metadata.identity_source` 如实告诉对端。
 */
export type IdentitySource = "tailscale" | "local";

/* ------------------------------------------------------------------ *
 * Node / Service
 * ------------------------------------------------------------------ */

/**
 * 非 generic 的几种在传输层保留原生协议，不强行塞进
 * `POST /capabilities/:name/invoke`。
 */
export const SERVICE_KINDS = [
  "generic",
  "agent_runtime",
  "session_registry",
  "resource_provider",
  "mcp",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type ServiceKind = (typeof SERVICE_KINDS)[number];

/**
 * Node 上的一组能力聚合。
 *
 * 三层结构是 Node → Service → Capability / Resource，
 * 不要把 Capability 扁平铺到 Node 上。
 */
/** 这个 Service 能被谁连上。省略时按 `network` 理解。 */
export const REACHABILITY_VALUES = [
  "localhost",
  "network",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type Reachability = (typeof REACHABILITY_VALUES)[number];

/**
 * 方法契约描述：定义供大模型与 RPC 调用的方法接口。
 */
export interface MethodDescriptor {
  /** 方法的业务功能描述，供智能体理解意图。 */
  description: string;
  /**
   * 入参 JSON Schema（必须为 object 结构）。
   * 包含 properties、required 等标准 JSON Schema 字段。
   *
   * v0.9.0 起必填——不写参数的注册等于没告诉调用方怎么调。
   * 无参方法显式声明空 object schema：
   * `{"type":"object","properties":{},"additionalProperties":false}`。
   */
  parameters: {
    /**
     * v0.10.0 起必填且必须是 `type: "object"` 的 JSON Schema——
     * node agent 的报备校验一直这么要求，类型此前却没写出来，
     * 于是出现「TypeScript 说行、运行时说不行」。
     */
    type: 'object';
    properties?: Record<string, unknown>;
    required?: string[];
    [key: string]: unknown;
  };
  /** 返回值结构说明。 */
  returns?: Record<string, unknown>;
}

/**
 * 技能 SOP 指南描述：提供大模型在复杂任务下的多步编排与避坑指南。
 */
export interface SkillDescriptor {
  /** 技能唯一标识名。 */
  name: string;
  /** 技能触发场景描述。 */
  description: string;
  /** Markdown 格式的完整 SOP 操作指南。 */
  sop: string;
  /** 是否具备可跨节点打包下载的本地技能包。 */
  has_package?: boolean;
  metadata?: Record<string, unknown>;
}

/** 服务调用方式：cli=仅命令行；http=仅常驻HTTP；hybrid=双模兼容，优先CLI。 */
export const EXECUTION_MODES = [
  "cli",
  "http",
  "hybrid",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

/** 服务启停生命周期规范，声明能否被网关按需拉起或关闭。 */
export interface ServiceLifecycle {
  /** 如何拉起该服务的常驻进程（如 'transcribe serve --port 7782'）。 */
  start_command?: string;
  /** 如何通过 HTTP 关闭该服务（如 '/shutdown'）。 */
  stop_endpoint?: string;
  /** 是否支持被 node agent 自动拉起。 */
  can_spawn?: boolean;
  /** 是否支持被 node agent 请求关闭。 */
  can_shutdown?: boolean;
}

export interface Service {
  id: string;
  name?: string | null;
  /** 省略等同于 `"generic"` */
  kind?: ServiceKind;
  /** 服务调用模式：cli | http | hybrid（默认 hybrid）。 */
  execution?: ExecutionMode;
  /** 执行指令或可执行文件名称（如 'transcribe'）。 */
  command?: string;
  /** 服务的启停生命周期控制参数。 */
  lifecycle?: ServiceLifecycle;
  /**
   * @deprecated 历史遗留字段，新服务请直接使用 `methods` 与 `skills`。
   */
  capabilities?: Capability[];
  /** 可供调用的机器方法契约集合。 */
  methods?: Record<string, MethodDescriptor>;
  /** 配套的领域业务 SOP 与技能指南。 */
  skills?: Record<string, SkillDescriptor>;
  resources?: ResourceDescriptor[];
  access?: AccessDescriptor[];
  /**
   * 服务自己怎么监听。`localhost` = 只绑回环，外部不能直连其端口；
   * `network` = 可被外部直连。node agent 在 manifest 里如实转述。
   * 跨节点调用走 agent 的统一入口（`POST /services/:id/invoke` 或
   * MCP `dreammate_invoke`），由本机 agent 转发到回环 HTTP 或 CLI。
   */
  reachability?: Reachability;
  /** 实际监听端口。纯 CLI 模式可省略。不必等于 {@link DEFAULT_PORTS} 里的默认值。 */
  port?: number | null;
  /** 存活探测路径，默认 `/health`。 */
  health?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * 节点形态。故意保留 `(string & {})` 开放口——任何硬件都应该能进入同一张网络。
 */
export type NodeType =
  | "macos"
  | "ios"
  | "linux"
  | "windows"
  | "recorder"
  | "gpu"
  // eslint-disable-next-line @typescript-eslint/ban-types
  | (string & {});

/**
 * 由节点侧 `GET /manifest` 返回，并通过 `POST /nodes/register` 上报给 Control Plane。
 *
 * **Node ≠ Agent。** Node = 一个可以在网络中被发现、声明资源和能力、
 * 接受读取或操作请求的实体。Agent Runtime 只是它可以承载的一种 Service。
 */
export interface NodeManifest {
  node_id: string;
  name: string;
  type: NodeType;
  /** tailnet 内的寻址名。第一版所有节点通过 Tailscale 统一寻址。 */
  tailscale_name?: string | null;
  /** 由 Control Plane 依据 heartbeat 维护；节点自报时可省略。 */
  online?: boolean;
  /** 可以为空数组——还没声明任何能力的节点仍然是合法节点。 */
  services: Service[];
  metadata?: Record<string, unknown>;
}

/* ------------------------------------------------------------------ *
 * Execution
 * ------------------------------------------------------------------ */

/** 不是只有 Agent 才产生 Execution。 */
export const EXECUTION_TYPES = [
  /** 有 Node / Runtime / Session */
  "agent_execution",
  /** 有 Node / Service / Capability，无 Session */
  "capability_invocation",
  /** 设备侧任务 */
  "device_job",
  /** 读取远端资源，无 Agent */
  "resource_access",
  /** 人在现实中的动作 */
  "human_action",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type ExecutionType = (typeof EXECUTION_TYPES)[number];

/**
 * `waiting_for_user` 是接入手机后必须新增的一类状态：请求用户在现实世界
 * 做某个动作（确认日程、选联系人、授权 iOS 权限）。有了它，总管才能直接
 * 回答「3 个任务正在执行，1 个等待你确认」。
 *
 * `canceled` 是被取消的终态，与 `failed` 并列：**取消不是失败**。
 * 拼写统一单 l（`canceled`），别与历史落盘的 `cancelled` 混用。
 */
export const EXECUTION_STATUSES = [
  "queued",
  "running",
  "waiting_for_user",
  "completed",
  "failed",
  "canceled",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

/**
 * 现实中实际发生的一次工作行为。
 *
 * 两条硬规则：
 *
 * 1. **这里没有 `task_id`。** Task 关联是独立的 many-to-many link
 *    （见 {@link TaskExecutionLink}），绝不允许 `executions.task_id NOT NULL`。
 * 2. **大量字段可空是刻意的**，一个 `capability_invocation` 既没有 session
 *    也没有 runtime。
 *
 * 粒度边界：跨系统 / 跨调度边界才升级为 Execution；Session 内的低层 tool call
 * （`cat README`、`npm test`）记为 Session Event。否则一个 338 次 tool call 的
 * Codex Session 会生成 338 个 Execution，Work Graph 立刻失去意义。
 */
export interface Execution {
  id: string;
  type: ExecutionType;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  status: ExecutionStatus;

  /** status=waiting_for_user 时向用户描述需要他做什么。 */
  requires_user_action?: string | null;

  /** 发起方 Session（通常是总管）。写入时产生 Session --initiates--> Execution。 */
  initiated_by_session_id?: string | null;

  /** 在哪里执行 */
  node_id?: string | null;
  /** 用了该 Node 上的哪个 Service */
  service_id?: string | null;
  /** 调用了哪个 Capability */
  capability?: Capability | null;
  /** 用什么 Agent harness 执行 */
  agent_runtime?: string | null;
  /** 这次推理用谁 */
  model?: string | null;
  /** 仅 agent_execution 才有。写入时产生 Execution --opens--> Session。 */
  session_id?: string | SessionURI | null;
  /** type=resource_access 时访问的资源。写入时产生 Execution --accesses--> Resource。 */
  resource_uri?: ResourceURI | null;
  /** 子 Agent 派生时写入，形成 Execution --delegates--> Execution。 */
  parent_execution_id?: string | null;

  metadata?: Record<string, unknown>;
}

/* ------------------------------------------------------------------ *
 * Session Reference
 * ------------------------------------------------------------------ */

/**
 * 所有边由调用事件实时写入（B 调用 `sessions.read(A)` 时就写
 * `B --references--> A`），不靠后台扫库猜 DAG。
 *
 * 注意整体 Work Graph **不是** DAG：Session 之间完全可以成环，
 * DAG 只是它的某些投影视图（任务分解树、委派树、Agent spawn 树）。
 */
export const EDGE_RELATIONS = [
  "references",
  "opens",
  "initiates",
  "delegates",
  "produces",
  "accesses",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type EdgeRelation = (typeof EDGE_RELATIONS)[number];

/**
 * 跨节点引用一个 Session。设备类型不影响 Session Graph——
 * `session://iphone/yima/abc123` 与 `session://mac/codex/01a0907c`
 * 是同等级实体，引用关系完全对称。
 */
export interface SessionRef {
  uri: SessionURI;
  /** 冗余字段，便于消费方免解析。 */
  node?: string;
  runtime?: string;
  session_id?: string;
  relation?: EdgeRelation;
  /** 这条边被观察到的时刻。底层只保存事实，不提前做价值判断。 */
  observed_at?: string | null;
}

/* ------------------------------------------------------------------ *
 * Task 关联（Control Plane 侧存储关系，不是节点间传输对象）
 * ------------------------------------------------------------------ */

/**
 * Task 与 Execution 的关系是 `0..N ←→ 0..N`：
 *
 * - Task 可以没有 Execution：计划了还没做
 * - Execution 可以没有 Task：直接干了没计划（体外循环，一等公民）
 * - 一个 Task 多个 Execution：Codex 第一轮 → Claude 接力 → Codex review
 * - 一个 Execution 同时推进多个 Task
 *
 * 所以必须是独立关联表，**绝不要**把 task_id 塞进 executions。
 */
export interface TaskExecutionLink {
  task_id: string;
  execution_id: string;
  linked_at: string;
  relation?: string;
}

/**
 * 计划状态**不存字段**，由四个时间事实推导：
 * `task_created_at` / `execution_started_at` / `execution_finished_at` /
 * `task_execution_link_created_at`。
 *
 * 这里只给分类命名，协议本身不存储它，也不在 L0 实现推导逻辑——
 * 底层只保存事实，不提前做价值判断。
 */
export type PlanningClass =
  /** 计划后执行：link 在 execution 开始前 */
  | "planned"
  /** 执行中纳入：link 在 start 与 finish 之间 */
  | "in_flight_captured"
  /** 事后归档：link 在 finish 之后 */
  | "retrospective"
  /** 完全体外：没有任何 task edge */
  | "out_of_plan";

/* ------------------------------------------------------------------ *
 * 治理（Governance）
 *
 * 跨仓共用的分类词：谁在行动、以什么模式、产物版本与验收结论。
 * 只定义词，不定义流程——谁能裁决、要不要留证、状态怎么推进，
 * 都是各自仓的事。
 * ------------------------------------------------------------------ */

/**
 * 行动者类别。person=真实的人，coach=负责给建议与把关的智能体，
 * executor=实际干活的智能体，qa=独立复核方，host=宿主运行时，
 * application=无智能体参与的应用。
 */
export const ACTOR_KINDS = [
  "person",
  "coach",
  "executor",
  "qa",
  "host",
  "application",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type ActorKind = (typeof ACTOR_KINDS)[number];

/**
 * 谁在行动。
 *
 * 与 {@link Execution} 正交：一次 Execution 可以由人发起、由 agent 执行，
 * 也可能两者都有。`id` / `agent` / `session_id` 都可空——不是每个行动者
 * 都有账号、会话或模型。
 */
export interface ActorRef {
  kind: ActorKind;
  id?: string | null;
  agent?: string | null;
  session_id?: string | SessionURI | null;
}

/**
 * 这次工作处于什么模式。trial=试跑，产出可以丢弃、可以重来；
 * formal=正式，产出要留痕、要被验收。
 *
 * 与谁来干、用什么传输无关——所以它叫 lifecycle_mode，不叫 a2a_mode。
 */
export const LIFECYCLE_MODES = [
  "trial",
  "formal",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type LifecycleMode = (typeof LIFECYCLE_MODES)[number];

/**
 * 产物被验收的结论。`changes_requested` 是「已看过、但要求返工」，
 * 它和 `rejected` 不是一回事：前者还能继续改，后者是终态否定。
 */
export const REVIEW_STATUSES = [
  "pending",
  "accepted",
  "changes_requested",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/**
 * 产物的一次具体版本。revision 与 digest 一起构成乐观锁：
 * 拿着旧的 revision 去提交会被拒绝，避免覆盖掉别人刚交的新版本。
 */
export interface RevisionRef {
  revision: string;
  digest: string;
}

/**
 * 对某个角色的引用。只给 id，不给角色的内容——角色的指令、检查项、
 * 评测集是各自仓的资产，不进协议。
 */
export interface RoleRef {
  id: string;
  name?: string | null;
  session_id?: string | SessionURI | null;
}

/**
 * 双钥匙高危提案的分类。这三类会改动评测、放宽权限、或把试跑升为正式，
 * 因此需要人逐条裁决。「谁批、怎么留证」是各自仓的规则，协议只认这三个分类词。
 */
export const GOVERNANCE_PROPOSAL_KINDS = [
  "eval_change",
  "permission_escalation",
  "promote_formal",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type GovernanceProposalKind = (typeof GOVERNANCE_PROPOSAL_KINDS)[number];

/** 过程审批请求的种类：permission=要放行一次权限使用，question=要人回答问题，plan=要人认可计划。 */
export const PROCESS_REQUEST_KINDS = [
  "permission",
  "question",
  "plan",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type ProcessRequestKind = (typeof PROCESS_REQUEST_KINDS)[number];

/**
 * 过程审批请求的结论。approved=放行，rejected=拒绝，canceled=请求方自己撤销，
 * accepted=人认可了内容，abandoned=挂起后无人处理。拼写统一单 l 的 canceled。
 */
export const PROCESS_REQUEST_OUTCOMES = [
  "approved",
  "rejected",
  "canceled",
  "accepted",
  "abandoned",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type ProcessRequestOutcome = (typeof PROCESS_REQUEST_OUTCOMES)[number];

/* ------------------------------------------------------------------ *
 * 委派（Delegation）
 *
 * 一次委派的规格与只读镜像。**它不是 Execution**：现实中发生的那一次
 * 工作行为仍然是 Execution，这里只镜像对方回执里与跨仓相关的那几个事实。
 * ------------------------------------------------------------------ */

/**
 * 一次委派的规格：交给谁、产出算不算数、要检查什么、产出什么。
 *
 * 描述「怎么委派」，**不要**把它塞进 Execution 的字段里——那正是
 * `task_id` 事件的同款重演。
 *
 * 字段全是可选的：规格描述的是「请求方怎么说这次委派」，
 * L0 不强制每一方都有每个概念。
 *
 * - `mode` 不声明或为 null = **调用方没有档位概念**（不是 trial）。
 *   要强制必填的一方在自己的类型边界上强制。
 * - `checks` / `outputs` 是调用方声明的清单；执行端没有同名结构化参数时，
 *   由调用方适配器透传进执行 prompt，或映射进执行端的自检清单 / 结果契约。
 */
export interface DelegationSpec {
  mode?: LifecycleMode | null;
  target_id?: string | null;
  role_id?: string | null;
  checks?: string[] | null;
  outputs?: string[] | null;
}

/**
 * 一次委派的只读投影，挂在调用方关联侧。
 *
 * 两条硬规则：
 *
 * 1. **这不是 Execution**，别写进执行账本。
 * 2. `a2a_task_id` 是远端的外部 id，与 {@link TaskExecutionLink.task_id}
 *    是两回事，不得混用、不得放进同一个对象。
 *
 * `status` 直接复用 {@link ExecutionStatus} 的取值，不新造第二套状态词汇：
 * 远端还在 queued / running / failed / canceled 而尚未进入审校阶段时，
 * 由它表达；审校结论另看 `review_status`。
 */
export interface DelegationMirror {
  job_id: string;
  attempt_id?: string | null;
  a2a_task_id?: string | null;
  session_id?: string | SessionURI | null;
  target_id?: string | null;
  role_id?: string | null;
  lifecycle_mode?: LifecycleMode | null;
  status?: ExecutionStatus | null;
  result_revision?: string | null;
  result_digest?: string | null;
  review_status?: ReviewStatus | null;
  pending_approval_id?: string | null;
  pending_proposal_count?: number | null;
  updated_at: string;
}

/* ------------------------------------------------------------------ *
 * 消息（Message）
 *
 * 跨会话投递与外部事件的结构化信封。传输细节与正文渲染格式不在这里。
 * ------------------------------------------------------------------ */

/**
 * 投递方式。queue=排进对方当前的待发队列，等它忙完再消费；
 * steer=插队，立刻打断。steer 不会被合并。
 *
 * 名字里带 Session 是刻意的：别的仓已经有一个 `DeliveryMode` 指的是
 * 「产物怎么落地」（artifacts / workspace_git / workspace_files / none），
 * 同名不同义比缺名字更危险。详见 docs/protocol.md §15。
 */
export const SESSION_DELIVERY_MODES = [
  "queue",
  "steer",
] as const;
/** 类型由上面的元组派生——值只有一处定义，schema 仍是总来源。 */
export type SessionDeliveryMode = (typeof SESSION_DELIVERY_MODES)[number];

/**
 * 这条消息挂在哪个上下文上。一个会话同时承载群聊、私聊与审批时，
 * 靠它防止上下文串台。字段全是可选的：没有对应上下文就整个省略。
 */
export interface MessageCorrelation {
  ticket_id?: string | null;
  team_id?: string | null;
  job_id?: string | null;
  /** 远端 A2A task id。**不透明外部 id**，与 {@link TaskExecutionLink.task_id} 无关。 */
  a2a_task_id?: string | null;
  pending_approval_id?: string | null;
}

/**
 * 跨会话投递的结构化信封。`from_session_id` 让接收方知道是谁在跟它说话。
 */
export interface SessionMessageEnvelope {
  from_session_id: string;
  delivery_mode?: SessionDeliveryMode | null;
  summary?: string | null;
  correlation?: MessageCorrelation | null;
}

/**
 * 一次外部事件的公共信封。`source` + `event_id` 是幂等键：同一对值重复投递
 * 只算一次。它只描述「发生了什么」，不描述「投给谁、怎么投」——路由是服务端的行为。
 */
export interface NotificationEvent {
  source: string;
  event_id: string;
  event_type?: string | null;
  summary: string;
  occurred_at?: string | null;
}

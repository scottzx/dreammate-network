/**
 * L0 协议自检。零依赖（只用 node:test），跑得快，钉住两类真实风险：
 *
 *   1. schema 与 typescript/types.ts 漂移 —— protocol.md 要求两边同步，靠人记不住；
 *   2. 三条硬规则被无意破坏 —— 比如有人"顺手"把 task_id 加回 Execution。
 *
 * 这里的 example 只检查「必填字段齐不齐」，**不验证它是否真能通过自己的 schema**——
 * 那一层由同目录的 schemas.validate.test.js 用真正的 draft 2020-12 校验器兜住。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const readSchema = (name) =>
  JSON.parse(fs.readFileSync(path.join(root, 'schemas', `${name}.schema.json`), 'utf8'));
const types = fs.readFileSync(path.join(root, 'typescript', 'types.ts'), 'utf8');

const NAMES = ['node', 'service', 'execution', 'session-ref', 'governance', 'delegation', 'message'];

test('每个 schema 都是合法 JSON，且自带身份与示例', () => {
  for (const name of NAMES) {
    const schema = readSchema(name);
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema', name);
    assert.equal(schema.$id, `https://dreammate.work/schemas/${name}.schema.json`, name);
    assert.ok(schema.title, `${name} 缺 title`);
    assert.ok(schema.description, `${name} 缺 description`);
    // 示例既是文档也是冒烟用例，不允许为空。
    assert.ok(Array.isArray(schema.examples) && schema.examples.length > 0, `${name} 缺 examples`);
  }
});

test('每个 example 都带齐自己 schema 的必填字段', () => {
  for (const name of NAMES) {
    const schema = readSchema(name);
    for (const [i, example] of schema.examples.entries()) {
      for (const key of schema.required ?? []) {
        assert.ok(key in example, `${name} example[${i}] 缺必填字段 ${key}`);
      }
    }
  }
});

test('硬规则一：Execution 不含 task_id', () => {
  const execution = readSchema('execution');
  assert.ok(
    !('task_id' in execution.properties),
    'Task 关联必须是独立的 many-to-many link，绝不能塞回 Execution',
  );
  assert.ok(!(execution.required ?? []).includes('task_id'));
  // types.ts 那一侧同样不许有。
  const body = types.slice(types.indexOf('export interface Execution'));
  assert.ok(!/^\s+task_id/m.test(body.slice(0, body.indexOf('\n}'))), 'types.ts 的 Execution 出现了 task_id');
});

test('硬规则二：传输只出现在 access 里，不进 capability 名', () => {
  const service = readSchema('service');
  const protocols = service.$defs.access.properties.protocol.enum;
  assert.deepEqual(protocols, ['mcp', 'http', 'cli', 'acp']);
  for (const name of NAMES) {
    for (const example of readSchema(name).examples) {
      const capabilities = (example.services ?? [example]).flatMap((s) => s.capabilities ?? []);
      for (const capability of capabilities) {
        assert.ok(
          !/^(mcp|http|cli|acp)[._]/i.test(capability),
          `capability "${capability}" 把传输方式写进了名字`,
        );
      }
    }
  }
});

test('硬规则三：Node 不以 Agent 为前提，services 可以为空', () => {
  const node = readSchema('node');
  assert.ok(!node.required.includes('agent_runtime'));
  assert.equal(node.properties.services.type, 'array');
  assert.ok(node.properties.services.minItems === undefined, 'services 不许有下限：无 Agent 的节点也是一等节点');
});

test('硬规则四：委派词汇不进 Execution（DelegationSpec 不是 Execution 的一部分）', () => {
  // 委派是调用方侧的只读镜像，现实中发生的那一次工作行为才是 Execution。
  // 把 delegation / lifecycle_mode 塞回 Execution，就是 task_id 事件的同款重演。
  const forbidden = ['delegation', 'lifecycle_mode', 'mode', 'a2a_task_id', 'job_id', 'attempt_id', 'target_id', 'role_id'];
  const execution = readSchema('execution');
  for (const key of forbidden) {
    assert.ok(!(key in execution.properties), `Execution 出现了 ${key}：委派词汇不许塞回执行记录`);
    assert.ok(!(execution.required ?? []).includes(key));
  }
  const body = types.slice(types.indexOf('export interface Execution'));
  const block = body.slice(0, body.indexOf('\n}'));
  for (const key of forbidden) {
    assert.ok(
      !new RegExp(`^\\s+${key}\\??:`, 'm').test(block),
      `types.ts 的 Execution 出现了 ${key}`,
    );
  }
});

test('硬规则五：远端 a2a_task_id 与本地 task_id 彻底隔离', () => {
  // 远端 A2A 协议自己的 task id 是不透明外部 id，绝不能和本地 Task 的 id 混用。
  const delegation = readSchema('delegation');
  assert.ok(!('task_id' in delegation.properties), '远端 task id 必须叫 a2a_task_id');
  assert.ok('a2a_task_id' in delegation.properties);
  assert.ok(!('state' in delegation.properties), '镜像不许复制远端的内部状态机');

  const correlation = readSchema('message').$defs.correlation.properties;
  assert.ok(!('task_id' in correlation), '关联上下文里的远端 task id 必须叫 a2a_task_id');
  assert.ok('a2a_task_id' in correlation);

  for (const name of ['DelegationMirror', 'MessageCorrelation']) {
    const body = types.slice(types.indexOf(`export interface ${name}`));
    const block = body.slice(0, body.indexOf('\n}'));
    assert.ok(!/^\s+task_id/m.test(block), `${name} 出现了 task_id：远端 id 与本地 task id 必须隔离`);
    assert.ok(/^\s+a2a_task_id/m.test(block), `${name} 应该用 a2a_task_id`);
  }
});

test('硬规则六：L0 不导出与消费方撞名的 DeliveryMode', () => {
  // 1acp 已有导出的 DeliveryMode = artifacts|workspace_git|workspace_files|none，
  // 指的是「产物怎么落地」；L0 的投递语义（queue|steer）与之同名不同义。
  // 同名不同义比缺名字更危险，所以 L0 这边必须带 Session 前缀。
  assert.ok(!/export type DeliveryMode\s*=/.test(types), 'L0 不许导出 DeliveryMode：请用 SessionDeliveryMode');
  assert.ok(/export type SessionDeliveryMode\s*=/.test(types), 'types.ts 应该有 SessionDeliveryMode');
  const mode = readSchema('message').$defs.sessionDeliveryMode;
  assert.ok(mode, 'message schema 必须有 $defs/sessionDeliveryMode');
  assert.deepEqual(mode.enum, ['queue', 'steer']);
});

test('硬规则七：schema 与 types.ts 的 null 容忍度逐字段对齐', () => {
  // 漂移只发生在「schema 用裸 $ref + TS 允许 | null」这一类：内联类型的可选字段
  // 都写成 ["X","null"]，唯独 $ref 没法这么写，于是 null 就悄悄丢了。
  // 而数据库/JSON 行里带出来的是显式 null，不是「没这个字段」——
  // 所以消费方按类型合法传出 null 时，ajv 不该报错。
  const acceptsNull = (prop) => {
    if (!prop) return false;
    if (prop.type === 'null') return true;
    if (Array.isArray(prop.type) && prop.type.includes('null')) return true;
    if (Array.isArray(prop.anyOf)) return prop.anyOf.some(acceptsNull);
    return false;
  };

  // 新增三块 schema 里的每个对象，都要和 types.ts 的对应 interface 对上。
  const targets = [
    ['governance', 'ActorRef', 'ActorRef'],
    ['governance', '$defs.roleRef', 'RoleRef'],
    ['governance', '$defs.revisionRef', 'RevisionRef'],
    ['delegation', 'DelegationMirror', 'DelegationMirror'],
    ['delegation', '$defs.delegationSpec', 'DelegationSpec'],
    ['message', 'SessionMessageEnvelope', 'SessionMessageEnvelope'],
    ['message', '$defs.correlation', 'MessageCorrelation'],
    ['message', '$defs.notificationEvent', 'NotificationEvent'],
  ];

  for (const [schemaName, target, iface] of targets) {
    const schema = readSchema(schemaName);
    const props = target.startsWith('$defs.')
      ? schema.$defs[target.slice('$defs.'.length)].properties
      : schema.properties;
    const body = types.slice(types.indexOf(`export interface ${iface}`));
    const block = body.slice(0, body.indexOf('\n}'));
    for (const [prop, propSchema] of Object.entries(props)) {
      const line = block.split('\n').find((l) => new RegExp(`^\\s+${prop}\\??:`).test(l)) ?? '';
      assert.ok(line, `types.ts 的 ${iface} 里找不到字段 ${prop}`);
      const tsNullable = /\|\s*null/.test(line);
      assert.equal(
        tsNullable,
        acceptsNull(propSchema),
        `${schemaName}.${target}.${prop} 的 null 容忍度与 types.ts 不一致`
          + `（schema=${acceptsNull(propSchema)}, ts=${tsNullable}）`,
      );
    }
  }
});

test('委派规格不强制调用方拥有每个概念（字段全是可选的）', () => {
  // L0 提供词汇，不替每一方决定「你必须有档位概念」。要强制必填的一方在自己的
  // 类型边界上强制（如 dsh-superagent 的委派授权边界）。
  const spec = readSchema('delegation').$defs.delegationSpec;
  assert.ok(
    !('required' in spec) || spec.required.length === 0,
    'DelegationSpec 不该有必填字段',
  );
  const body = types.slice(types.indexOf('export interface DelegationSpec'));
  const block = body.slice(0, body.indexOf('\n}'));
  for (const key of Object.keys(spec.properties)) {
    assert.match(
      block,
      new RegExp(`^\\s+${key}\\?:`, 'm'),
      `types.ts 的 DelegationSpec.${key} 应该是可选的`,
    );
  }
});

/** 读出 types.ts 里某个运行时元组的字面量（按声明顺序）。 */
const tupleLiterals = (name) => {
  const match = types.match(new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const;`));
  assert.ok(match, `types.ts 里找不到运行时元组 ${name}`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
};

// schema 里的封闭枚举 ↔ types.ts 导出的运行时元组。
// 顺序也要一致：元组是要喂给 z.enum(...) 的，顺序变了就是行为变了。
const ENUM_TUPLES = [
  [readSchema('service').properties.kind.enum, 'SERVICE_KINDS', 'ServiceKind'],
  [readSchema('service').properties.execution.enum, 'EXECUTION_MODES', 'ExecutionMode'],
  [readSchema('service').properties.reachability.enum, 'REACHABILITY_VALUES', 'Reachability'],
  [readSchema('service').$defs.access.properties.protocol.enum, 'PROTOCOLS', 'Protocol'],
  [readSchema('execution').properties.type.enum, 'EXECUTION_TYPES', 'ExecutionType'],
  [readSchema('execution').properties.status.enum, 'EXECUTION_STATUSES', 'ExecutionStatus'],
  [readSchema('session-ref').properties.relation.enum, 'EDGE_RELATIONS', 'EdgeRelation'],
  [readSchema('governance').$defs.actorKind.enum, 'ACTOR_KINDS', 'ActorKind'],
  [readSchema('governance').$defs.lifecycleMode.enum, 'LIFECYCLE_MODES', 'LifecycleMode'],
  [readSchema('governance').$defs.reviewStatus.enum, 'REVIEW_STATUSES', 'ReviewStatus'],
  [readSchema('governance').$defs.governanceProposalKind.enum, 'GOVERNANCE_PROPOSAL_KINDS', 'GovernanceProposalKind'],
  [readSchema('governance').$defs.processRequestKind.enum, 'PROCESS_REQUEST_KINDS', 'ProcessRequestKind'],
  [readSchema('governance').$defs.processRequestOutcome.enum, 'PROCESS_REQUEST_OUTCOMES', 'ProcessRequestOutcome'],
  [readSchema('message').$defs.sessionDeliveryMode.enum, 'SESSION_DELIVERY_MODES', 'SessionDeliveryMode'],
];

test('schema 的封闭枚举与 types.ts 的运行时元组逐值一致', () => {
  for (const [values, tupleName, typeName] of ENUM_TUPLES) {
    assert.deepEqual(
      tupleLiterals(tupleName),
      values,
      `${tupleName} 与 schema 的枚举不一致`,
    );
    // 类型必须由元组派生——值只有一处定义。
    assert.match(
      types,
      new RegExp(`export type ${typeName} = \\(typeof ${tupleName}\\)\\[number\\];`),
      `${typeName} 应当由 ${tupleName} 派生`,
    );
  }
});

test('types.ts 里没有「没被 schema 钉住」的运行时元组', () => {
  const declared = [...types.matchAll(/export const ([A-Z][A-Z0-9_]*) = \[/g)].map((m) => m[1]);
  const known = new Set(ENUM_TUPLES.map(([, tupleName]) => tupleName));
  for (const name of declared) {
    assert.ok(known.has(name), `${name} 没有对应的 schema 枚举——导出的值必须能被 schema 钉住`);
  }
  assert.ok(declared.length > 0, 'types.ts 里一个运行时元组都没有');
});

test('exports 的 ESM 与 CJS 入口都要声明', () => {
  // 缺 require 条件时，CJS 消费方 require('@1agents/dreammate-network') 会直接撞
  // ERR_PACKAGE_PATH_NOT_EXPORTED —— 这个缺陷从 0.5.0 的 exports 映射起就存在，
  // 只是 0.8.0 把运行时元组变成消费方真正要用的东西，它才从"没人碰"变成"拦路虎"。
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const main = pkg.exports['.'];
  for (const condition of ['types', 'import', 'require']) {
    assert.ok(main[condition], `exports['.'] 缺 ${condition} 条件`);
  }
  // 产物存在时（构建之后），三个入口指向的文件都要真的在。
  if (fs.existsSync(path.join(root, 'dist'))) {
    for (const condition of ['types', 'import', 'require']) {
      assert.ok(
        fs.existsSync(path.join(root, main[condition])),
        `exports['.'].${condition} 指向的文件不存在：${main[condition]}`,
      );
    }
  }
});

test('文档里的版本号不许和包版本漂', () => {
  // 这类漂移真的发生过：protocol.md 标题还写着 0.6.0、§16 自检片段里写死 '0.6.0'
  // （而包已经是 0.8.1）——消费方照抄片段会直接红。
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const protocol = fs.readFileSync(path.join(root, 'docs', 'protocol.md'), 'utf8');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');

  assert.ok(
    protocol.startsWith(`# DreamMate Network Protocol v${pkg.version}`),
    `protocol.md 标题的版本号要与 package.json（${pkg.version}）一致`,
  );
  assert.ok(
    readme.includes(`版本 **${pkg.version}**`),
    `README 头部声明的版本号要与 package.json（${pkg.version}）一致`,
  );

  // §16 的自检片段里写死的版本号断言
  const snippet = protocol.slice(protocol.indexOf('## 16.'));
  const pinned = [...snippet.matchAll(/installed\.version === '([^']+)'/g)].map((m) => m[1]);
  assert.ok(pinned.length > 0, '§16 片段里应有一处写死的版本号断言');
  for (const version of pinned) {
    assert.equal(version, pkg.version, `§16 片段写死的版本号 ${version} 与 package.json（${pkg.version}）不一致`);
  }
});

test('Node Manifest 的必填字段与 types.ts 一致', () => {
  const required = readSchema('node').required;
  const body = types.slice(types.indexOf('export interface NodeManifest'));
  const block = body.slice(0, body.indexOf('\n}'));
  for (const key of required) {
    // 必填字段在 TS 里不能带 `?`。
    assert.ok(new RegExp(`^\\s+${key}:`, 'm').test(block), `types.ts 的 NodeManifest 把必填字段 ${key} 写成了可选`);
  }
});

test('SessionURI 的形状 schema 与 types.ts 说的是同一件事', () => {
  const pattern = readSchema('session-ref').properties.uri.pattern;
  assert.equal(pattern, '^session://[^/]+/[^/]+/.+$');
  assert.match(types, /type SessionURI = `session:\/\/\$\{string\}\/\$\{string\}\/\$\{string\}`/);
  const re = new RegExp(pattern);
  assert.ok(re.test('session://mac/codex/01a0907c'));
  assert.ok(re.test('session://iphone/yima/abc123'));
  assert.ok(!re.test('session://mac/codex'), '三段缺一不可');
  assert.ok(!re.test('recording://tingqi-01/abc'));
});

test('DEFAULT_PORTS 与 protocol.md 的端口表一致', () => {
  const doc = fs.readFileSync(path.join(root, 'docs', 'protocol.md'), 'utf8');
  const declared = [...types.matchAll(/"([a-z-]+)":\s*(\d{4,5}),/g)].map((m) => [m[1], Number(m[2])]);
  assert.ok(declared.length >= 5, 'types.ts 里没找到端口表');
  assert.ok(declared.some(([s]) => s === 'node-agent'), 'node-agent 必须在表里');
  for (const [service, port] of declared) {
    // 文档表格里必须有同一行，否则两边就漂了。
    const row = new RegExp(`\\|\\s*\\*{0,2}${port}\\*{0,2}\\s*\\|[^|]*\`${service}\``);
    assert.match(doc, row, `protocol.md 缺 ${service}=${port} 这一行`);
  }
});

test('约定端口互不冲突', () => {
  const ports = [...types.matchAll(/"[a-z-]+":\s*(\d{4,5}),/g)].map((m) => Number(m[1]));
  assert.equal(new Set(ports).size, ports.length, '两个服务抢同一个端口');
});

test('reachability 是协议词汇，schema 与 types.ts 不许漂', () => {
  const values = readSchema('service').properties.reachability.enum;
  assert.deepEqual(values, ['localhost', 'network']);
  assert.deepEqual(tupleLiterals('REACHABILITY_VALUES'), values);
});

test('node-agent 的端口是固定的 36908', () => {
  // 它是整台机器对网络的唯一入口，外部节点靠"探 36908"找到这台机器上的一切。
  // 改这个数字等于让全网的探测方同时失明，所以单独钉一道。
  assert.match(types, /"node-agent":\s*36908,/);
  const doc = fs.readFileSync(path.join(root, 'docs', 'protocol.md'), 'utf8');
  assert.match(doc, /36908/);
});

test('PROTOCOL_VERSION 与包版本一致', () => {
  // 两个版本号会让人永远猜不准该看哪个，所以强制对齐。这条测试的作用是
  // 在 npm version 之后提醒你改常量——之前就漂过一次，manifest 一直在报
  // 错的协议版本，而没有任何东西会告诉你。
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const declared = types.match(/export const PROTOCOL_VERSION = "([^"]+)"/)?.[1];
  assert.equal(declared, pkg.version, 'npm version 之后别忘了同步 types.ts 里的 PROTOCOL_VERSION');
});

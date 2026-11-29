/**
 * L0 协议的真实校验：每个 schema 自带的 example 必须能通过自己的 schema。
 *
 * 为什么单独一个文件：`schemas.test.js` 是**漂移探测器**（schema 与 types.ts 对不对齐、
 * 硬规则有没有被破坏），它零依赖、跑得快；而它**不验证 example 是否合法**——
 * 一个枚举外的值也能让它 17/17 全绿。而 example 是随包发布的冒烟用例，
 * 消费方会直接拿去用，非法 example 会一路飘到别的仓的测试里。
 *
 * 这里用真正的 draft 2020-12 校验器兜住这一层：schema 能不能编译（跨文件 $ref
 * 能不能解析）、每个 example 是不是真的合法、以及几条必须被拒绝的反例。
 *
 * ajv 只是 devDependency：**发布出去的包运行时依然零依赖**。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NAMES = ['node', 'service', 'execution', 'session-ref', 'governance', 'delegation', 'message'];

const readSchema = (name) =>
  JSON.parse(fs.readFileSync(path.join(root, 'schemas', `${name}.schema.json`), 'utf8'));

/** 建一个装好全部 schema 的校验器：先全部注册，跨文件 $ref 才能按 $id 解析。 */
function buildAjv() {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  for (const name of NAMES) ajv.addSchema(readSchema(name));
  return ajv;
}

test('每个 schema 都能编译（跨文件 $ref 能解析）', () => {
  const ajv = buildAjv();
  for (const name of NAMES) {
    const schema = readSchema(name);
    const validate = ajv.getSchema(schema.$id);
    assert.ok(validate, `${name} 没有注册成功`);
  }
});

test('每个 example 都真的通过自己的 schema', () => {
  const ajv = buildAjv();
  for (const name of NAMES) {
    const schema = readSchema(name);
    const validate = ajv.getSchema(schema.$id);
    for (const [index, example] of (schema.examples ?? []).entries()) {
      const ok = validate(example);
      assert.ok(
        ok,
        `${name} 的 example[${index}] 不通过自己的 schema：${ajv.errorsText(validate.errors)}`,
      );
    }
  }
});

test('$defs 里的 example 也必须真的合法', () => {
  const ajv = buildAjv();
  let checked = 0;
  for (const name of NAMES) {
    const schema = readSchema(name);
    for (const [defName, def] of Object.entries(schema.$defs ?? {})) {
      if (!Array.isArray(def.examples) || def.examples.length === 0) continue;
      const validate = ajv.compile({ ...def });
      for (const [index, example] of def.examples.entries()) {
        const ok = validate(example);
        assert.ok(
          ok,
          `${name}.$defs.${defName} 的 example[${index}] 不合法：${ajv.errorsText(validate.errors)}`,
        );
        checked += 1;
      }
    }
  }
  // 防这条测试空跑：改了 $defs 的示例位置也要被看见。
  assert.ok(checked > 0, '没有任何 $defs example 被检查到');
});

test('反例：远端那套 10 态不许漏进 L0 的 ExecutionStatus', () => {
  const ajv = buildAjv();
  const validate = ajv.getSchema('https://dreammate.work/schemas/execution.schema.json');
  const base = { id: 'E30', type: 'agent_execution', created_at: '2026-11-28T10:00:00Z' };
  assert.ok(validate({ ...base, status: 'canceled' }), 'status=canceled 应当被接受');
  for (const status of ['submitted', 'working', 'input_required', 'rejected', 'unknown']) {
    assert.ok(!validate({ ...base, status }), `status=${status} 是对方仓的内部状态机，不该出现在 L0`);
  }
});

test('反例：委派镜像的 status 复用 L0 枚举，不是远端 10 态', () => {
  const ajv = buildAjv();
  const validate = ajv.getSchema('https://dreammate.work/schemas/delegation.schema.json');
  const base = { job_id: 'job-1', updated_at: '2026-11-28T10:00:00Z' };
  assert.ok(validate({ ...base, status: 'waiting_for_user' }));
  assert.ok(!validate({ ...base, status: 'submitted' }), '跨文件 $ref 必须指向 L0 的 ExecutionStatus');
});

test('反例：未知的行动者类别被拒绝', () => {
  const ajv = buildAjv();
  const validate = ajv.getSchema('https://dreammate.work/schemas/governance.schema.json');
  assert.ok(validate({ kind: 'person', id: 'scott' }));
  assert.ok(!validate({ kind: 'robot' }));
});

test('v0.9.0：方法必须带 parameters（不写参数 = 没告诉调用方怎么调）', () => {
  const ajv = buildAjv();
  const service = ajv.getSchema('https://dreammate.work/schemas/service.schema.json');
  const base = { id: 'svc-x', kind: 'generic', version: '1.0.0' };

  // 缺 parameters → 拒绝
  assert.ok(
    !service({ ...base, methods: { do_thing: { description: '做一件事' } } }),
    '缺 parameters 的方法竟然通过了——那等于没报备契约',
  );

  // 无参方法 → 显式空 object schema → 通过
  assert.ok(
    service({
      ...base,
      methods: {
        ping: {
          description: '健康检查',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      },
    }),
    '空 object schema 的无参方法被拒了',
  );

  // 有参方法 → 完整 JSON Schema → 通过
  assert.ok(
    service({
      ...base,
      methods: {
        read: {
          description: '读一条',
          parameters: {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
            additionalProperties: false,
          },
        },
      },
    }),
    '完整 JSON Schema 的方法被拒了',
  );
});

test('v0.10.0：parameters 必须是 type:"object" 的 JSON Schema', () => {
  // 背景：node agent 的报备校验（dreammate-node/src/server.ts 的 validate()）
  // 一直要求 desc.parameters.type === 'object'，且它的 MethodDescriptor 类型
  // 就是从 L0 import 的——所以 L0 此前既没在 schema 里写、也没在类型里写，
  // 就会出现「TypeScript 说行、运行时说不行」。
  const ajv = buildAjv();
  const service = ajv.getSchema('https://dreammate.work/schemas/service.schema.json');
  const base = { id: 'svc-x', kind: 'generic', version: '1.0.0' };
  const withParams = (parameters) => ({ ...base, methods: { t: { description: 'x', parameters } } });

  assert.ok(!service(withParams({})), 'parameters: {} 竟然通过了——node agent 会拒它');
  assert.ok(!service(withParams({ foo: 1 })), 'parameters: {foo:1} 竟然通过了——node agent 会拒它');
  assert.ok(!service(withParams({ type: 'array' })), 'parameters.type="array" 竟然通过了');
  assert.ok(
    service(withParams({ type: 'object' })),
    '最简的 type:"object" 被拒了',
  );
  assert.ok(
    service(withParams({ type: 'object', properties: { id: { type: 'string' } }, required: ['id'] })),
    '完整的 JSON Schema 被拒了',
  );
  // 额外键仍允许（$schema / additionalProperties 等标准 JSON Schema 关键字）
  assert.ok(
    service(withParams({
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
      $schema: 'https://json-schema.org/draft/2020-12/schema',
    })),
    '带标准 JSON Schema 关键字的 parameters 被拒了',
  );
});

test('可选可空的字段必须真能收 null（数据库行里带的是显式 null）', () => {
  const ajv = buildAjv();
  const delegation = ajv.getSchema('https://dreammate.work/schemas/delegation.schema.json');
  assert.ok(
    delegation({
      job_id: 'job-1',
      updated_at: '2026-11-28T10:00:00Z',
      lifecycle_mode: null,
      status: null,
      review_status: null,
    }),
    '镜像的 null 字段被拒了：裸 $ref 会丢掉 null',
  );
  const message = ajv.getSchema('https://dreammate.work/schemas/message.schema.json');
  assert.ok(
    message({ from_session_id: 'session-x', delivery_mode: null, correlation: null }),
    '信封的 null 字段被拒了',
  );
});

test('L0 刻意没有的东西，schema 里不许出现', () => {
  const delegation = readSchema('delegation');
  assert.ok('a2a_task_id' in delegation.properties, '远端 task id 应当叫 a2a_task_id');
  assert.ok(!('task_id' in delegation.properties), '委派镜像里不许有 task_id');
  assert.ok(!('state' in delegation.properties), '镜像不许复制远端的内部状态机');
  const correlation = readSchema('message').$defs.correlation.properties;
  assert.ok('a2a_task_id' in correlation);
  assert.ok(!('task_id' in correlation));
});

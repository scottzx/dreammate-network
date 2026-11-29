#!/usr/bin/env node
/**
 * 报备体上限的合规检查 —— L0 §6「报备体的大小与超限语义」的可执行版本。
 *
 *   node scripts/check-registration.mjs [--node http://127.0.0.1:36908]
 *
 * 查四件事：
 *   1. 限内报备（小额）应成功
 *   2. 超限报备（大额）应得到 **HTTP 413** —— 而不是连接被静默撕断
 *   3. 探测前后 manifest 的服务数一致（我们不留垃圾）
 *   4. a2a-gateway 是否在 manifest 里、带了几个方法（② 的前置）
 *
 * 退出码 0 = 全部符合；1 = 有不符合项。
 *
 * 说明：探测从回环发起，node agent 只接受回环的报备；用完会 DELETE 掉自己。
 */
import { setTimeout as sleep } from 'node:timers/promises';

const args = process.argv.slice(2);
const nodeUrl = args.includes('--node') ? args[args.indexOf('--node') + 1] : 'http://127.0.0.1:36908';
const PROBE_ID = `l0-registration-probe-${Date.now()}`;

/** 造一个合法的 service entry，方法数量由 n 决定（用来把报备体撑大）。 */
function buildEntry(methodCount) {
  const methods = {};
  for (let i = 0; i < methodCount; i++) {
    methods[`probe_method_${i}`] = {
      description: `探测用方法 ${i}`,
      parameters: {
        type: 'object',
        properties: { p: { type: 'string', description: 'x'.repeat(400) } },
        required: ['p'],
      },
    };
  }
  return {
    id: PROBE_ID,
    kind: 'generic',
    version: '0.0.0-l0-probe',
    port: 36999,
    execution: 'http',
    reachability: 'localhost',
    lifecycle: { status: 'running' },
    capabilities: [],
    methods,
  };
}

async function postJson(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(`${nodeUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    return { ok: true, status: res.status, text: text.slice(0, 300) };
  } catch (err) {
    // 连接被撕断 / 超时 —— 这正是「静默断连」的形态
    return { ok: false, error: err?.name === 'AbortError' ? 'timeout' : (err?.cause?.code ?? err?.message) };
  } finally {
    clearTimeout(timer);
  }
}

async function deleteProbe() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    await fetch(`${nodeUrl}/services/${encodeURIComponent(PROBE_ID)}`, { method: 'DELETE', signal: controller.signal });
  } catch { /* 清理失败不算失败项，下面靠 manifest 计数兜底 */ } finally { clearTimeout(timer); }
}

async function manifestServices() {
  try {
    const res = await fetch(`${nodeUrl}/manifest`);
    const d = await res.json();
    return d.services ?? [];
  } catch { return null; }
}

const results = [];
const check = (pass, label, detail = '') => {
  results.push({ pass, label, detail });
  console.log(`  ${pass ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
};

console.log(`探针目标: ${nodeUrl}`);
console.log(`探测 id:  ${PROBE_ID}\n`);

const before = await manifestServices();
console.log('【1】限内报备（5 个方法）应成功');
const small = await postJson('/services', buildEntry(5));
check(small.ok && small.status === 201, '小额报备返回 201', small.ok ? `status=${small.status}` : `连接失败：${small.error}`);

console.log('\n【2】超限报备（2000 个方法，> 64 KiB）应得到 413，而不是连接被撕断');
const big = await postJson('/services', buildEntry(2000));
if (!big.ok) {
  check(false, '超限报备应返回 413', `连接被撕断（${big.error}）——这是 §6 禁止的「静默断连」`);
} else if (big.status === 413) {
  check(true, '超限报备返回 413', big.text);
} else {
  check(false, '超限报备应返回 413', `实际 status=${big.status} ${big.text}`);
}

console.log('\n【3】探测不留垃圾');
await deleteProbe();
await sleep(500);
const after = await manifestServices();
if (before === null || after === null) {
  check(false, 'manifest 可读');
} else {
  const cleaned = !after.some((s) => s.id === PROBE_ID);
  check(cleaned, '探测服务已注销', `报备前后服务数 ${before.length} → ${after.length}`);
}

console.log('\n【4】② 的前置：a2a-gateway 是否在 manifest 里');
const services = after ?? (await manifestServices()) ?? [];
const gw = services.find((s) => s.id === 'a2a-gateway');
if (!gw) {
  check(false, 'a2a-gateway 在 manifest 里', '不在——① 未生效，或报备体仍超限');
} else {
  const n = Object.keys(gw.methods ?? {}).length;
  check(n > 0, 'a2a-gateway 在 manifest 里', `${n} 个方法`);
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${failed.length === 0 ? '✓ 全部符合 §6 的要求' : `✗ ${failed.length} 项不符合`}`);
process.exit(failed.length === 0 ? 0 : 1);

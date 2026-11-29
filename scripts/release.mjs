#!/usr/bin/env node
/**
 * 发布 @1agents/dreammate-network：**tag 驱动，tag 与 npm 同频**。
 *
 * 背景：`.github/workflows/publish.yml` 早就在「推 v* tag」时自动 `npm publish`，
 * 并且强制校验 tag 上的版本号 == package.json 的版本号（对不上直接失败）。
 * 所以 **tag 就是发布事件本身**：
 *
 *   推 v0.7.0 tag  ──►  CI 自动 npm publish 0.7.0
 *        │
 *        └──────────►  tag v0.7.0 就在同一个 commit 上
 *
 * 二者由同一个动作产生，不需要「发布完再补一个 tag」，也就不会漂。
 *
 * 用法：
 *   node scripts/release.mjs release   预检 → 打 tag → 推送 → 等 CI 发版 → 验证 npm
 *   node scripts/release.mjs tag       只补 tag（幂等：已有就跳过；用于回填）
 *   node scripts/release.mjs check     校验 git tag 序列与 npm 已发布版本是否对齐
 *
 * 版本号不在这里 bump——版本号是协议内容，应该走 PR 评审后并进 main，
 * 再由 `release` 打 tag 触发发布。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REGISTRY = 'https://registry.npmjs.org';
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const NAME = pkg.name;
const VERSION = pkg.version;
const TAG = `v${VERSION}`;

// 本机 ~/.npm 缓存里有 root 拥有的文件，npm 写不进去会 EPERM。
// 这里只用 npm 做只读查询，换到临时缓存目录最省事。
const NPM_ENV = { ...process.env, npm_config_cache: path.join(os.tmpdir(), 'npm-cache-release') };

/* ---------------------------------- 工具 ---------------------------------- */

function run(command, args, options = {}) {
  try {
    const stdout = execFileSync(command, args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...options,
    });
    return { ok: true, stdout: stdout.trim() };
  } catch (error) {
    return {
      ok: false,
      stdout: (error.stdout ?? '').toString().trim(),
      stderr: (error.stderr ?? error.message ?? '').toString().trim(),
    };
  }
}

const git = (...args) => run('git', args);
const npmView = (...args) => run('npm', ['view', ...args, `--registry=${REGISTRY}`], { env: NPM_ENV });

function die(message, detail) {
  console.error(`\n✗ ${message}`);
  if (detail) console.error(detail);
  process.exit(1);
}

function step(message) {
  console.log(`\n▸ ${message}`);
}

function ok(message) {
  console.log(`  ✓ ${message}`);
}

/** npm 上是否已经有这个版本。 */
function publishedOnNpm(version) {
  const result = npmView(`${NAME}@${version}`, 'version');
  return result.ok && result.stdout.includes(version);
}

/** npm 上该包的所有已发布版本。 */
function publishedVersions() {
  const result = npmView(NAME, 'versions', '--json');
  if (!result.ok) return [];
  try {
    const parsed = JSON.parse(result.stdout);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

/* --------------------------------- 预检 ---------------------------------- */

function preflight({ allowPublished = false } = {}) {
  step('预检');

  // 1. 两处版本号必须一致（test/schemas.test.js 也钉着这条）
  const types = fs.readFileSync(path.join(ROOT, 'typescript', 'types.ts'), 'utf8');
  const declared = types.match(/export const PROTOCOL_VERSION = "([^"]+)"/)?.[1];
  if (declared !== VERSION) {
    die(`PROTOCOL_VERSION（${declared}）与 package.json（${VERSION}）不一致`, '改完再发布——两个版本号会让人永远猜不准该看哪个');
  }
  ok(`版本号一致：${VERSION}`);

  // 2. 不能带着未提交的改动发布
  const dirty = git('status', '--porcelain', '--untracked-files=no');
  if (dirty.ok && dirty.stdout) {
    die('工作区有未提交的改动', dirty.stdout);
  }
  ok('工作区干净');

  // 3. 必须在 main 上，且与 origin/main 一致
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (!branch.ok || branch.stdout !== 'main') {
    die(`当前不在 main 分支（${branch.stdout || '未知'}）`, '先合并 PR 再发版');
  }
  const head = git('rev-parse', 'HEAD');
  const remote = git('rev-parse', 'origin/main');
  if (!head.ok || !remote.ok || head.stdout !== remote.stdout) {
    die('本地 HEAD 与 origin/main 不一致', '先 git push');
  }
  ok(`main 与 origin/main 一致（${head.stdout.slice(0, 8)}）`);

  // 4. 类型与测试
  const typecheck = run('npm', ['run', '--silent', 'typecheck'], { env: NPM_ENV });
  if (!typecheck.ok) die('typecheck 没过', typecheck.stderr);
  ok('typecheck 通过');

  const test = run('npm', ['test'], { env: NPM_ENV });
  if (!test.ok) die('测试没过', test.stdout.split('\n').slice(-25).join('\n'));
  const summary = test.stdout.match(/# pass (\d+)\n# fail (\d+)/);
  ok(`测试通过（${summary ? `${summary[1]} 通过 / ${summary[2]} 失败` : '见 npm test'}）`);

  // 5. 版本不能已经发过（回填场景可放宽）
  if (!allowPublished && publishedOnNpm(VERSION)) {
    die(`${NAME}@${VERSION} 已经在 npm 上`, '要发新版本请先 bump 版本号；只想补 tag 就用 `release.mjs tag`');
  }
  ok(allowPublished ? '（跳过已发布检查）' : `npm 上还没有 ${VERSION}`);

  // 6. tag 不能已经存在
  const localTag = git('rev-parse', '--verify', '--quiet', `refs/tags/${TAG}`);
  if (localTag.ok && localTag.stdout) {
    die(`本地已有 tag ${TAG}`, '换个版本号，或用 `release.mjs tag` 检查一致性');
  }
  const remoteTag = git('ls-remote', '--tags', 'origin', `refs/tags/${TAG}`);
  if (remoteTag.ok && remoteTag.stdout.trim()) {
    die(`远端已有 tag ${TAG}`, '换个版本号，或用 `release.mjs tag` 检查一致性');
  }
  ok(`tag ${TAG} 尚不存在`);
}

/* ------------------------------- 打 tag / 推送 ------------------------------ */

function createAndPushTag() {
  step(`打 tag ${TAG}`);
  const annotated = git('tag', '-a', TAG, '-m', `${TAG}`);
  if (!annotated.ok) die('创建 tag 失败', annotated.stderr);
  ok(`已创建 annotated tag ${TAG}`);

  const pushed = git('push', 'origin', TAG);
  if (!pushed.ok) die('推送 tag 失败', pushed.stderr);
  ok('已推送到 origin');
}

/* --------------------------- 等 CI 发布并验证 npm -------------------------- */

function sleep(ms) {
  execFileSync('sleep', [String(Math.ceil(ms / 1000))]);
}

function findPublishRun(tag) {
  const result = run('gh', ['run', 'list', '--workflow=publish.yml', '--limit', '10', '--json', 'databaseId,headBranch,status,conclusion,event']);
  if (!result.ok) return null;
  try {
    const runs = JSON.parse(result.stdout);
    return runs.find((r) => r.headBranch === tag) ?? null;
  } catch {
    return null;
  }
}

async function waitForPublish(tag, timeoutMs = 15 * 60 * 1000) {
  step(`等 CI 发布 ${tag}`);

  const deadline = Date.now() + timeoutMs;
  // 注意：别用 run 当局部变量名——它会遮住下面的 run() 工具函数（栽过）。
  let workflowRun = null;
  while (Date.now() < deadline) {
    workflowRun = findPublishRun(tag);
    if (workflowRun) break;
    sleep(8000);
  }
  if (!workflowRun) {
    console.log(`  ! 没找到 ${tag} 的 publish run，可能是 Actions 未启用或 workflow 名不同`);
    console.log(`    去 Actions 页面确认：https://github.com/scottzx/${NAME.replace('@1agents/', '')}/actions`);
    return false;
  }
  ok(`run #${workflowRun.databaseId}（${workflowRun.status}）`);

  while (Date.now() < deadline) {
    const view = run('gh', ['run', 'view', String(workflowRun.databaseId), '--json', 'status,conclusion']);
    if (view.ok) {
      const state = JSON.parse(view.stdout);
      if (state.status === 'completed') {
        if (state.conclusion === 'success') {
          ok(`CI 发布成功`);
          return true;
        }
        die(`CI 发布失败（conclusion=${state.conclusion}）`, `看日志：gh run view ${workflowRun.databaseId} --log-failed`);
      }
    }
    sleep(10000);
  }
  console.log('  ! 等超时了，去 Actions 页面看结果');
  return false;
}

async function verifyOnNpm(version, timeoutMs = 5 * 60 * 1000) {
  step(`验证 npm 上能看到 ${NAME}@${version}`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (publishedOnNpm(version)) {
      ok(`npm 上已有 ${NAME}@${version}`);
      return true;
    }
    sleep(10000);
  }
  die(`npm 上还看不到 ${NAME}@${version}`, 'registry 传播有延迟，稍后用 `release.mjs check` 复查');
}

/* --------------------------------- 命令 ---------------------------------- */

async function commandRelease() {
  preflight();
  createAndPushTag();
  console.log('\n  tag 已推送，CI 会自动 npm publish（带 provenance）。');
  const published = await waitForPublish(TAG);
  if (!published) {
    console.log('\n未确认发布结果。tag 已经推上去了——不要重复推，先去 Actions 看 run 状态。');
    process.exit(1);
  }
  await verifyOnNpm(VERSION);
  console.log(`\n✓ ${NAME}@${VERSION} 已发布，tag ${TAG} 与它同频。`);
}

function commandTag() {
  step(`检查并补 tag ${TAG}`);
  const localTag = git('rev-parse', '--verify', '--quiet', `refs/tags/${TAG}`);
  const remoteTag = git('ls-remote', '--tags', 'origin', `refs/tags/${TAG}`);

  if (remoteTag.ok && remoteTag.stdout.trim()) {
    ok(`远端已有 ${TAG}，跳过`);
  } else if (localTag.ok && localTag.stdout) {
    const head = git('rev-parse', 'HEAD');
    if (localTag.stdout !== head.stdout) {
      die(`本地 tag ${TAG} 指向 ${localTag.stdout.slice(0, 8)}，与 HEAD（${head.stdout.slice(0, 8)}）不一致`, '这通常意味着 tag 打错了版本');
    }
    const pushed = git('push', 'origin', TAG);
    if (!pushed.ok) die('推送 tag 失败', pushed.stderr);
    ok(`已推送本地 ${TAG}`);
  } else {
    const created = git('tag', '-a', TAG, '-m', `${TAG}`);
    if (!created.ok) die('创建 tag 失败', created.stderr);
    const pushed = git('push', 'origin', TAG);
    if (!pushed.ok) die('推送 tag 失败', pushed.stderr);
    ok(`已创建并推送 ${TAG}`);
  }

  if (publishedOnNpm(VERSION)) {
    ok(`npm 上已有 ${VERSION}，与 tag 同频`);
  } else {
    console.log(`  ! npm 上还没有 ${VERSION}——tag 已推，CI 会自动发布它`);
  }
}

function commandCheck() {
  step(`检查 ${NAME} 的 tag 与 npm 版本是否对齐`);
  const versions = publishedVersions();
  const tags = git('tag').stdout.split('\n').map((t) => t.trim()).filter(Boolean);
  const tagVersions = new Set(tags.map((t) => t.replace(/^v/, '')));

  let drift = 0;
  for (const version of versions) {
    if (tagVersions.has(version)) {
      ok(`${version}：有 tag v${version}`);
    } else {
      console.log(`  ✗ ${version}：npm 上有，但缺 tag v${version}`);
      drift += 1;
    }
  }
  for (const tag of tags) {
    const version = tag.replace(/^v/, '');
    if (!versions.includes(version)) {
      console.log(`  ✗ ${tag}：有 tag，但 npm 上没有这个版本`);
      drift += 1;
    }
  }
  if (drift === 0) {
    console.log('\n✓ 完全对齐');
  } else {
    console.log(`\n${drift} 处不一致。补 tag 用：node scripts/release.mjs tag`);
  }
  process.exit(drift === 0 ? 0 : 1);
}

const command = process.argv[2] ?? 'release';
if (command === 'release') await commandRelease();
else if (command === 'tag') commandTag();
else if (command === 'check') commandCheck();
else {
  console.error(`未知命令：${command}（可用：release | tag | check）`);
  process.exit(1);
}

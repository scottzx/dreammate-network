# 决议：不做自建 Remote 中转服务

> 日期：2026-12-15
> 状态：**已决议（不做）**
> 范围：是否自建公网中转服务器，供 DSH Remote 使用
> 参与：产品负责人、lead（技术调研）
>
> 本文件是 `dreammate-remote` 仓 `docs/decisions/2026-12-15-no-self-hosted-relay.md` 的同源副本。
> 放在本仓是因为它是**跨仓决策**（影响插件业务方向），不是 remote 仓的内部实现细节。

## 一、结论

**不做自建中转。**

我们自己的远程访问需求已经由 Tailscale 满足；做中转对插件业务是**成本中心**，不是护城河。资源应投入「让插件连接更好用」，而不是「替用户扛流量」。

原计划的「给最小 Server 补 `device-pairing v1`」**暂停，不排期**。仓库与分支保留，作为未来可能的技术储备。

## 二、背景

起因是一个具体场景：希望在**特斯拉车机浏览器**里输入一个公网网址，就能操作办公室的 Mac。

由此引出的担心是：网址既然能给别人，就能被暴力破解或窃取；希望鉴权能绑定设备密钥（类似 passkey），而不是明文密码。

进一步演化为一个产品问题：**既然 DSH 已内置一套配对机制，我们做中转服务器是不是很轻松？值不值得做成服务？**

## 三、核实的事实

以下均为实机核实，非推断。

### 3.1 「官方」不是 DSH 官方

| 事实 | 证据 |
|---|---|
| DSH 官方**没有任何中转基础设施** | 官方 397 个依赖包中，`relay`/`turn`/`webrtc`/`stun`/`rtc` 相关为 **0** |
| 官方只有本机浏览器登录 | `@deepseek-ai/dsh-client-remote-connection` 自述："QR login, private login links, and owner-approved browser pairing" |
| `dsh.r2049.cn` 是第三方商业服务 | 上游仓库 `liguobao/ds-harness-remote`，作者 `codelover@qq.com` |

⇒ **「等官方更新中转」这个假设不成立**——官方目前连远程访问方向都没做。

### 3.2 两套「配对」是不同层的东西

| | DSH 内置配对 | `device-pairing v1`（remote 仓协议） |
|---|---|---|
| 跑在哪 | **Host 本机**（`/pairing/*`） | **中转 Server**（`/api/v1/device-pairing/*`） |
| 解决什么 | 浏览器怎么登录到**这一台** Host | 手机怎么**注册到中转**并拿凭证 |
| 谁批准 | 另一台已登录设备 | 电脑本机输 8 位码 |
| 需要中转 | ❌ 不需要 | ✅ 必须有 |
| 客户端 | 任意浏览器 | 只有 DSH-Go |

实测：`POST /pairing/request` 在 `:3466` 与 `:3471` 均返回 400（端点存在，参数不全），**跑在 Host 本机，与中转无关**。

⇒ 「既然内置了配对，做中转就轻松」**推论不成立**——内置那套恰恰是**不需要中转**就能用的。

### 3.3 内置配对实测可用

```json
POST /pairing/request →
{
  "id": "<uuid>",
  "code": "<8 位配对码>",
  "authority": "http://scott-mac.tailfb4720.ts.net:3080",
  "expiresInMs": 300000,
  "pollIntervalMs": 2000
}
```

- 配对码字符集 `^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$`——**去掉了 0/1/I/O 防看错**
- 有效期 5 分钟，轮询间隔 2 秒
- 流程（页面原文）：「申请后，在另一台已登录设备的『设置 → 远程连接』核对配对码并批准，此设备将自动登录。」

**这不是密码，是带外人工确认。** 已满足「不要明文密码」的要求。

### 3.4 域名信任是硬约束

```
Host: scott-mac.tailfb4720.ts.net:3080  ?login=qr  →  200
Host: dsh.example.com                   ?login=qr  →  403
```

DSH 只认 `trustedHosts` 中的域名。想让车机用公网域名访问，必须把该域名加入 `trustedHosts`。

### 3.5 服务端能力分层是刻意的

- 官方托管服务 `dsh.r2049.cn` 的 `/api/v1/auth/oauth/providers` 返回：
  `capabilities: { devicePairing: "dsh-pairing-v1", devicePairingQr: "fragment-ticket-v1" }`
- 开源最小 `apps/server`：本地 checkout 与 upstream `v0.6.11` 均 **grep 命中 0**
- 协议文档第 3 行明写：「本仓库最小自部署 Server 不提供此能力」

⇒ 这是**故意的产品分层**：闭源 Server 是上游作者的商业护城河。

## 四、讨论过的方案

| 方案 | 设备绑定强度 | 暴露面 | 成本 | 结论 |
|---|---|---|---|---|
| A. Tailscale + 收紧 ACL | ✅ WireGuard 密钥（Secure Enclave，不可导出） | tailnet 内 | 分钟级 | **已够用** |
| B. 公网域名 + DSH 内置配对 | ⚠️ 人工批准 | 常开但需人工确认 | 半天 | 可选，暂不做 |
| C. WebAuthn / passkey | ✅ Secure Enclave | 取决于入口 | 1~2 天 | 不做 |
| D. 自建中转 + device-pairing v1 | ✅ X25519 软密钥 | 中转全量转发 | 1~2 天 + 持续带宽 | **不做** |

### 关于「浏览器伪造设备信息」

浏览器**故意不暴露**硬件 ID（IMEI、序列号、MAC）。JS 能读到的一切（UA、屏幕、时区、Canvas 指纹）**均可伪造**。

⇒ 「浏览器登录 + 设备唯一 ID 鉴权」这条路**不成立**，不是实现问题，是能力边界。真正的设备绑定只能来自：Tailscale 的 WireGuard 密钥，或 WebAuthn 的硬件私钥。

## 五、为什么不做的三条理由

1. **自己的需求已满足** —— 家里连办公室的 Mac，Tailscale 已经跑通，手机在线、设备密钥不可导出。
2. **特斯拉场景是展示，不是需求** —— 使用频率极低，为它建常驻中转不划算。
3. **对插件业务是成本中心** —— Relay 模式下所有流量过我们的服务器，是持续成本；而上游作者手握闭源 Server，随时可能把能力下放开源，投入可能白费。

## 六、替代行动

不做中转，改为把「连接」做成插件体验的一部分：

1. **引导**：插件检测到未配置 Server 时，提示「用官方托管（推荐）」或「自建」，并给出清晰对比。
2. **一键自建**：提供脚本，用户在自己的 VPS 上 5 分钟跑起来。
3. **诊断**：连不上时明确区分是 DNS、证书、防火墙还是账号问题。

这三件事的收益/成本比，远高于自营中转。

## 七、重新评估的条件

出现以下任一情况，再考虑重启：

- 上游把 `device-pairing v1` 下放到开源 Server（我们的活就白干了）
- 大量用户反馈「连不上」，且诊断为中转缺失而非配置问题
- 出现明确的付费意愿（合规私有化、国内加速等）
- 官方 DSH 开始做中转（生态格局改变）

## 八、保留资产

- 仓库 `scottzx/dreammate-remote`（fork，`feat/dreammate-remote-pairing-v1` 分支）
- 已拉全 v0.6.11 基线，含协议文档 `docs/device-pairing-v1.md` 与互操作向量 `packages/protocol/fixtures/pairing/v1/proof.json`
- 若重启，从「向量对拍」开始，不要先写端点

## 九、附：现场数据（2026-12-15）

| 项 | 值 |
|---|---|
| 本机 DSH | `0.3.0-rc.2` |
| 官方依赖包数 | 397 |
| 中转相关官方包 | 0 |
| 内置配对 TTL | 300000 ms |
| 内置配对轮询 | 2000 ms |
| 非可信 Host | 403 |
| Tailscale Funnel | 策略未开放（`CapMap` 无 funnel 能力） |
| `ts.net` | 在 Public Suffix List 中（影响 WebAuthn rpId 取值） |
| 备用公网机 | `49.235.24.95`（nginx 1.29.8 + certbot，仅开 80/443） |

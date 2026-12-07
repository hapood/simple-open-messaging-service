import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  Cloud,
  HardDrive,
  KeyRound,
  Network,
  Wrench,
} from 'lucide-react';

export function DnsGuidePage() {
  const { i18n } = useTranslation();
  const isZh = i18n.language.toLowerCase().startsWith('zh');

  if (!isZh) {
    return (
      <div className="mx-auto max-w-4xl space-y-6 pb-8">
        <div className="space-y-2">
          <Link
            to="/deployment"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            <span>Back to Federation Setup</span>
          </Link>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">
              Domain, SRV &amp; DNS Token Setup Guide
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Using Cloudflare and <code>example.com</code> (identity domain) as
              an example to configure DNS, SRV, and API Token.
            </p>
          </div>
        </div>

        <section className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
          <div className="rounded-xl border bg-card p-3.5 space-y-1">
            <div className="font-semibold text-foreground">
              Identity Domain (<code>example.com</code>)
            </div>
            <p className="text-muted-foreground leading-relaxed">
              Your server&apos;s permanent federation identity (used in user IDs
              and the <code>_somfp._tcp.example.com</code> SRV record).
            </p>
          </div>
          <div className="rounded-xl border bg-card p-3.5 space-y-1">
            <div className="font-semibold text-foreground">
              Service Domain (default <code>example.com</code>)
            </div>
            <p className="text-muted-foreground leading-relaxed">
              The HTTPS endpoint clients and peers actually connect to. Can be
              split (e.g. <code>chat.example.com</code>) in Advanced mode.
            </p>
          </div>
          <div className="rounded-xl border bg-card p-3.5 space-y-1">
            <div className="font-semibold text-foreground">
              LAN Domain (<code>lan.example.com</code>)
            </div>
            <p className="text-muted-foreground leading-relaxed">
              Optional private LAN/VPN entry to bypass NAT hairpinning issues
              and isolate Admin Console from the public internet.
            </p>
          </div>
        </section>

        <section className="space-y-3 rounded-xl border bg-card p-5">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Cloud className="size-4 text-sky-600 dark:text-sky-400" />
            <span>
              1. Point Your Service &amp; LAN Domains (A / AAAA or CNAME)
            </span>
          </h2>
          <p className="text-sm text-muted-foreground">
            Choose the record type that matches your network — these are{' '}
            <strong>alternatives/combinations</strong>, not all required at
            once:
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            <li>
              <strong>A / AAAA</strong>: Use <code>A</code> for public IPv4,{' '}
              <code>AAAA</code> for public IPv6 (add both for dual-stack).
            </li>
            <li>
              <strong>CNAME</strong>: If you already have a DDNS hostname
              (e.g. from Synology/QNAP/router), point a <code>CNAME</code> to it
              instead of managing A/AAAA manually (apex <code>@</code> CNAME
              requires CNAME flattening such as Cloudflare).
            </li>
          </ul>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-foreground">
                1) Primary Domain (Standard Mode: <code>example.com</code>)
              </div>
              <div className="overflow-x-auto rounded-lg border bg-muted/25">
                <table className="w-full text-left text-xs">
                  <thead className="border-b bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 font-medium">Name</th>
                      <th className="px-3 py-2 font-medium">Target / Value</th>
                      <th className="px-3 py-2 font-medium">Proxy</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y font-mono">
                    <tr>
                      <td className="px-3 py-2">A</td>
                      <td className="px-3 py-2">example.com (@)</td>
                      <td className="px-3 py-2">&lt;your-public-ipv4&gt;</td>
                      <td className="px-3 py-2">DNS only</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2">AAAA</td>
                      <td className="px-3 py-2">example.com (@)</td>
                      <td className="px-3 py-2">&lt;your-public-ipv6&gt;</td>
                      <td className="px-3 py-2">DNS only</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2">CNAME</td>
                      <td className="px-3 py-2">example.com (@)</td>
                      <td className="px-3 py-2">&lt;your-ddns-hostname&gt;</td>
                      <td className="px-3 py-2">DNS only</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-foreground">
                2) LAN Domain (Optional, if LAN access is enabled:{' '}
                <code>lan.example.com</code>)
              </div>
              <div className="overflow-x-auto rounded-lg border bg-muted/25">
                <table className="w-full text-left text-xs">
                  <thead className="border-b bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 font-medium">Name</th>
                      <th className="px-3 py-2 font-medium">Target / Value</th>
                      <th className="px-3 py-2 font-medium">Proxy</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y font-mono">
                    <tr>
                      <td className="px-3 py-2">A</td>
                      <td className="px-3 py-2">lan.example.com</td>
                      <td className="px-3 py-2">&lt;your-lan-or-vpn-ip&gt;</td>
                      <td className="px-3 py-2">DNS only</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-foreground">
                3) Separate Service Domain (Optional, Advanced Mode:{' '}
                <code>chat.example.com</code>)
              </div>
              <div className="overflow-x-auto rounded-lg border bg-muted/25">
                <table className="w-full text-left text-xs">
                  <thead className="border-b bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 font-medium">Name</th>
                      <th className="px-3 py-2 font-medium">Target / Value</th>
                      <th className="px-3 py-2 font-medium">Proxy</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y font-mono">
                    <tr>
                      <td className="px-3 py-2">A / AAAA / CNAME</td>
                      <td className="px-3 py-2">chat.example.com</td>
                      <td className="px-3 py-2">
                        &lt;your-public-ip-or-ddns&gt;
                      </td>
                      <td className="px-3 py-2">DNS only</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Keep Cloudflare Proxy set to <strong>DNS only (gray cloud)</strong>{' '}
            unless using Cloudflare Tunnel in Reverse Proxy mode.
          </p>
        </section>

        <section className="space-y-3 rounded-xl border bg-card p-5">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <HardDrive className="size-4 text-sky-600 dark:text-sky-400" />
            <span>
              2. Publish the Federation SRV Record (Required for 443 &amp;
              Custom Ports)
            </span>
          </h2>
          <p className="text-sm text-muted-foreground">
            Federation discovery always queries{' '}
            <code>_somfp._tcp.example.com</code> under your{' '}
            <strong>identity domain</strong> —{' '}
            <strong>there is no implicit port 443 fallback</strong>. Even on
            port <code>443</code>, you must publish this SRV record:
          </p>
          <div className="overflow-x-auto rounded-lg border bg-muted/25">
            <table className="w-full text-left text-xs">
              <thead className="border-b bg-muted/40 text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 font-medium">Full Record Name</th>
                  <th className="px-3 py-2 font-medium">Priority / Weight</th>
                  <th className="px-3 py-2 font-medium">Port</th>
                  <th className="px-3 py-2 font-medium">Target</th>
                </tr>
              </thead>
              <tbody className="divide-y font-mono">
                <tr>
                  <td className="px-3 py-2">SRV</td>
                  <td className="px-3 py-2">_somfp._tcp.example.com</td>
                  <td className="px-3 py-2">10 / 0</td>
                  <td className="px-3 py-2">443 (or 7667)</td>
                  <td className="px-3 py-2">example.com</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            In Cloudflare&apos;s Name field, entering <code>_somfp._tcp</code>{' '}
            automatically expands to <code>_somfp._tcp.example.com</code>.
            Target must be a hostname (never a raw IP), and Port must match your
            externally reachable HTTPS port.
          </p>
        </section>

        <section className="space-y-3 rounded-xl border bg-card p-5">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <KeyRound className="size-4 text-sky-600 dark:text-sky-400" />
            <span>
              3. HTTP-01 vs DNS-01 &amp; Cloudflare API Token
            </span>
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
            <div className="rounded-lg border bg-muted/20 p-3 space-y-1">
              <div className="font-semibold text-foreground">
                ACME HTTP-01 (VPS only)
              </div>
              <p className="text-muted-foreground leading-relaxed">
                Verifies domain ownership over public port <code>80</code>. Zero
                DNS credentials needed, but requires port 80 open and cannot
                issue certificates for private LAN domains.
              </p>
            </div>
            <div className="rounded-lg border bg-muted/20 p-3 space-y-1">
              <div className="font-semibold text-foreground">
                ACME DNS-01 (NAS / VPS / LAN)
              </div>
              <p className="text-muted-foreground leading-relaxed">
                Verifies via temporary DNS TXT records using your DNS provider
                API. <strong>No port 80 required</strong> and supports trusted
                certificates for <code>lan.example.com</code>.
              </p>
            </div>
          </div>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
            <li>
              Open Cloudflare Dashboard → avatar (top right) →{' '}
              <strong>My Profile → API Tokens</strong>.
            </li>
            <li>
              Click <strong>Create Token</strong> → choose the{' '}
              <strong>Edit zone DNS</strong> template.
            </li>
            <li>
              Under <strong>Zone Resources</strong>, select{' '}
              <code>Include → Specific zone → your domain</code>.
            </li>
            <li>
              Click <strong>Continue to summary → Create Token</strong> and
              paste the token into Federation Setup.
            </li>
          </ol>
        </section>

        <section className="space-y-3 rounded-xl border bg-card p-5">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Network className="size-4 text-sky-600 dark:text-sky-400" />
            <span>
              4. LAN Split-Horizon &amp; Admin Isolation (lan.example.com)
            </span>
          </h2>
          <p className="text-sm text-muted-foreground">
            Useful for <strong>NAS / home networks</strong> where routers lack{' '}
            <strong>NAT hairpinning (loopback)</strong> so LAN devices cannot
            reach the public domain, or when you want LAN traffic to stay local.
          </p>
          <p className="text-sm text-muted-foreground">
            <strong>Admin Console LAN-Only Isolation:</strong> When enabled,
            accessing <code>/admin/</code> on your public identity or service
            domain (e.g. <code>example.com/admin/</code>) returns{' '}
            <code>403 Forbidden</code>. Only <code>lan.example.com/admin/</code>{' '}
            (reachable inside your LAN or VPN) can access the Admin Console,
            protecting it from public internet attacks.
          </p>
        </section>

        <section className="space-y-3 rounded-xl border bg-card p-5">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Wrench className="size-4 text-sky-600 dark:text-sky-400" />
            <span>5. Local Only &amp; Advanced (Reverse Proxy)</span>
          </h2>
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
            <li>
              <strong>Local Only:</strong> Uses a self-signed certificate and
              private IP access. No public domain, DNS, or SRV records are
              needed, and federation is disabled.
            </li>
            <li>
              <strong>Advanced (Reverse Proxy):</strong> Your external proxy
              (Nginx, Cloudflare Tunnel, Frp, etc.) terminates TLS and forwards
              traffic to this server&apos;s local service port. To join
              federation, still publish the A/AAAA/CNAME and{' '}
              <code>_somfp._tcp.example.com</code> SRV record pointing to your
              proxy&apos;s public hostname and port.
            </li>
          </ul>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-8">
      <div className="space-y-2">
        <Link
          to="/deployment"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
          <span>返回联邦配置</span>
        </Link>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            域名、SRV 与 DNS Token 配置说明
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            以 Cloudflare 和 <code>example.com</code>（身份域名）为例，一步步完成域名解析、SRV
            记录与 DNS API Token 配置。
          </p>
        </div>
      </div>

      {/* 域名概念速览 */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
        <div className="rounded-xl border bg-card p-3.5 space-y-1">
          <div className="font-semibold text-foreground">
            身份域名（<code>example.com</code>）
          </div>
          <p className="text-muted-foreground leading-relaxed">
            服务器的联邦唯一身份，用于用户 ID 归属以及发布联邦 SRV 记录（
            <code>_somfp._tcp.example.com</code>）。
          </p>
        </div>
        <div className="rounded-xl border bg-card p-3.5 space-y-1">
          <div className="font-semibold text-foreground">
            服务访问域名（默认 <code>example.com</code>）
          </div>
          <p className="text-muted-foreground leading-relaxed">
            客户端与联邦对端实际建立 HTTPS 连接的地址；若需拆分（如{' '}
            <code>chat.example.com</code>），可在「高级域名配置」中单独指定。
          </p>
        </div>
        <div className="rounded-xl border bg-card p-3.5 space-y-1">
          <div className="font-semibold text-foreground">
            内网域名（<code>lan.example.com</code>）
          </div>
          <p className="text-muted-foreground leading-relaxed">
            可选的局域网直连域名，用于解决 NAS 环境 NAT 回流失效，并支持将管理台
            <code>/admin/</code> 隔离在纯内网访问。
          </p>
        </div>
      </section>

      {/* 1. A / AAAA / CNAME */}
      <section className="space-y-3 rounded-xl border bg-card p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Cloud className="size-4 text-sky-600 dark:text-sky-400" />
          <span>
            1. 配置服务访问域名与内网域名解析（A / AAAA 或 CNAME，按自身情况选择）
          </span>
        </h2>
        <p className="text-sm text-muted-foreground">
          进入 Cloudflare 控制台 → 选择你的域名 →{' '}
          <strong>DNS → 记录 → 添加记录</strong>。以下记录为
          <strong>按需替代/组合关系</strong>，无需全部添加：
        </p>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>
            <strong>固定公网 IP / 自建 DDNS 更新 IP</strong>：有公网 IPv4 配{' '}
            <code>A</code> 记录；有公网 IPv6 可配 <code>AAAA</code>{' '}
            记录（双栈网络可同时配置 <code>A</code> + <code>AAAA</code>）。
          </li>
          <li>
            <strong>已有第三方 DDNS 域名</strong>（例如群晖 / 威联通 /
            路由器自带的 DDNS 域名）：直接添加一条 <code>CNAME</code>{' '}
            指向该 DDNS 域名即可替代 A/AAAA（若配在根域名 <code>@</code>{' '}
            上，需服务商支持 CNAME 展平，如 Cloudflare）。
          </li>
        </ul>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-foreground">
              ① 主域名解析（标准模式：<code>example.com</code>）
            </div>
            <div className="overflow-x-auto rounded-lg border bg-muted/25">
              <table className="w-full text-left text-xs">
                <thead className="border-b bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">类型</th>
                    <th className="px-3 py-2 font-medium">名称</th>
                    <th className="px-3 py-2 font-medium">目标值</th>
                    <th className="px-3 py-2 font-medium">代理状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y font-mono">
                  <tr>
                    <td className="px-3 py-2">A</td>
                    <td className="px-3 py-2">example.com（@）</td>
                    <td className="px-3 py-2">&lt;你的服务器公网 IPv4&gt;</td>
                    <td className="px-3 py-2">仅限 DNS（灰云）</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2">AAAA</td>
                    <td className="px-3 py-2">example.com（@）</td>
                    <td className="px-3 py-2">&lt;你的服务器公网 IPv6&gt;</td>
                    <td className="px-3 py-2">仅限 DNS（灰云）</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2">CNAME</td>
                    <td className="px-3 py-2">example.com（@）</td>
                    <td className="px-3 py-2">&lt;你的 DDNS 域名&gt;</td>
                    <td className="px-3 py-2">仅限 DNS（灰云）</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-foreground">
              ② 内网域名解析（启用局域网域名时：<code>lan.example.com</code>）
            </div>
            <div className="overflow-x-auto rounded-lg border bg-muted/25">
              <table className="w-full text-left text-xs">
                <thead className="border-b bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">类型</th>
                    <th className="px-3 py-2 font-medium">名称</th>
                    <th className="px-3 py-2 font-medium">目标值</th>
                    <th className="px-3 py-2 font-medium">代理状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y font-mono">
                  <tr>
                    <td className="px-3 py-2">A</td>
                    <td className="px-3 py-2">lan.example.com</td>
                    <td className="px-3 py-2">&lt;你的局域网 / VPN IP&gt;</td>
                    <td className="px-3 py-2">仅限 DNS（灰云）</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-foreground">
              ③ 独立服务访问域名（高级域名配置拆分时，如{' '}
              <code>chat.example.com</code>）
            </div>
            <div className="overflow-x-auto rounded-lg border bg-muted/25">
              <table className="w-full text-left text-xs">
                <thead className="border-b bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">类型</th>
                    <th className="px-3 py-2 font-medium">名称</th>
                    <th className="px-3 py-2 font-medium">目标值</th>
                    <th className="px-3 py-2 font-medium">代理状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y font-mono">
                  <tr>
                    <td className="px-3 py-2">A / AAAA / CNAME</td>
                    <td className="px-3 py-2">chat.example.com</td>
                    <td className="px-3 py-2">&lt;你的公网 IP 或 DDNS 域名&gt;</td>
                    <td className="px-3 py-2">仅限 DNS（灰云）</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          注意：Cloudflare 代理状态请保持 <strong>仅限 DNS（关闭橙色小云朵）</strong>
          ，除非使用 Cloudflare Tunnel 前置反向代理。
        </p>
      </section>

      {/* 2. SRV */}
      <section className="space-y-3 rounded-xl border bg-card p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <HardDrive className="size-4 text-sky-600 dark:text-sky-400" />
          <span>2. 配置联邦 SRV 记录（443 与自定义端口均必填）</span>
        </h2>
        <p className="text-sm text-muted-foreground">
          联邦协议始终通过查询 <code>_somfp._tcp.example.com</code>{' '}
          来发现节点，<strong>不会隐式回退到 443 端口</strong>
          。因此无论你使用标准 <code>443</code> 端口还是自定义端口（如{' '}
          <code>7667</code>），都必须在<strong>身份域名</strong>下添加一条 SRV
          记录：
        </p>
        <div className="overflow-x-auto rounded-lg border bg-muted/25">
          <table className="w-full text-left text-xs">
            <thead className="border-b bg-muted/40 text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">类型</th>
                <th className="px-3 py-2 font-medium">完整记录名（示例）</th>
                <th className="px-3 py-2 font-medium">优先级 / 权重</th>
                <th className="px-3 py-2 font-medium">端口</th>
                <th className="px-3 py-2 font-medium">目标（Target）</th>
              </tr>
            </thead>
            <tbody className="divide-y font-mono">
              <tr>
                <td className="px-3 py-2">SRV</td>
                <td className="px-3 py-2">_somfp._tcp.example.com</td>
                <td className="px-3 py-2">10 / 0</td>
                <td className="px-3 py-2">443（或 7667）</td>
                <td className="px-3 py-2">example.com</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">
          说明：在 Cloudflare 的“名称”栏填写 <code>_somfp._tcp</code>{' '}
          会自动补全为 <code>_somfp._tcp.example.com</code>。SRV
          记录只配置在身份域名下；目标（Target）必须填写已解析到本机的域名（不能直接填
          IP），端口必须与对外开放的 HTTPS 端口一致。
        </p>
      </section>

      {/* 3. HTTP-01 vs DNS-01 & Cloudflare Token */}
      <section className="space-y-3 rounded-xl border bg-card p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <KeyRound className="size-4 text-sky-600 dark:text-sky-400" />
          <span>3. HTTP-01 与 DNS-01 区别及 Cloudflare API Token 获取</span>
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
          <div className="rounded-lg border bg-muted/20 p-3 space-y-1">
            <div className="font-semibold text-foreground">
              ACME HTTP-01（仅 VPS 可用）
            </div>
            <p className="text-muted-foreground leading-relaxed">
              证书机构通过公网 <code>80</code>{' '}
              端口回访验证。优点是零配置、不需要 DNS 凭据；限制是必须开放公网
              80 端口，且无法为纯内网域名签发证书。
            </p>
          </div>
          <div className="rounded-lg border bg-muted/20 p-3 space-y-1">
            <div className="font-semibold text-foreground">
              ACME DNS-01（NAS / VPS / 内网域名）
            </div>
            <p className="text-muted-foreground leading-relaxed">
              通过 DNS 服务商 API 自动添加临时 TXT 记录验证。
              <strong>无需开放 80 端口</strong>，支持为{' '}
              <code>lan.example.com</code>{' '}
              签发受信任证书；需域名托管在支持的服务商并提供 API Token。
            </p>
          </div>
        </div>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
          <li>
            登录 Cloudflare 控制台 → 点击右上角头像 →{' '}
            <strong>我的个人资料（My Profile）→ API 令牌（API Tokens）</strong>。
          </li>
          <li>
            点击 <strong>创建令牌（Create Token）</strong>，选择模板{' '}
            <strong>编辑区域 DNS（Edit zone DNS）</strong>。
          </li>
          <li>
            在 <strong>区域资源（Zone Resources）</strong> 中选择{' '}
            <code>包括 → 特定区域 → 你的域名</code>（最小权限原则）。
          </li>
          <li>
            点击 <strong>继续以显示摘要 → 创建令牌</strong>，复制生成的 Token
            填入「联邦配置」页面的 <strong>API Token</strong> 输入框即可。
          </li>
        </ol>
      </section>

      {/* 4. LAN & Admin Isolation */}
      <section className="space-y-3 rounded-xl border bg-card p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Network className="size-4 text-sky-600 dark:text-sky-400" />
          <span>4. 局域网分流域名与管理台隔离（lan.example.com）</span>
        </h2>
        <p className="text-sm text-muted-foreground">
          主要用于 <strong>NAS / 家庭宽带环境</strong>：许多家用路由器不支持{' '}
          <strong>NAT 回流（Hairpinning / Loopback）</strong>
          ，导致内网设备无法通过公网域名访问家里的服务器；配置{' '}
          <code>lan.example.com</code>{' '}
          指向本机内网 IP（关闭小云朵，配合 DNS-01 签发正式证书），即可在局域网内稳定直连并跑满内网带宽。
        </p>
        <p className="text-sm text-muted-foreground">
          <strong>管理台仅允许局域网访问（防外网入侵）：</strong>
          开启该选项后，公网的<strong>身份域名与服务访问域名</strong>（如{' '}
          <code>example.com/admin/</code>、<code>chat.example.com/admin/</code>
          ）将直接返回 <code>403</code> 拒绝访问，
          <strong>仅允许通过内网域名 lan.example.com/admin/ 访问管理台</strong>
          ，避免管理入口暴露在公网被扫描或暴力破解。
        </p>
      </section>

      {/* 5. Local Only & Reverse Proxy */}
      <section className="space-y-3 rounded-xl border bg-card p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Wrench className="size-4 text-sky-600 dark:text-sky-400" />
          <span>5. 仅本地使用与高级用户（前置反向代理）</span>
        </h2>
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
          <li>
            <strong>仅本地使用</strong>：通过内网 IP 与内置自签证书访问，无需配置任何公网域名、DNS 或 SRV 记录，但无法接入公网联邦。
          </li>
          <li>
            <strong>高级用户（前置反向代理）</strong>：由前置 Nginx、Cloudflare Tunnel 或 Frp 等负责公网 HTTPS 与端口转发，本机仅监听一个固定服务端口；若需接入联邦，仍需按第 1、2 节配置指向前置反代公网入口的域名解析与{' '}
            <code>_somfp._tcp.example.com</code> SRV 记录。
          </li>
        </ul>
      </section>
    </div>
  );
}

/**
 * 模块 6 静态 + 纯逻辑验收（不需要 MySQL）。
 * 运行：node scripts/verify.mjs（或 pnpm verify）
 *
 * 覆盖：账本余额计算、报名校验链、退款/取消规则、投票窗口、
 * 状态机迁移、DDL/种子表一致性、双端路由能力名与 shared 声明一致。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
// esbuild 在 CI（pnpm 扁平提升）下位于 packages/shared/node_modules，
// 但本地 pnpm isolated 链接方式会把它放在 .pnpm 里，这里按优先级依次回退。
const ESBUILD_CANDIDATES = [
  path.join(ROOT, 'packages/shared/node_modules/esbuild'),
  path.join(ROOT, 'node_modules/esbuild'),
  'esbuild',
];
const esbuild = (() => {
  for (const candidate of ESBUILD_CANDIDATES) {
    try {
      return require(candidate);
    } catch {
      // 继续尝试下一个位置
    }
  }
  throw new Error('找不到 esbuild：请先在项目根目录执行 pnpm install');
})();

const sharedEntry = path.join(ROOT, 'packages/shared/src/index.ts');
const policyEntry = path.join(ROOT, 'apps/server/src/domain/policy.ts');
const cookieEntry = path.join(ROOT, 'apps/server/src/utils/cookies.ts');
const sessionEntry = path.join(ROOT, 'packages/shared/src/session/index.ts');

const bundle = await esbuild.build({
  stdin: {
    contents: `export * from ${JSON.stringify(sharedEntry)};\nexport * from ${JSON.stringify(policyEntry)};\nexport * from ${JSON.stringify(cookieEntry)};\nexport * from ${JSON.stringify(sessionEntry)};`,
    resolveDir: ROOT,
    sourcefile: 'verify-entry.ts',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  logLevel: 'silent',
  alias: { '@photo/shared': sharedEntry },
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, require);
const S = mod.exports;

// ---- 1) 账本：冻结 / 结算 / 释放 / 入账 / 出账，余额不足一律拒绝 ----
assert.deepEqual(S.computeBalanceAfter('FREEZE', 10000, 50000, 0), { availableCent: 40000, frozenCent: 10000, direction: 'FREEZE' });
assert.equal(S.computeBalanceAfter('FREEZE', 60000, 50000, 0), null);
assert.deepEqual(S.computeBalanceAfter('SETTLE', 10000, 40000, 10000), { availableCent: 40000, frozenCent: 0, direction: 'OUT' });
assert.deepEqual(S.computeBalanceAfter('UNFREEZE', 10000, 40000, 10000), { availableCent: 50000, frozenCent: 0, direction: 'UNFREEZE' });
assert.deepEqual(S.computeBalanceAfter('CREDIT', 5000, 0, 0), { availableCent: 5000, frozenCent: 0, direction: 'IN' });
assert.equal(S.computeBalanceAfter('DEBIT', 1, 0, 0), null);
assert.equal(S.computeBalanceAfter('FREEZE', 0, 10, 0), null);

// ---- 2) 报名校验链顺序：状态 → 可见性 → 余额 → 容量 ----
const now = new Date('2026-11-09T00:00:00.000Z');
const baseEvent = {
  status: 'REGISTRATION_OPEN', visibility: 'VIP',
  registrationOpenAt: '2026-11-01T00:00:00.000Z', registrationCloseAt: '2026-12-14T15:59:59.000Z',
};
const baseSession = {
  status: 'OPEN', startAt: '2026-12-15T07:00:00.000Z', endAt: '2026-12-15T08:00:00.000Z',
  capacity: 2, capacityUsed: 0,
};
const decide = (over = {}) => S.decideRegistration({
  event: { ...baseEvent, ...(over.event ?? {}) },
  session: { ...baseSession, ...(over.session ?? {}) },
  level: over.level ?? 'SVIP',
  priceCent: over.priceCent ?? 10000,
  hasBalance: over.hasBalance ?? true,
  availableCent: over.availableCent ?? 50000,
  now,
});
assert.equal(decide().ok, true);
assert.equal(decide({ event: { status: 'DRAFT' } }).reasonCode, S.BIZ_CODES.EVENT_NOT_OPEN);
assert.equal(decide({ session: { status: 'CLOSED' } }).reasonCode, S.BIZ_CODES.EVENT_NOT_OPEN);
assert.equal(decide({ level: 'NONE' }).reasonCode, S.BIZ_CODES.LEVEL_INSUFFICIENT);
assert.equal(decide({ availableCent: 5000 }).reasonCode, S.BIZ_CODES.BALANCE_INSUFFICIENT);
// 非会员不做余额校验，但等级可见性仍然生效
assert.equal(decide({ level: 'NONE', hasBalance: false, availableCent: 0 }).reasonCode, S.BIZ_CODES.LEVEL_INSUFFICIENT);
assert.equal(decide({ level: 'NONE', hasBalance: false, availableCent: 0, event: { visibility: 'PUBLIC' } }).ok, true);
// 候补已下线：满员一律直接拒绝，不存在任何「进入队列」的分支
assert.equal(decide({ session: { capacityUsed: 2 } }).reasonCode, S.BIZ_CODES.EVENT_FULL);
assert.equal(decide({ session: { capacityUsed: 1 } }).ok, true);
// 会员取价：SVIP 缺档回退 VIP，再回退公开价
assert.equal(S.pickPrice([{ level: 'PUBLIC', priceCent: 18900 }, { level: 'VIP', priceCent: 16900 }], 'SVIP'), 16900);
assert.equal(S.pickPrice([{ level: 'PUBLIC', priceCent: 18900 }], 'VIP'), 18900);

// ---- 3) 取消 / 退款 / 投票规则 ----
assert.equal(S.canCancel(24, '2026-12-20 10:00:00.000', now), true);
assert.equal(S.canCancel(24, '2026-11-09 12:00:00.000', now), false);
assert.equal(S.refundAmountOf(10000, 0), 10000);
assert.equal(S.refundAmountOf(10000, 0.1), 9000);
assert.equal(S.voteWindowOpen('2026-11-01 00:00:00.000', '2026-12-01 00:00:00.000', now), true);
assert.equal(S.voteWindowOpen('2026-12-02 00:00:00.000', '2026-12-05 00:00:00.000', now), false);

// ---- 4) 状态机 ----
assert.equal(S.canTransition(S.REGISTRATION_TRANSITIONS, 'WAITLISTED', 'EXPIRED'), true);
// 候补下线后历史行不得再回到活跃流程
assert.equal(S.canTransition(S.REGISTRATION_TRANSITIONS, 'WAITLISTED', 'OFFERED'), false);
assert.equal(S.canTransition(S.REGISTRATION_TRANSITIONS, 'OFFERED', 'CONFIRMED'), false);
assert.equal(S.canTransition(S.REGISTRATION_TRANSITIONS, 'REFUNDED', 'CONFIRMED'), false);
assert.equal(S.canTransition(S.REFUND_TRANSITIONS, 'REQUESTED', 'APPROVED'), true);
assert.throws(() => S.assertTransition(S.EVENT_TRANSITIONS, 'FINISHED', 'ONGOING'));
assert.equal(S.httpStatusFor(S.BIZ_CODES.LEVEL_INSUFFICIENT), 403);

// ---- 5) DDL ↔ 种子数据一致性 ----
const ddl = read('apps/server/src/migrations/001_init.sql')
  + read('apps/server/src/migrations/002_wechat_sessions_pricing.sql');
const tables = [...ddl.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
assert.equal(tables.length, 20, 'DDL 表数量（001 + 002）');
const seed = read('apps/server/src/seeds/001_seed.sql');
const seedTables = [...new Set([...seed.matchAll(/INSERT INTO (\w+)/g)].map((m) => m[1]))];
for (const t of seedTables) assert.ok(tables.includes(t), `种子引用了不存在的表: ${t}`);
assert.ok(seed.includes('$2a$12$'), '种子应包含 bcrypt 哈希');

// ---- 6) 双端路由 capability 名称与 shared 声明一致 ----
const declared = new Set(S.CAPABILITIES);
for (const p of ['apps/web/src/router/index.ts', 'apps/admin/src/router/index.ts']) {
  const src = read(p);
  const used = [...src.matchAll(/'([a-z]+:[a-z:+-]+)'/g)].map((m) => m[1]);
  for (const c of used) assert.ok(declared.has(c), `${p} 使用了未声明的 capability: ${c}`);
}

// ---- 7) 登录态与全局错误提示回归（本次修复的两个 bug）----
const webSession = read('apps/web/src/stores/session.ts');
const adminSession = read('apps/admin/src/stores/session.ts');
for (const [name, src] of [['web', webSession], ['admin', adminSession]]) {
  const bodyOf = (fn) =>
    src.match(new RegExp(`function ${fn}\\(\\)[^{]*\\{([\\s\\S]*?)\\}`))?.[1] ?? '';
  assert.ok(bodyOf('logout').includes('tokens.clear()'), `${name}: logout 才应清 token`);
  assert.ok(!bodyOf('resetState').includes('tokens.clear()'), `${name}: resetState 不能清 token`);
  assert.ok(src.includes('const reset = resetState;'), `${name}: 旧 reset 调用点须保持安全语义`);
}
for (const p of ['apps/web/src/views/LoginView.vue', 'apps/admin/src/views/LoginView.vue']) {
  const src = read(p);
  assert.ok(src.includes('session.resetState()'), `${p}: 登录后应只重置状态`);
  assert.ok(!src.includes('session.reset();'), `${p}: 不应再调用会清 token 的 reset`);
  assert.ok(src.includes('catch'), `${p}: 登录失败须中断流程`);
}
// 退出登录已从个人中心移到设置页（/settings），断言跟着走
for (const p of ['apps/web/src/views/SettingsView.vue', 'apps/admin/src/layouts/AdminLayout.vue']) {
  assert.ok(read(p).includes('session.logout()'), `${p}: 退出登录须清凭证`);
}
const httpClient = read('packages/shared/src/api/http.ts');
assert.ok(httpClient.includes('onError?: (error: AppError) => void'), 'HttpClientOptions 缺少 onError');
assert.ok(httpClient.includes('options.onError?.(appError)'), '请求失败未触发统一错误钩子');
for (const p of ['apps/web/src/api/index.ts', 'apps/admin/src/api/index.ts']) {
  assert.ok(read(p).includes('onError:'), `${p}: 未注入统一错误提示`);
}
assert.ok(read('apps/web/src/stores/ui.ts').includes('showToast'), '前台提示未用 Vant Toast');
assert.ok(read('apps/admin/src/stores/ui.ts').includes('ElMessage'), '后台提示未用 ElMessage');

// ---- 8) 方案 A：HttpOnly Cookie + 单域名 HTTPS / CSP ----
// Cookie 解析的运行时验证（不依赖 DB）
const fakeReq = { header: (name) => name === 'cookie' ? 'other=1; pc_access=abc%20def; pc_refresh=r1' : undefined };
assert.equal(S.readCookie(fakeReq, 'pc_access'), 'abc def', '应能解析并解码 access cookie');
assert.equal(S.readCookie(fakeReq, 'pc_refresh'), 'r1');
assert.equal(S.readCookie(fakeReq, 'missing'), null);
assert.equal(S.ACCESS_COOKIE, 'pc_access');
assert.equal(S.REFRESH_COOKIE, 'pc_refresh');
const domainTypes = read('packages/shared/src/types/domain.ts');
assert.ok(!domainTypes.includes('accessToken: string'), '登录响应体不应再含 accessToken');
assert.ok(!domainTypes.includes('refreshToken: string'), '刷新响应体不应再含 refreshToken');
const cookieUtil = read('apps/server/src/utils/cookies.ts');
assert.ok(cookieUtil.includes('ACCESS_COOKIE') && cookieUtil.includes('REFRESH_COOKIE'));
const authService = read('apps/server/src/modules/auth/service.ts');
assert.ok(authService.includes('setAuthCookies') && authService.includes('httpOnly: true'));
assert.ok(authService.includes('clearAuthCookies'));
const authGuard = read('apps/server/src/middleware/auth.ts');
assert.ok(authGuard.includes('readCookie(req, ACCESS_COOKIE)'), '认证中间件须读 access cookie');
assert.ok(read('apps/server/src/app.ts').includes('allowedOrigins'), '须有 Origin/CSRF 白名单校验');
for (const p of ['apps/web/src/api/index.ts', 'apps/admin/src/api/index.ts']) {
  const src = read(p);
  assert.ok(src.includes('withCredentials: true'), `${p}: 须携带 Cookie`);
  assert.ok(src.includes('getAccessToken: () => null'), `${p}: 前端不得再注入 Bearer`);
  assert.ok(!src.includes('localStorage.setItem(ACCESS_KEY)'), `${p}: 不得再存 token`);
}
const nginxConf = read('deploy/nginx.conf');
assert.ok(nginxConf.includes('location /admin/'), 'Nginx 须分发后台子路径');
assert.ok(nginxConf.includes('Content-Security-Policy'), 'Nginx 须下发 CSP');
const compose = read('deploy/docker-compose.prod.yml');
assert.ok(compose.includes('CORS_ORIGINS: ${PUBLIC_ORIGIN}'), 'CORS 应跟随 PUBLIC_ORIGIN');
assert.ok(compose.includes('${NGINX_BIND:-127.0.0.1}:${NGINX_PORT:-8081}:8081'), 'Nginx 默认只绑本机，IP 内测才放开');
assert.ok(compose.includes('COOKIE_SECURE: ${COOKIE_SECURE:-true}'), 'Cookie Secure 必须可配，否则 http 内测无法登录');
assert.ok(read('apps/server/src/config/env.ts').includes('COOKIE_SECURE'), 'env 须声明 COOKIE_SECURE');
assert.ok(read('apps/server/src/modules/auth/service.ts').includes('cookieSecure(env)'), '鉴权 Cookie 必须走 cookieSecure，不得硬编码 NODE_ENV');
const envExample = read('deploy/.env.production.example');
assert.ok(envExample.includes('PUBLIC_ORIGIN=') && envExample.includes('COOKIE_SECURE='), '示例 env 须给出 PUBLIC_ORIGIN 与 COOKIE_SECURE');
// MySQL 8 默认 caching_sha2_password，新版 mysql2 拒绝在明文连接上取服务端 RSA 公钥 →
// 首发部署会卡在迁移这步。容器内网统一固定 native 插件，并在 deploy.sh 里自愈已有账号。
assert.ok(compose.includes('--default-authentication-plugin=mysql_native_password'),
  'MySQL 默认认证插件须为 mysql_native_password，否则迁移连不上库');
assert.ok(read('deploy/deploy.sh').includes("IDENTIFIED WITH mysql_native_password BY") &&
  read('deploy/deploy.sh').includes('校正应用数据库账号的认证插件'),
  'deploy.sh 须幂等校正 photo 账号的认证插件（老数据卷也能自愈）');
// HTTPS 终止方案 A：Caddy 容器按 profile 隔离，只在 TLS_MODE=caddy 时启动，
// 让「宝塔反代」「IP 直连」两种老模式完全不受影响。
const caddyFile = read('deploy/Caddyfile');
assert.ok(caddyFile.includes('{$SITE_DOMAIN}') && caddyFile.includes('reverse_proxy nginx:8081'),
  'Caddyfile 须按 SITE_DOMAIN 反代到 compose 内的 nginx:8081');
assert.ok(!/catpawsociety|catpaw\.art/.test(caddyFile), 'Caddyfile 不得写死域名，否则换域名要改文件');
assert.ok(compose.includes('profiles: ["tls"]'), 'caddy 服务须用 profiles 隔离，避免影响现有两种上线方式');
assert.ok(compose.includes('photo_club_caddy_data'), '证书卷须持久化，否则反复重建会触发 Let\'s Encrypt 签发限流');
assert.ok(read('deploy/deploy.sh').includes('TLS_MODE') && read('deploy/deploy.sh').includes('--profile tls'),
  'deploy.sh 须按 TLS_MODE 决定是否启用 caddy profile');
assert.ok(envExample.includes('TLS_MODE=') && envExample.includes('SITE_DOMAIN='), '示例 env 须给出 TLS_MODE 与 SITE_DOMAIN');
// 校验值必须由打包脚本自己生成：手工维护时重新打包后容易忘记更新，
// 于是拿旧哈希核对新包，传输损坏反而被判成「包没问题」。两个平台的脚本都要写。
assert.ok(read('deploy/pack.ps1').includes('Get-FileHash') && read('deploy/pack.ps1').includes('.sha256'),
  'Windows 打包脚本须自动生成 sha256');
assert.ok(read('deploy/pack.sh').includes('.sha256') && read('deploy/pack.sh').includes('sha256sum'),
  'Linux 打包脚本须自动生成 sha256');
// 真实客户端 IP：容器 Nginx 躲在 Caddy/宝塔之后，不配 real_ip 会让所有请求共用
// 同一个来源 IP —— 访问审计失真，且按 IP 限流会「一人触发、全员被拦」。
assert.ok(nginxConf.includes('real_ip_header X-Forwarded-For') && nginxConf.includes('set_real_ip_from 172.16.0.0/12'),
  'Nginx 须从 X-Forwarded-For 还原真实客户端 IP（Caddy / 宝塔反代场景）');
assert.ok(read('apps/admin/vite.config.ts').includes("base: '/admin/'"), '后台构建 base 须为 /admin/');
assert.ok(read('apps/admin/src/router/index.ts').includes('import.meta.env.BASE_URL'), '后台路由须使用 base');

// ---- 9) 角色与权限边界（超级管理员独占审计/权限日志/导出） ----
const roles = S.BACKEND_ROLES;
assert.ok(roles.includes('ADMIN'), '须新增 ADMIN 角色');
assert.equal(roles.length, 6, '后台角色应为 6 个（新增 KOL运营）');
assert.ok(S.CAPABILITIES.includes('admin:permission:log:read'), '须新增权限日志能力');

const capsOfRole = (r) => new Set(S.BACKEND_ROLE_CAPABILITIES[r]);
// 超管独占：只在 SUPER_ADMIN 的能力表里出现
for (const cap of S.SUPER_ADMIN_ONLY_CAPABILITIES) {
  for (const r of roles) {
    if (r === 'SUPER_ADMIN') {
      assert.ok(capsOfRole(r).has(cap), `超管应具备 ${cap}`);
    } else {
      assert.ok(!capsOfRole(r).has(cap), `${r} 不应具备 ${cap}`);
    }
  }
}
// 管理员只管业务：系统区四项（审计/权限日志/导出/系统配置）一律不给
const adminCaps = capsOfRole('ADMIN');
for (const cap of ['admin:audit:read', 'admin:permission:log:read', 'admin:export', 'admin:system:config']) {
  assert.ok(!adminCaps.has(cap), `管理员不应具备系统能力 ${cap}`);
}
assert.ok(capsOfRole('SUPER_ADMIN').has('admin:system:config'), '超管应具备系统配置');
assert.ok(read('apps/admin/src/router/index.ts').includes("capabilities: ['admin:audit:read']"), '系统区菜单须按审计能力收口');
for (const cap of ['admin:membership:grant', 'admin:membership:revoke', 'admin:refund:review',
  'admin:user:reset-password', 'admin:vote:write', 'admin:event:write']) {
  assert.ok(adminCaps.has(cap), `管理员应具备 ${cap}`);
}
// 运营：不碰钱与会员
const opCaps = capsOfRole('OPERATOR');
for (const cap of ['admin:refund:review', 'admin:membership:grant', 'admin:export', 'admin:audit:read']) {
  assert.ok(!opCaps.has(cap), `运营不应具备 ${cap}`);
}
assert.ok(opCaps.has('admin:vote:write'), '运营应能管投票');
// 财务：只管钱，导出已上收
const finCaps = capsOfRole('FINANCE');
assert.ok(finCaps.has('admin:refund:review'), '财务应能审核退款');
assert.ok(!finCaps.has('admin:export'), '财务不应再具备导出');
// 能力合并结果与角色表一致（含多角色并集）
const merged = S.capabilitiesFor({ authenticated: true, level: 'NONE', backendRoles: ['ADMIN', 'SUPER_ADMIN'] });
assert.ok(merged.has('admin:export'), '多角色叠加应取并集');
const capsSvipP = S.capabilitiesFor({ authenticated: true, level: 'SVIP', backendRoles: [] });
assert.ok(capsSvipP.has('vote:cast'), 'SVIP 应有投票能力（前台入口据此显示）');
assert.ok(capsSvipP.has('vote:result:read'), 'SVIP 应能查看投票结果');
const capsVipP = S.capabilitiesFor({ authenticated: true, level: 'VIP', backendRoles: [] });
assert.ok(!capsVipP.has('vote:cast'), 'VIP 不应有投票能力');
assert.ok(!capsVipP.has('vote:result:read'), 'VIP 不应能查看投票结果');
const capsNoneP = S.capabilitiesFor({ authenticated: true, level: 'NONE', backendRoles: [] });
assert.ok(!capsNoneP.has('vote:result:read'), '普通用户不应能查看投票结果');
assert.ok(read('apps/server/src/modules/votes.module.ts').includes("requireCapabilities('vote:result:read')"),
  '投票结果接口须按 vote:result:read 判权');

const importModule = read('apps/server/src/modules/member-import.ts');
assert.ok(importModule.includes("requireCapabilities('admin:membership:grant')"), '导入接口须按会员授予能力判权');
assert.ok(importModule.includes('import/preview') && importModule.includes('import/commit'), '须有 preview/commit 两阶段');
assert.ok(importModule.includes('utf8mb4') || importModule.includes('cellDates'), '须处理 Excel 日期');
assert.ok(read('apps/server/src/migrations/001_init.sql').includes('image_url'), '投票选项须有图片列');
// Mock 层已移除（本地直接连真实后端），两个 vite 配置都必须是「无条件代理到 3000」
for (const p of ['apps/web/vite.config.ts', 'apps/admin/vite.config.ts']) {
  const cfg = read(p);
  assert.ok(!cfg.includes('mockApiPlugin'), `${p}: 不得再接入本地 Mock 插件`);
  assert.ok(cfg.includes("'/api': { target: 'http://127.0.0.1:3000'"), `${p}: 须代理 /api 到本地后端`);
  assert.ok(cfg.includes("'/uploads': { target: 'http://127.0.0.1:3000'"), `${p}: 须代理 /uploads 到本地后端`);
}
assert.ok(read('apps/web/src/views/VoteListView.vue').includes('SVIP'), '前台须有投票列表页');
assert.ok(read('apps/web/src/layouts/WebLayout.vue').includes("session.can('vote:cast')"), '前台导航须按能力显示投票入口');

// ---- 11) 本轮修复回归：场次可恢复、重复取消幂等、超管不进用户列表 ----
assert.ok(S.EVENT_TRANSITIONS.CANCELLED.includes('REGISTRATION_OPEN'), '已取消场次应可恢复为报名中');
assert.ok(!S.ASSIGNABLE_BACKEND_ROLES.includes('SUPER_ADMIN'), '后台不可授予 SUPER_ADMIN');
assert.equal(S.ASSIGNABLE_BACKEND_ROLES.length, 5, '可授予角色应为 5 个（含 KOL运营）');
assert.ok(read('apps/server/src/modules/admin.module.ts').includes("x.role = 'SUPER_ADMIN'"), '用户列表须排除超管');
assert.ok(read('apps/server/src/modules/registrations.module.ts').includes('settled'), '重复取消须幂等');
assert.ok(read('apps/server/src/modules/events.module.ts').includes('/:id/restore'), '须有场次恢复接口');
// 状态迁移的报错必须是中文，不能把枚举漏到界面上
let transitionMsg = '';
try {
  S.assertTransition(S.REGISTRATION_TRANSITIONS, 'REFUND_PENDING', 'REFUND_PENDING');
} catch (e) {
  transitionMsg = e.message;
}
assert.ok(transitionMsg.length > 0, '自迁移应被拒绝');
assert.ok(!/REFUND_PENDING/.test(transitionMsg), `状态迁移报错不得含英文枚举，实际：${transitionMsg}`);
assert.ok(/退款中/.test(transitionMsg), '状态迁移报错应使用中文标签');
assert.equal(S.labelOf('REFUND_PENDING'), '退款中', 'labelOf 须返回中文');
for (const p of ['apps/admin/src/views/RegistrationsView.vue', 'apps/admin/src/views/FinanceView.vue']) {
  assert.ok(!read(p).includes('移动端已做卡片化降级'), `${p}: 不应再写死 PC 端提示`);
  assert.ok(!read(p).includes('slice(0, 10)'), `${p}: 操作按钮不应堆在表格下方`);
}

// ---- 12) 详情页三块图区：场地照片与模特照片，以及模特档案独立建档 ----
const ddl5 = read('apps/server/src/migrations/005_event_venue_model_photos.sql');
assert.ok(ddl5.includes('venue_urls'), '需为场次增加场地照片列');
assert.ok(ddl5.includes('photo_urls'), '需为模特增加照片列');
assert.ok(read('packages/shared/src/schemas/event.ts').includes('venueUrls'), '场次 schema 须含 venueUrls');
assert.ok(read('packages/shared/src/schemas/model.ts').includes('photoUrls'), '模特 schema 须含 photoUrls');
const dtoSrc = read('apps/server/src/domain/dto.ts');
assert.ok(dtoSrc.includes('venueUrls: asUrlArray'), '场次 DTO 须映射场地照片');
assert.ok(dtoSrc.includes('photoUrls: jsonArrayOf'), '模特 DTO 须映射模特照片');
const detailSrc = read('apps/web/src/views/EventDetailView.vue');
for (const t of ['模特照片', '服装照片', '场地照片']) {
  assert.ok(detailSrc.includes(t), `详情页须有「${t}」图区`);
}
assert.ok(read('apps/admin/src/views/EventsView.vue').includes('form.venuePhotos'), '后台须能上传场地照片');
assert.ok(read('apps/admin/src/views/ModelsView.vue').includes('form.photos'), '后台须能上传模特照片');
const ddl4 = read('apps/server/src/migrations/004_model_profile_independent.sql');
assert.ok(ddl4.includes('AUTO_INCREMENT'), '模特档案须有独立自增主键');
assert.ok(ddl4.includes('ADD UNIQUE KEY uk_user_id'), 'user_id 须改为可空唯一');

// ---- 13) 报名时段冲突：服务端拦截 + 前台二次确认 ----
assert.equal(S.BIZ_CODES.SCHEDULE_CONFLICT, 4017, '须有冲突业务码');
assert.equal(S.messageFor(S.BIZ_CODES.SCHEDULE_CONFLICT), '该时段与你已报名的场次时间冲突', '冲突提示须中文');
const regSrc = read('apps/server/src/modules/registrations.module.ts');
assert.ok(regSrc.includes('BIZ_CODES.SCHEDULE_CONFLICT'), '报名创建须检测时段冲突');
assert.ok(/s\.start_at < \? AND s\.end_at > \?/.test(regSrc), '冲突判定须用区间重叠而不是相等');
assert.ok(regSrc.includes('ignoreConflict'), '须支持用户确认后继续报名');
assert.ok(read('apps/web/src/views/EventDetailView.vue').includes('仍要报名'), '前台须有二次确认按钮');
assert.ok(read('apps/web/src/api/index.ts').includes('BIZ_CODES.SCHEDULE_CONFLICT'), '冲突错误不应弹全局 toast');

// ---- 14) 枚举与代码对齐（写入失败类问题的守门断言） ----
const ddl1 = read('apps/server/src/migrations/001_init.sql');
assert.ok(/role\s+ENUM\([^)]*'ADMIN'/.test(ddl1), '001 的 admin_roles.role 必须包含 ADMIN');
const ddl6 = read('apps/server/src/migrations/006_admin_role_enum.sql');
assert.ok(ddl6.includes("'ADMIN'"), '006 迁移须为老库补 ADMIN 枚举值');
assert.equal(S.BACKEND_ROLES.length, 6, '后台角色应为 6 个（含 KOL运营）');
// 流水 biz_type 只能用 DDL 里定义的四种
const importSrc = read('apps/server/src/modules/member-import.ts');
const adminSrc = read('apps/server/src/modules/admin.module.ts');
const ALLOWED_BIZ_TYPES = ['REGISTRATION', 'REFUND', 'MANUAL_ADJUST', 'BONUS'];
for (const [name, src] of [['member-import', importSrc], ['admin.module', adminSrc]]) {
  // 只看 bizType 实参 / biz_type 条件里的字面值；账本操作枚举（op: 'CREDIT' 等）不是 biz_type
  const values = [
    ...src.matchAll(/bizType:\s*'([A-Z_]+)'/g),
    ...src.matchAll(/biz_type\s*=\s*'([A-Z_]+)'/g),
  ].map((m) => m[1]);
  const bad = values.filter((v) => !ALLOWED_BIZ_TYPES.includes(v));
  assert.ok(bad.length === 0, `${name}: 不得写入 DDL 未定义的 biz_type（${bad.join(',')}）`);
}

// 审计动作每个枚举值都必须有中文标签，否则表格里会直接显示英文
const labelSrc = read('apps/admin/src/utils/labels.ts');
const missingLabels = S.AUDIT_ACTIONS.filter((a) => !new RegExp(`\\b${a}:`).test(labelSrc));
assert.equal(missingLabels.length, 0, `以下审计动作缺少中文标签：${missingLabels.join(',')}`);

// validateQuery 会整体覆盖 req.query，筛选参数必须写进 schema，否则静默失效
assert.ok(S.adminUserListQuerySchema.shape.keyword, '用户列表查询 schema 须声明 keyword');
assert.ok(S.adminUserListQuerySchema.shape.level, '用户列表查询 schema 须声明 level');
assert.ok(
  /get\('\/users'[\s\S]{0,160}validateQuery\(adminUserListQuerySchema\)/.test(adminSrc),
  '用户列表路由须用带筛选参数的 schema，不能用 pageQuerySchema',
);
// 模板下载链接必须带 /api/v1 前缀，否则会打开不存在的 SPA 路由（页面空白）
assert.ok(
  /templateUrl:\s*`\$\{API_BASE_PATH\}/.test(read('packages/shared/src/api/client.ts')),
  '模板下载地址须拼上 API_BASE_PATH',
);

// ---- 15) 用户决策落地：邀请码 / 多名额 / 无超管痕迹 / 删模特 visibility / OFFERED 过期 ----
const ddl7 = read('apps/server/src/migrations/007_multi_seat_and_model_visibility.sql');
const ddl8 = read('apps/server/src/migrations/008_invite_codes.sql');
assert.ok(ddl7.includes('DROP INDEX uk_event_user'), '007 须放开一账号多名额');
assert.ok(ddl7.includes('DROP INDEX uk_reg_idempotency_key'), '007 须允许一次请求多条报名共享幂等键');
assert.ok(ddl7.includes('DROP COLUMN visibility'), '007 须移除模特 visibility 列');
assert.ok(ddl8.includes('CREATE TABLE IF NOT EXISTS invite_codes'), '008 须建邀请码表');
assert.ok(ddl8.includes('invite_code_id'), '008 须把邀请码来源写入 users 表');
for (const col of ['source', 'parent_user_id', 'reward_cent']) {
  assert.ok(ddl8.includes(col), `邀请码表须为后期奖励功能预留 ${col}`);
}

assert.equal(S.BIZ_CODES.INVITE_CODE_INVALID, 4018, '须有邀请码无效业务码');
assert.equal(S.messageFor(S.BIZ_CODES.INVITE_CODE_USED), '该邀请码已被使用', '邀请码提示须中文');
const regBase = { wechatId: 'catpaw01', password: 'pass1234', nickname: '测试用户' };
assert.ok(!S.registerSchema.safeParse(regBase).success, '注册必须携带邀请码');
assert.ok(!S.registerSchema.safeParse({ ...regBase, inviteCode: 'catpaw26ab' }).success, '注册必须勾选同意协议');
const regParsed = S.registerSchema.safeParse({ ...regBase, inviteCode: 'catpaw26ab', agreed: true });
assert.ok(regParsed.success, '合法邀请码应通过注册校验');
assert.equal(regParsed.data.inviteCode, 'CATPAW26AB', '邀请码须统一转大写');
const authSvc = read('apps/server/src/modules/auth/service.ts');
assert.ok(authSvc.includes('FOR UPDATE') && authSvc.includes("status = 'UNUSED'"), '邀请码消费须行锁 + 条件 UPDATE');
assert.ok(authSvc.includes('invite_code_id'), '注册须把邀请码 ID 写入 users');
assert.ok(S.CAPABILITIES.includes('admin:invite:read') && S.CAPABILITIES.includes('admin:invite:write'), '须声明邀请码能力');
assert.ok(S.BACKEND_ROLE_CAPABILITIES.ADMIN.includes('admin:invite:write'), '管理员须能生成邀请码');
assert.ok(S.inviteCodeListQuerySchema.shape.status, '邀请码列表筛选参数须写进 schema');
const epSrc = read('packages/shared/src/api/endpoints.ts');
assert.ok(epSrc.includes('inviteCodes:') && epSrc.includes('inviteCodeRevoke:'), '须声明邀请码端点');

assert.equal(S.registrationCreateSchema.parse({ eventId: '1', sessionId: '2' }).seats, 1, '报名默认 1 个名额');
assert.equal(S.registrationCreateSchema.parse({ eventId: '1', sessionId: '2', seats: 3 }).seats, 3, '须支持一次报名多个名额');
assert.ok(!S.registrationCreateSchema.safeParse({ eventId: '1', sessionId: '2', seats: 11 }).success, '单次报名须有上限');
assert.ok(regSrc.includes('for (let i = 0; i < seats; i += 1)'), '报名须在同一事务内循环生成 N 条记录');
assert.ok(regSrc.includes('scopedIdempotencyKey'), '幂等键须按用户隔离');
assert.ok(regSrc.includes('priceCent * seats'), '余额校验须覆盖整批');
const detailWeb = read('apps/web/src/views/EventDetailView.vue');
assert.ok(detailWeb.includes('seats: seats.value'), '前台须提交人数');
assert.ok(detailWeb.includes('submitKey.value'), '前台须复用稳定幂等键');

// 用户可见处不得出现「超级管理员 / 超管」；数据层枚举 SUPER_ADMIN 保留
for (const p of [
  'apps/admin/src/views/LoginView.vue',
  'apps/admin/src/views/MembersView.vue',
  'apps/admin/src/views/GovernanceView.vue',
  'apps/admin/src/router/index.ts',
  'apps/server/src/seeds/001_seed.sql',
  'packages/shared/src/labels.ts',
  'packages/shared/src/roles.ts',
  'deploy/ensure-admin.sh', 'deploy/add-admin-role.sh',
]) {
  assert.ok(!/超级管理员|超管/.test(read(p)), `${p}: 界面与脚本不得出现超管字样`);
}
assert.equal(S.labelOf('SUPER_ADMIN'), '管理员', '运维账号的界面标签须与普通管理员一致');

assert.ok(!S.modelProfileUpsertSchema.shape.visibility, '模特 schema 不得再有 visibility');
const dtoAll = read('apps/server/src/domain/dto.ts');
const modelDtoStart = dtoAll.indexOf('export function modelDtoOf');
const modelDtoEnd = dtoAll.indexOf('export function', modelDtoStart + 10);
const modelDtoSrc = dtoAll.slice(modelDtoStart, modelDtoEnd > 0 ? modelDtoEnd : undefined);
assert.ok(modelDtoStart >= 0 && !modelDtoSrc.includes('visibility'), '模特 DTO 不得再映射 visibility');
assert.ok(dtoAll.includes('visibility: r.visibility'), '场次 DTO 仍须保留 visibility');
assert.ok(read('packages/shared/src/schemas/event.ts').includes('visibilitySchema'), '场次可见性必须保留');

// 候补已整体下线：递补确认、后台指定递补、过期回收、队列序号全部不得残留
assert.ok(!/^  pub\.post\('\/:id\/confirm-offer'/m.test(regSrc), 'confirm-offer 路由不得存在');
assert.ok(!/^  admin\.post\('\/:id\/force-offer'/m.test(regSrc), 'force-offer 路由不得存在');
assert.ok(!regSrc.includes('promoteNextWaitlisted'), '递补提升逻辑须删除');
assert.ok(!regSrc.includes('expireStaleOffers'), '过期递补回收须删除');
assert.ok(!regSrc.includes('WAITLIST_DISABLED'), '候补停用错误码已退役');
assert.ok(!regSrc.includes('nextWaitSeq'), '候补队列序号生成须删除');
assert.ok(!regSrc.includes('wait_seq'), '报名 INSERT 不得再写 wait_seq');
assert.ok(regSrc.includes('if (remaining < seats) {'), '名额不足须直接拒绝，不得再生成候补记录');

/* ---------- 第 16 组：手机号字段已从注册与用户资料移除 ---------- */
const authSchemaSrc = read('packages/shared/src/schemas/auth.ts');
assert.ok(!/phone:\s*phoneSchema/.test(authSchemaSrc), '注册 / 新建 / 编辑用户的 schema 不得再采集手机号');
assert.ok(!/export const phoneSchema/.test(authSchemaSrc), '手机号 schema 已废弃，不应再导出');
assert.ok(!/phoneMasked/.test(read('packages/shared/src/types/domain.ts')), 'UserDto 不得再返回手机号脱敏值');
for (const p of [
  'apps/web/src/views/LoginView.vue',
  'apps/admin/src/views/MembersView.vue',
]) {
  assert.ok(!/手机号/.test(read(p)), `${p}: 界面不得再出现手机号字段`);
}
const authServiceSrc = read('apps/server/src/modules/auth/service.ts');
/** 去掉注释再匹配，避免说明性文字触发误报 */
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const registerFnStart = authServiceSrc.indexOf('export async function register');
const registerFnSrc = stripComments(authServiceSrc.slice(registerFnStart));
assert.ok(!/phone/.test(registerFnSrc), '注册事务不得再写入手机号');
assert.ok(!/phone/.test(stripComments(read('apps/server/src/modules/admin.module.ts'))),
  '后台新建 / 编辑用户不得再写入手机号');
const memberImportSrc = read('apps/server/src/modules/member-import.ts');
assert.ok(!/phone:/.test(memberImportSrc), 'Excel 导入链路不得再处理手机号');

/* ---------- 第 17 组：会员授予按微信号定位 + 支持金额入账 ---------- */
const grantShape = S.membershipGrantBaseSchema.shape;
assert.ok(grantShape.wechatId, '授予会员须用微信号定位用户');
assert.ok(!grantShape.userId, '授予会员不应再要求 userId');
assert.ok(grantShape.amountYuan !== undefined, '授予会员须支持同步入账金额');
assert.ok(grantShape.expireAt.isOptional(), '授予会员的有效期须可选（不传 = 永久）');
const memSrc = read('apps/server/src/modules/memberships.module.ts');
assert.ok(memSrc.includes('applyLedgerEntry'), '授予会员的入账必须走账本，不得直改余额');
assert.ok(memSrc.includes('MANUAL_ADJUST'), '入账流水须使用 MANUAL_ADJUST 业务类型');

/* ---------- 第 18 组：图片上传不再被 Nginx 体积限制卡死 ---------- */
const nginxSrc = read('deploy/nginx.conf');
assert.ok(/location \/api\/ \{[\s\S]*?client_max_body_size 20m/.test(nginxSrc),
  'location /api/ 须放宽 client_max_body_size，否则图片上传会被 413 拒绝');
const uploadsBlock = (nginxSrc.match(/location \/uploads\/ \{[^}]*\}/) ?? [''])[0];
assert.ok(uploadsBlock.includes('try_files $uri @uploads_via_api'),
  '/uploads/ 须在磁盘直读失败时回退到反代兜底，两条路任一可用即可显示');
assert.ok(!uploadsBlock.includes('proxy_pass'),
  '/uploads/ 不应再走反代，避免反代链不通时页面裂图');
assert.ok(/data\/uploads:\/usr\/share\/nginx\/uploads:ro/.test(read('deploy/docker-compose.prod.yml')),
  'nginx 容器须挂载 uploads 目录以直接提供图片');

/* ---------- 第 19 组：邀请码脚本字符集与乱码修复迁移 ---------- */
const genCodes = read('deploy/gen-invite-codes.sh');
assert.ok(genCodes.includes('--default-character-set=utf8mb4'),
  'gen-invite-codes.sh 须显式指定字符集，否则中文备注会双重编码成乱码');
const fix009 = read('apps/server/src/migrations/009_fix_invite_code_note_mojibake.sql');
const fix010 = read('apps/server/src/migrations/010_refix_invite_code_note.sql');
assert.ok(fix010.includes('invite_codes'), '须有 010 迁移修复已入库的乱码备注');
// 反解方案原理上不可行：原文末字节 0x90 在 cp1252 中未定义，写入时已丢失
assert.ok(!fix010.includes('CONVERT(CAST(CONVERT('), '010 迁移不得再使用已证明不可行的反解 SQL');
assert.ok(fix010.includes('NOT REGEXP'), '010 迁移须用「不含中文」判定乱码');
assert.ok(read('deploy/fix-invite-note.sh').includes('部署脚本生成'),
  '须提供可手动执行的乱码修复脚本');

/* ---------- 第 20 组：图片诊断脚本存在且 nginx 有双路兜底 ---------- */
assert.ok(read('deploy/check-uploads.sh').includes('location /uploads'), '须提供图片链路诊断脚本');
const uploadsBlock2 = (nginxSrc.match(/location \/uploads\/ \{[^}]*\}/) ?? [''])[0];
assert.ok(uploadsBlock2.includes('try_files $uri @uploads_via_api'),
  '/uploads/ 须在磁盘直读失败时回退到反代，两条路任一可用即可显示');
assert.ok(nginxSrc.includes('location @uploads_via_api'), '须定义 /uploads/ 的反代兜底 location');

/* ---------- 第 21 组：编辑场次弹窗回填真实值 + 只提交变更字段（P0-1 / P2-26） ---------- */
const eventsView = read('apps/admin/src/views/EventsView.vue');
// 退款规则不得再写死在提交载荷里（打开即覆盖 = 资损）
assert.ok(!eventsView.includes('refundPolicy: { freeCancelBeforeHours: 24, feeRatio: 0 }'),
  '编辑/新建提交载荷不得写死退款规则，否则打开弹窗不改直接保存会把退款费率清零');
assert.ok(eventsView.includes('refundPolicy: { freeCancelBeforeHours: Number(f.refundFreeHours), feeRatio: Number(f.refundFeeRatio) }'),
  '退款规则须取自表单输入');
// 编辑态须回填库中原值
assert.ok(eventsView.includes('refundFreeHours: e.refundPolicy.freeCancelBeforeHours'), '编辑弹窗须回填免费取消提前量原值');
assert.ok(eventsView.includes('refundFeeRatio: e.refundPolicy.feeRatio'), '编辑弹窗须回填退款费率原值');
// 保存时只提交变更字段（与打开时快照逐字段比对）
assert.ok(eventsView.includes('pristine'), '编辑态须保存打开时的表单快照用于差量比对');
assert.ok(eventsView.includes('JSON.stringify(value) !== JSON.stringify'), '保存须逐字段比对，仅提交变更字段');
// 弹窗须暴露退款规则的编辑入口
assert.ok(eventsView.includes('>退款规则<'), '弹窗须有退款规则编辑区');
// 退款费率须可编辑：已统一到 Element Plus 的 el-input-number，不再用原生 v-model.number
assert.ok(
  eventsView.includes('v-model="form.refundFeeRatio"') || eventsView.includes('v-model.number="form.refundFeeRatio"'),
  '退款费率须可编辑',
);
// 候补已下线：表单、回填、载荷三处都不得再出现候补开关
assert.ok(!eventsView.includes('allowWaitlist'), '候补开关已随功能下线，不得残留在表单/回填/载荷中');
assert.ok(!eventsView.includes('v-model="form.allowWaitlist"'), '候补开关不得再出现');

/* ---------- 第 22 组：调账一步化 + 微信号定位 / 重置密码 / 运营财务不再 3001 ---------- */
// 调账：一步入账，复核能力、端点、路由全部移除
assert.ok(!S.CAPABILITIES.includes('admin:balance:adjust:approve'), '调账已一步化，不应再有复核能力');
assert.ok(!epSrc.includes('balanceAdjustApprove'), '调账复核端点须删除');
assert.ok(!/approveAdjustment/.test(read('packages/shared/src/api/client.ts')), '前端不得再保留复核调账方法');
const adjustSchemaSrc = read('packages/shared/src/schemas/finance.ts');
assert.ok(adjustSchemaSrc.includes('wechatId'), '调账须用微信号定位用户');
assert.ok(!adjustSchemaSrc.includes('userId'), '调账载荷不得再出现 userId');
const balanceSrc = read('apps/server/src/modules/balance.module.ts');
assert.ok(!balanceSrc.includes('/balance/adjustments/:id/approve'), '调账复核路由须删除');
assert.ok(balanceSrc.includes("'APPLIED'"), '调账提交即置为 APPLIED 并入账');
assert.ok(balanceSrc.includes('applyLedgerEntry'), '调账必须走账本，不得直改余额');
assert.ok(balanceSrc.includes('wechat_id'), '调账须按微信号查用户');

// 重置密码：仅 ADMIN / SUPER_ADMIN 有该能力
assert.ok(S.AUDIT_ACTIONS.includes('USER_PASSWORD_RESET'), '重置密码须有审计动作');
assert.equal(S.labelOf('USER_PASSWORD_RESET'), '重置密码', '审计动作须有中文标签');
for (const r of ['ADMIN', 'SUPER_ADMIN']) {
  assert.ok(capsOfRole(r).has('admin:user:reset-password'), `${r} 应能重置密码`);
}
for (const r of ['OPERATOR', 'FINANCE', 'MODEL']) {
  assert.ok(!capsOfRole(r).has('admin:user:reset-password'), `${r} 不应能重置密码`);
}
const adminModuleSrc = read('apps/server/src/modules/admin.module.ts');
assert.ok(adminModuleSrc.includes('/users/reset-password'), '须有重置密码接口');
assert.ok(adminModuleSrc.includes("requireCapabilities('admin:user:reset-password')"), '重置密码接口须按能力判权');
assert.ok(adminModuleSrc.includes('session_version = session_version + 1'), '重置密码须递增 session_version 让旧会话失效');
assert.ok(adminModuleSrc.includes('hashPassword'), '临时密码须经 bcrypt 哈希后入库');
const membersView = read('apps/admin/src/views/MembersView.vue');
assert.ok(membersView.includes("session.can('admin:user:reset-password')"), '用户列表重置密码按钮须按能力显示');
assert.ok(membersView.includes('temporaryPassword'), '临时密码须一次性展示');
// 弹窗写「XXX 的临时密码」时要显示人名，只有账号串认不出是谁
assert.ok(adminModuleSrc.includes("SELECT id, nickname FROM users WHERE wechat_id = ?")
  || adminModuleSrc.includes("sendOk(res, { wechatId: p.wechatId, nickname, temporaryPassword })"),
  '重置密码须回传昵称，弹窗要显示人名');
assert.ok(membersView.includes('personLabel(resetResult.nickname, resetResult.wechatId)'),
  '临时密码弹窗须以昵称显示被打码的账号');

// 运营/财务进概览、模特管理不再 3001：特权接口按能力调用
const dashSrc = read('apps/admin/src/views/DashboardView.vue');
assert.ok(dashSrc.includes("session.can('admin:event:write')"), '概览须按能力调用场次统计');
assert.ok(dashSrc.includes("session.can('admin:registration:write')"), '概览须按能力调用报名统计');
assert.ok(dashSrc.includes("session.can('admin:refund:review')"), '概览须按能力调用退款统计');
const modelsSrc = read('apps/admin/src/views/ModelsView.vue');
assert.ok(modelsSrc.includes("session.can('admin:membership:grant')"), '模特管理须按能力决定是否拉用户列表');
assert.ok(modelsSrc.includes('boundWechatId'), '模特列表须用服务端下发的绑定微信号');
const eventsModuleSrc = read('apps/server/src/modules/events.module.ts');
assert.ok(eventsModuleSrc.includes('LEFT JOIN users u ON u.id = mp.user_id'), '模特后台列表须 join users 带出绑定微信号');
assert.ok(read('apps/server/src/domain/dto.ts').includes('bound_wechat_id'), '模特 DTO 须映射 bound_wechat_id');

/* ---------- 第 23 组：用户端改密 / 导入账号强制改密 / 清库脚本加固 / 导入走账本 / P1 小项 ---------- */
// 契约：改密 schema、端点、DTO 字段、业务码与审计动作
assert.ok(read('packages/shared/src/schemas/auth.ts').includes('changePasswordSchema'), '须有本人改密 schema');
assert.ok(read('packages/shared/src/api/endpoints.ts').includes("password: '/me/password'"),
  '改密端点须放在 /me 下（access token 过期时可走 refresh 重放）');
assert.ok(read('packages/shared/src/types/domain.ts').includes('mustChangePassword'), 'UserDto 须下发 mustChangePassword');
assert.equal(S.BIZ_CODES.PASSWORD_CHANGE_REQUIRED, 2007, '须有强制改密业务码');
assert.equal(S.BIZ_CODE_MESSAGES[S.BIZ_CODES.PASSWORD_CHANGE_REQUIRED], '请先修改初始密码', '强制改密须有中文提示');
assert.ok(S.AUDIT_ACTIONS.includes('USER_PASSWORD_CHANGE'), '本人改密须有审计动作');
assert.equal(S.labelOf('USER_PASSWORD_CHANGE'), '修改密码', '本人改密须有中文标签');

// 迁移：新增 must_change_password，并写明回滚
const ddl11 = read('apps/server/src/migrations/011_force_password_change.sql');
assert.ok(ddl11.includes('must_change_password'), '011 迁移须新增 must_change_password');
assert.ok(ddl11.includes('DROP COLUMN must_change_password'), '011 迁移须写明回滚 SQL');

// 服务端：身份装载 / 强制改密守卫 / 改密接口 / 导入标记
const identitySrc = read('apps/server/src/db/identity.ts');
assert.ok(identitySrc.includes('must_change_password'), '身份装载须读取 must_change_password');
const authMwSrc = read('apps/server/src/middleware/auth.ts');
assert.ok(authMwSrc.includes('PASSWORD_CHANGE_WHITELIST'), '认证中间件须有强制改密白名单');
assert.ok(authMwSrc.includes('PASSWORD_CHANGE_REQUIRED'), '未改密的导入账号调业务接口须被拦截');
const pwdServiceSrc = read('apps/server/src/modules/auth/service.ts');
assert.ok(pwdServiceSrc.includes('export async function changePassword'), '须有本人改密服务');
assert.ok(pwdServiceSrc.includes('must_change_password = 0'), '改密成功须清除强制改密标记');
assert.ok(pwdServiceSrc.includes('USER_PASSWORD_CHANGE'), '改密须写审计日志');
assert.ok(read('apps/server/src/modules/me/routes.ts').includes("'/password'"), '须挂载 POST /me/password');
assert.ok(!importModule.includes('IMPORT_DEFAULT_PASSWORD'), '导入不得再使用共享硬编码初始密码');
assert.ok(importModule.includes('must_change_password'), '导入新建账号须标记强制改密');
assert.ok(importModule.includes('applyLedgerEntry'), '导入余额必须走账本');
assert.ok(!/UPDATE balance_accounts SET available_cent = \?/.test(importModule), '导入不得再直改余额');
assert.ok(importModule.includes('credentials'), '导入结果须按账号返回临时口令');

// 前端：强制改密路由 + 改密页 + 个人中心入口
const webRouterSrc = read('apps/web/src/router/index.ts');
assert.ok(webRouterSrc.includes("path: '/password'"), '前台须有修改密码路由');
assert.ok(webRouterSrc.includes('mustChangePassword'), '路由守卫须拦截未改密的导入账号');
const changePwdView = read('apps/web/src/views/ChangePasswordView.vue');
assert.ok(changePwdView.includes('api.auth.changePassword'), '改密页须调用本人改密接口');
assert.ok(read('apps/web/src/views/SettingsView.vue').includes('to="/password"'), '设置页须有修改密码入口');
assert.ok(read('apps/admin/src/views/MembersView.vue').includes('result.credentials'), '导入结果须展示逐账号临时口令');

// P0-2：清库脚本重命名 + 交互确认 + 自动备份；旧脚本不再存在
assert.ok(!fs.existsSync(path.join(ROOT, 'deploy/reset-test-data.sh')), '危险的 reset-test-data.sh 须已移除');
const purgeScript = read('deploy/purge-business-data.sh');
assert.ok(purgeScript.includes('PURGE photo_club'), '清库脚本须要求手工输入确认串');
assert.ok(purgeScript.includes("if [ ! -t 0 ]"), '清库脚本须拒绝非交互执行');
assert.ok(purgeScript.includes('mysqldump'), '清库前须自动备份');
assert.ok(purgeScript.includes('备份文件为空'), '备份失败须中止清库');

// P0-3 / P1-7：对账方向与账本枚举一致
const ledgerSrc = read('apps/server/src/domain/ledger.ts');
assert.ok(!ledgerSrc.includes("'DEBIT'"), "对账 SQL 不得引用不存在的 'DEBIT' 方向");
assert.ok(ledgerSrc.includes("direction IN ('FREEZE','OUT')"), "对账扣减方向须为 OUT");

// P1 小项
assert.ok(read('apps/web/src/views/LoginView.vue').includes('safeRedirect'), '前台登录 redirect 须做站内白名单');
assert.ok(read('apps/admin/src/views/LoginView.vue').includes('safeRedirect'), '后台登录 redirect 须做站内白名单');
assert.ok(read('apps/web/src/views/SettingsView.vue').includes('退出失败'), '前台登出失败须提示且不清本地态');
assert.ok(read('apps/admin/src/layouts/AdminLayout.vue').includes('退出失败'), '后台登出失败须提示且不清本地态');
for (const p of ['apps/web/src/stores/session.ts', 'apps/admin/src/stores/session.ts']) {
  assert.ok(!/finally\s*\{\s*loaded\.value = true/.test(read(p)), `${p}: hydrate 失败不得置 loaded=true`);
}
assert.ok(read('deploy/ensure-admin.sh').includes("LIKE '%''ADMIN''%'"),
  '管理员自愈脚本须精确匹配 ADMIN 枚举值，不能用 LIKE %ADMIN% 被 SUPER_ADMIN 骗过');
const envSrc = read('apps/server/src/config/env.ts');
assert.ok(envSrc.includes('DEV_ACCESS_SECRET'), '生产环境须识别仓库内的开发默认密钥');
assert.ok(envSrc.includes('不得使用仓库内的开发默认'), '生产环境使用开发默认密钥须拒绝启动');

/* ---------- 第 24 组：退款驳回/重新申请、场次取消退款、协议白名单、限流上限、投票开放、状态回填、补丁校验、实扣金额 ---------- */
// P1-4：驳回退款把名额还回 event_sessions（而非已废弃的 events.capacity_used），并防超卖
// 代拍不占名额，回补时同样要跳过（kind <> 'PROXY'）
assert.ok(balanceSrc.includes("capacity_used = capacity_used + 1 WHERE id = ? AND kind <> 'PROXY' AND capacity_used < capacity"),
  '驳回退款须在容量未满时把名额还回 event_sessions（跳过代拍）');
assert.ok(!balanceSrc.includes('UPDATE events SET capacity_used'),
  '驳回退款不得再改 events.capacity_used（该列无处扣减，会凭空放大名额）');
assert.ok(balanceSrc.includes('BIZ_CODES.EVENT_FULL'), '名额已被占满时驳回须明确报错而不是静默超卖');
// 锁序：先报名单后退款单，与取消/场次取消一致，避免交叉死锁
const regLockAt = balanceSrc.indexOf('FROM registrations WHERE id = ? FOR UPDATE');
const refundLockAt = balanceSrc.indexOf('FROM refund_orders WHERE id = ? FOR UPDATE');
assert.ok(regLockAt > 0 && refundLockAt > regLockAt, '审核退款须先锁报名单再锁退款单，避免与取消流程交叉死锁');

// P1-5：退款单 registration_id 去唯一键，允许驳回后重新申请
const ddl12 = read('apps/server/src/migrations/012_refund_reapply.sql');
assert.ok(ddl12.includes('DROP INDEX uk_registration'), '012 迁移须删除 refund_orders 的 uk_registration 唯一键');
assert.ok(ddl12.includes('ADD KEY idx_registration'), '012 迁移须补普通索引保证按报名单查询');
assert.ok(ddl12.includes('ADD UNIQUE KEY uk_registration'), '012 迁移须写明回滚 SQL');

// P1-6：场次取消对已确认报名全额退款并解冻，不再让资金滞留
assert.ok(eventsModuleSrc.includes('applyLedgerEntry'), '场次取消须走账本退款/解冻');
assert.ok(/op: 'UNFREEZE'/.test(eventsModuleSrc), '场次取消对已冻结余额须 UNFREEZE 全额退回');
assert.ok(eventsModuleSrc.includes('场次取消，全额退款'), '场次取消的退款单须带可读备注');
assert.ok(eventsModuleSrc.includes("status = 'REFUNDED'"), '场次取消须把报名单置为 REFUNDED');
assert.ok(eventsModuleSrc.includes('capacity_used = capacity_used - 1'), '场次取消须释放已确认报名的名额');

// P1-13：社交/作品集链接只允许 http(s)，渲染侧再兜底一次
const modelSchemaSrc = read('packages/shared/src/schemas/model.ts');
assert.ok(modelSchemaSrc.includes('httpUrlSchema'), '社交链接须抽出 http(s) 校验');
assert.ok(modelSchemaSrc.includes('仅支持 http/https 链接'), '非 http(s) 链接须被拒绝');
assert.ok(modelSchemaSrc.includes('portfolioUrl: httpUrlSchema'), '作品集链接同样须限 http(s)');
const detailRound4 = read('apps/web/src/views/EventDetailView.vue');
assert.ok(detailRound4.includes('safeUrl: /^https?:\\/\\//i.test(s.url ?? \'\')'), '前台渲染须对历史脏数据再做一次协议白名单');
assert.ok(detailRound4.includes(':href="s.safeUrl"'), '社交链接须绑定过滤后的地址');

// P1-14：内存限流器有容量上限与 TTL，避免被随机 key 打爆
const limiterSrc = read('apps/server/src/domain/rate-limit.ts');
assert.ok(limiterSrc.includes('DEFAULT_MAX_ENTRIES'), '限流器须有默认容量上限');
assert.ok(limiterSrc.includes('DEFAULT_TTL_MS'), '限流器须有默认过期时间');
assert.ok(limiterSrc.includes('maxEntries') && limiterSrc.includes('ttlMs'), '限流器须支持 maxEntries / ttlMs 配置');
assert.ok(limiterSrc.includes('buckets.size > maxEntries'), '超出容量须淘汰旧桶');

// P1-15：投票草稿开放（后端已有 open，补前端入口）
assert.ok(epSrc.includes('voteOpen'), 'shared 端点须补投票开放');
assert.ok(read('packages/shared/src/api/client.ts').includes('ENDPOINTS.admin.voteOpen(id)'), '客户端须有开放投票方法');
assert.ok(read('apps/admin/src/views/VotesView.vue').includes('开放投票'), '后台投票列表须有开放按钮');
assert.ok(read('apps/server/src/modules/votes.module.ts').includes("status = 'OPEN'"), '服务端开放须把草稿置为 OPEN');

// P1-17：biz_type 标签单一来源
assert.ok(!read('apps/admin/src/utils/labels.ts').includes('BIZ_TYPE'), '后台不得再维护本地 biz_type 字典');
assert.ok(read('apps/web/src/views/PointsView.vue').includes('labelOf(t.bizType)'), '前台流水类型须走共享标签');
assert.ok(read('apps/admin/src/views/FinanceView.vue').includes('labelOf(t.bizType)'), '后台流水类型须走共享标签');
assert.ok(!/REGISTRATION.*报名|bizLabel/.test(read('apps/web/src/views/ProfileView.vue')), '前台不得再保留本地类型映射');

// P1-18：用户列表下发真实状态，编辑弹窗回填，避免保存时把冻结用户悄悄解冻
assert.ok(read('packages/shared/src/types/domain.ts').includes("status: 'ACTIVE' | 'FROZEN'"), '用户列表 DTO 须带 status');
assert.ok(adminModuleSrc.includes('u.status'), '用户列表 SQL 须带出 status');
assert.ok(membersView.includes('editForm.status = u.status'), '编辑弹窗须回填真实状态，不得写死 ACTIVE');
assert.ok(!/editForm\.status = 'ACTIVE'/.test(membersView), '编辑弹窗不得写死 ACTIVE');

// P1-20：patchEvent 须合并库中原值再校验时间链，并拒绝被静默忽略的派生字段
assert.ok(eventsModuleSrc.includes('由时段与价格自动推导'), 'patch 传 capacity/feeCent 等派生字段须明确报错');
// 时段与价格必须能分开提交：只想改金额 / 只想改时间都不该被拦
assert.ok(!eventsModuleSrc.includes('修改时段必须同时提交分档价格'), '不得再强制时段与价格一起提交');
assert.ok(eventsModuleSrc.includes('const wantsSessions = Array.isArray(patch.sessions)'),
  'patch 须分别判断是否提交了时段');
assert.ok(eventsModuleSrc.includes('const wantsPrices = Array.isArray(patch.prices)'),
  'patch 须分别判断是否提交了价格');
assert.ok(eventsModuleSrc.includes('syncSessions: wantsSessions, syncPrices: wantsPrices'),
  '只提交一侧时另一侧的表不得被改动');
assert.ok(eventsModuleSrc.includes('if (syncPrices)'), '未提交价格时不得删除 event_prices');
assert.ok(eventsModuleSrc.includes('if (syncSessions)'), '未提交时段时不得删除 event_sessions');
assert.ok(eventsModuleSrc.includes('报名截止不能晚于时段'), 'patch 须用合并后的报名窗口校验时段');
assert.ok(eventsModuleSrc.includes('const chain = patch.sessions'), 'patch 未改时段时须以库中原值参与校验');

// P1-23：成功提示展示服务端实际消耗的积分（已去货币化，页面只出现积分不出现金额）
assert.ok(detailRound4.includes('消耗 ${pts(charged)}'), '登记成功须展示服务端实际消耗积分');
assert.ok(detailRound4.includes('以服务端逐条 feeCent 为准'), '预估值旁须提示以服务端结算为准');

// 本轮：投票可不关联场次 / 流水显示微信号 / 报名列表回填场次名与时段
assert.ok(read('apps/server/src/migrations/013_vote_campaign_optional_event.sql').includes('event_id BIGINT UNSIGNED NULL'),
  '投票须允许不关联场次（event_id 可空）');
assert.ok(read('packages/shared/src/schemas/vote.ts').includes('eventId: idSchema.nullish()'), '投票创建 schema 的 eventId 须可空');
assert.ok(read('apps/server/src/modules/votes.module.ts').includes('p.eventId ?? null'), '新建投票须把未填场次写成 NULL');
assert.ok(!read('apps/admin/src/views/VotesView.vue').includes('关联场次'), '后台新建投票不应再展示关联场次字段');
assert.ok(read('packages/shared/src/schemas/vote.ts').includes('voteImageUrlSchema'), '投票方案图须允许站内上传路径');
assert.ok(!read('packages/shared/src/schemas/vote.ts').includes('z.string().url().max(512)'), '方案图校验不得只接受绝对 URL');
assert.ok(read('packages/shared/src/types/domain.ts').includes('accountWechatId: string | null'), '余额流水 DTO 须带账户微信号');
assert.ok(read('apps/server/src/modules/balance.module.ts').includes('account_wechat_id'), '后台余额流水须 join 出微信号');
assert.ok(read('apps/admin/src/utils/labels.ts').includes('冻结（预扣）'), '流水方向须给出冻结语义说明');
assert.ok(read('apps/server/src/modules/registrations.module.ts').includes('AS event_title'), '报名列表须 join 场次名称');
assert.ok(read('apps/server/src/modules/registrations.module.ts').includes('AS session_label'), '报名列表须 join 时段名称');
assert.ok(read('apps/admin/src/views/RegistrationsView.vue').includes('r.eventTitle'), '后台报名列表须优先展示场次名称');
assert.ok(read('apps/web/src/views/MyRegistrationsView.vue').includes('r.eventTitle'), '用户端报名列表须优先展示场次名称');

// 本轮：场次海报导出（1080×1620 Canvas + 固定二维码配置）
assert.ok(read('apps/server/src/migrations/014_app_settings.sql').includes('poster_qr_url'), '海报二维码须有持久化配置');
assert.ok(read('apps/server/src/modules/index.ts').includes('mountPosterSettings'), '服务端须挂载海报配置路由');
assert.ok(read('apps/server/src/modules/settings.ts').includes("requireCapabilities('admin:event:write')"), '海报配置须校验运营权限');
assert.ok(read('packages/shared/src/schemas/settings.ts').includes('qrImageUrlSchema'), '二维码地址须允许站内上传路径');
assert.ok(read('packages/shared/src/api/endpoints.ts').includes('/admin/settings/poster'), 'shared 端点须含海报配置');
assert.ok(read('apps/admin/src/utils/poster.ts').includes('1080') && read('apps/admin/src/utils/poster.ts').includes('1620'), '海报须为 1080×1620 竖版');
assert.ok(read('apps/admin/src/utils/poster.ts').includes('toBlob'), '海报须导出 PNG 文件');
assert.ok(read('apps/admin/src/utils/poster.ts').includes('wardrobeUrls?.[0]'), '海报须叠加当日服装图');
assert.ok(read('apps/admin/src/utils/poster.ts').includes('venueUrls?.[0]'), '海报须叠加场地照片');
// 标题排版：字号自动下探 + 优先在 ·／空格处断行，避免「猫爪社摄影 / 会·白电波」这种词内断开
assert.ok(read('apps/admin/src/utils/poster.ts').includes('BREAK_TOKENS'), '海报标题须优先在分隔符处断行');
assert.ok(read('apps/admin/src/utils/poster.ts').includes('TITLE_SIZES'), '海报标题字号须可自动下探以容纳完整词组');
assert.ok(read('apps/admin/src/views/EventsView.vue').includes('exportEventPoster'), '场次列表须接入导出海报');
assert.ok(read('apps/admin/src/views/EventsView.vue').includes('海报二维码'), '后台须提供固定二维码配置入口');
assert.ok(read('apps/admin/src/utils/poster.ts').includes('site-qr.png'), '海报须叠加内置网站二维码');
assert.ok(read('apps/server/src/modules/settings.ts').includes('mountPublicSettings'), '服务端须提供公开设置路由');
assert.ok(read('packages/shared/src/api/endpoints.ts').includes('/settings/public'), 'shared 端点须含公开设置');
assert.ok(read('packages/shared/src/types/domain.ts').includes('serviceQrUrl'), '公开设置 DTO 须含客服二维码');
assert.ok(read('apps/web/src/views/EventDetailView.vue').includes('api.settings.public'), '报名页须拉取客服二维码');
assert.ok(read('apps/web/src/views/EventDetailView.vue').includes('serviceQrUrl'), '报名页须展示客服二维码');
assert.ok(read('packages/shared/src/schemas/settings.ts').includes('siteQrUrl'), '海报配置须支持网站二维码');
assert.ok(read('apps/server/src/modules/settings.ts').includes('site_qr_url'), '网站二维码须持久化到 app_settings');
assert.ok(read('apps/admin/src/views/EventsView.vue').includes('siteQrDraft'), '后台须提供网站二维码上传入口');
assert.ok(read('apps/admin/src/utils/poster.ts').includes('siteQrUrl || SITE_QR_SRC'), '网站二维码未配置时须回退内置默认图');

/* ---------- 第 25 组：场次带报名可编辑 + 新建草稿发布；投票查看/修改/实时明细 ---------- */
// 时段以 id 做 upsert：编辑时改时间/加场/减场不得再删光重插（会孤儿化报名）
const sessionWithId = S.sessionInputSchema.safeParse({
  id: '1', label: '第一场', startAt: '2026-12-01T10:00:00.000Z', endAt: '2026-12-01T11:00:00.000Z', capacity: 4,
});
assert.ok(sessionWithId.success && sessionWithId.data.id === '1', '时段输入须允许带 id 走更新');
assert.ok(S.sessionInputSchema.safeParse({
  label: '第一场', startAt: '2026-12-01T10:00:00.000Z', endAt: '2026-12-01T11:00:00.000Z', capacity: 4,
}).success, '不带 id 的时段须按新增处理');
assert.ok(eventsModuleSrc.includes('async function syncRelations'), '编辑场次须用 syncRelations 按时段 id 增量同步');
const patchBlock = eventsModuleSrc.slice(
  eventsModuleSrc.indexOf('async function patchEvent'),
  eventsModuleSrc.indexOf('export function mountEvents'),
);
assert.ok(/syncRelations\(\s*conn,\s*id,/.test(patchBlock),
  'patchEvent 配了 sessions 时必须走 syncRelations，而不是先删后插');
assert.ok(/syncSessions: wantsSessions, syncPrices: wantsPrices/.test(patchBlock),
  'syncRelations 须按提交情况分别同步时段与价格');
assert.ok(/FROM event_sessions WHERE event_id = \? ORDER BY sort_no ASC[\s\S]*?FOR UPDATE/.test(patchBlock),
  '同步时段前须锁住该场次全部时段，避免与报名写入交叉');
assert.ok(eventsModuleSrc.includes('还有 ${cnt} 人报名，不能删除'), '删除仍有报名的时段须整单拒绝并给出人数');
assert.ok(eventsModuleSrc.includes('容量不能小于 ${used}'), '容量小于已报名人数须拒绝');
assert.ok(eventsModuleSrc.includes('BIZ_CODES.CAPACITY_BELOW_USED'), '容量不足须用专用错误码');
assert.ok(!/该场次已有报名|存在报名.*不能修改/.test(eventsModuleSrc), '不得再因存在报名而整场禁止修改');

// 新建落草稿 + 显式发布；草稿对前台不可见
assert.ok(S.EVENT_TRANSITIONS.DRAFT.includes('REGISTRATION_OPEN'), '草稿发布须能一步进入可报名状态');
assert.ok(S.EVENT_TRANSITIONS.DRAFT.includes('CANCELLED'), '草稿应可取消');
assert.ok(eventsModuleSrc.includes("'DRAFT'"), '新建场次须落 DRAFT');
assert.ok(eventsModuleSrc.includes("admin.post('/:id/publish'"), '须提供草稿发布接口');
assert.ok(eventsModuleSrc.includes("status = 'REGISTRATION_OPEN'"), '发布须直接进入报名中（无定时器会翻 PUBLISHED）');
assert.ok(eventsModuleSrc.includes("status <> 'DRAFT'"), '前台列表/详情/模特场次须过滤草稿');
assert.ok(epSrc.includes('eventPublish'), 'shared 端点须含场次发布');
assert.ok(read('packages/shared/src/api/client.ts').includes('ENDPOINTS.admin.eventPublish(id)'), '客户端须有场次发布方法');
assert.ok(eventsView.includes('场次已保存为草稿'), '新建成功须提示草稿与发布入口');
assert.ok(eventsView.includes('publishEvent'), '后台场次列表须有发布操作');
assert.ok(!eventsView.includes(':disabled="hasRegistrations"'), '不得再按报名人数禁用时段编辑');
assert.ok(eventsView.includes('有报名的时段不能删除'), '编辑弹窗须提示带报名时段的约束');
assert.ok(!eventsView.includes('delete patch.sessions'), '编辑保存不得再跳过时段提交');

// 投票：列表票数/最近投票、修改（有票方案不可删）、实时明细
assert.ok(read('packages/shared/src/types/domain.ts').includes('AdminVoteCampaignDto'), '后台投票列表 DTO 须带票数与最近投票时间');
assert.ok(read('packages/shared/src/types/domain.ts').includes('VoteLiveDto'), '须有实时投票 DTO');
assert.ok(read('packages/shared/src/types/domain.ts').includes('VoteVoterDto'), '实时明细须含投票人');
assert.ok(epSrc.includes('voteLive'), 'shared 端点须含实时投票');
assert.ok(read('packages/shared/src/api/client.ts').includes('ENDPOINTS.admin.voteLive(id)'), '客户端须有实时投票方法');
const votesModuleSrc = read('apps/server/src/modules/votes.module.ts');
assert.ok(votesModuleSrc.includes("admin.get('/:id/live'"), '服务端须有实时投票接口');
assert.ok(votesModuleSrc.includes('wechat_id'), '实时明细须带微信号');
assert.ok(votesModuleSrc.includes('已有 ${cnt} 票，不能删除'), '已有票的方案不得删除');
assert.ok(votesModuleSrc.includes('VOTE_CONFIG_CHANGE'), '投票修改须写审计');
assert.ok(!votesModuleSrc.includes('suppressed: true'), '后台实时数据不做小样本抑制');
const votesViewSrc = read('apps/admin/src/views/VotesView.vue');
assert.ok(votesViewSrc.includes('openEdit'), '投票列表须有修改入口');
assert.ok(votesViewSrc.includes('saveEdit'), '投票修改须可保存');
assert.ok(votesViewSrc.includes('实时投票情况'), '投票列表须有实时情况入口');
assert.ok(votesViewSrc.includes('setInterval'), '实时面板须自动刷新');
assert.ok(votesViewSrc.includes('c.totalVotes'), '列表须展示总票数');
assert.ok(votesViewSrc.includes('live.lastVotedAt'), '实时面板须展示最近投票时间');
assert.ok(votesViewSrc.includes('voters'), '实时面板须展示投票人明细');
assert.ok(read('packages/shared/src/schemas/vote.ts').includes('id: idSchema.optional()'), '投票方案输入须允许带 id 走更新');

/* ---------- 第 26 组：海报左上角标题可配置（留空回退现有默认文案） ---------- */
const posterSettingsSchema = read('packages/shared/src/schemas/settings.ts');
assert.ok(posterSettingsSchema.includes('brandTitle'), '海报配置 schema 须支持标题');
assert.ok(posterSettingsSchema.includes('海报标题至少 2 个字符'), '标题过短须拒绝');
assert.ok(read('packages/shared/src/types/domain.ts').includes('brandTitle: string | null'), '海报配置 DTO 须下发标题');
const settingsSrc = read('apps/server/src/modules/settings.ts');
assert.ok(settingsSrc.includes('poster_brand_title'), '标题须持久化到 app_settings');
assert.ok(settingsSrc.includes('brandTitle: map.get(BRAND_TITLE_KEY)'), '读取海报配置须带标题');
assert.ok(settingsSrc.includes('writeSetting(BRAND_TITLE_KEY, brandTitle)'), '保存海报配置须写入标题');
const posterSrc = read('apps/admin/src/utils/poster.ts');
assert.ok(posterSrc.includes('export const DEFAULT_BRAND_TITLE'), '海报须有默认标题常量');
assert.ok(posterSrc.includes("CAT'S PAW · 猫爪摄影会"), '默认标题须保持现有文案');
assert.ok(posterSrc.includes('drawBrandBlock(ctx, block, brandTitle, pal)'), '海报须使用配置标题');
assert.ok(posterSrc.includes('brandTitle: string | null = null'), '导出函数须接收标题参数');
assert.ok(eventsView.includes('brandTitleDraft'), '后台须提供标题输入');
assert.ok(eventsView.includes('DEFAULT_BRAND_TITLE'), '后台须提示默认标题');
assert.ok(eventsView.includes('siteQrUrl: siteQrUrl.value'), '导出须传入网站二维码');
assert.ok(S.posterSettingsUpdateSchema.safeParse({ qrUrl: null, brandTitle: '我的摄影会' }).success, '合法标题须通过校验');
assert.ok(!S.posterSettingsUpdateSchema.safeParse({ qrUrl: null, brandTitle: '猫' }).success, '单字标题须被拒绝');
assert.ok(S.posterSettingsUpdateSchema.parse({ qrUrl: null, brandTitle: '' }).brandTitle === null, '空标题须归一为默认');

/* ---------- 海报设计器（低代码版式）：拖拽排版 + 版式持久化 ---------- */
const posterLayoutSrc = read('packages/shared/src/schemas/poster.ts');
assert.ok(posterLayoutSrc.includes('POSTER_CANVAS'), '版式须定义 1080×1620 画布常量');
assert.ok(posterLayoutSrc.includes('width: 1080') && posterLayoutSrc.includes('height: 1620'), '画布尺寸须与导出 PNG 一致');
assert.ok(posterLayoutSrc.includes("'stage2'"), '版式须支持第二模特图区块');
assert.ok(posterLayoutSrc.includes("'wardrobe'") && posterLayoutSrc.includes("'venue'"), '版式须含服装与场地区块');
assert.ok(posterLayoutSrc.includes('posterLayoutSchema'), '版式须有 zod schema 统一校验');
assert.ok(posterLayoutSrc.includes('posterPresetOf'), '版式须提供预设（经典/双人/通栏）');
// 预设必须包含服装与场地，否则又会出现「导出没带图和衣服图」
const classicPreset = posterLayoutSrc.slice(
  posterLayoutSrc.indexOf('const CLASSIC'),
  posterLayoutSrc.indexOf('const DUO'),
);
assert.ok(classicPreset.includes("mk('wardrobe'") && classicPreset.includes("mk('venue'"),
  '经典预设须含服装与场地区块');
const duoPreset = posterLayoutSrc.slice(
  posterLayoutSrc.indexOf('const DUO'),
  posterLayoutSrc.indexOf('const COMPACT'),
);
assert.ok(duoPreset.includes("mk('wardrobe'") && duoPreset.includes("mk('venue'"),
  '双人预设也须含服装与场地区块（此前 duo 丢图）');
assert.ok(duoPreset.includes("mk('stage2'"), '双人预设须含第二模特图');
assert.ok(posterLayoutSrc.includes('nextBlockId'), '新增区块须自动分配不冲突 id');

// 持久化：版式单独存一个键，保存设计器不得清掉二维码
const settingsSrc2 = read('apps/server/src/modules/settings.ts');
assert.ok(settingsSrc2.includes('LAYOUT_KEY'), '版式须单独持久化');
assert.ok(settingsSrc2.includes("'poster_layout'"), '版式存储键须为 poster_layout');
assert.ok(settingsSrc2.includes('parseLayout'), '读取版式须容错解析');
assert.ok(settingsSrc2.includes('poster_layout'), '版式须落 app_settings');
assert.ok(settingsSrc2.includes("/layout"), '版式须有独立读写端点，避免覆盖二维码');
assert.ok(read('packages/shared/src/schemas/settings.ts').includes('posterLayoutUpdateSchema'),
  '版式保存须有专用 schema');
assert.ok(read('packages/shared/src/api/endpoints.ts').includes('/admin/settings/poster/layout'),
  'shared 端点须含版式接口');
assert.ok(read('packages/shared/src/api/client.ts').includes('posterLayout'), 'API 客户端须提供版式读写');

// 渲染器：区块化后仍须带上服装 / 场地 / 两枚二维码
const renderSrc = read('apps/admin/src/utils/poster.ts');
assert.ok(renderSrc.includes('renderPoster'), '海报须有统一的区块渲染入口');
assert.ok(renderSrc.includes('wardrobeUrls?.[0]'), '海报须加载当日服装图');
assert.ok(renderSrc.includes('venueUrls?.[0]'), '海报须加载场地照片');
assert.ok(renderSrc.includes("case 'wardrobe'") && renderSrc.includes("case 'venue'"),
  '渲染器须绘制服装与场地区块');
assert.ok(renderSrc.includes("case 'qrSite'"), '渲染器须支持网站二维码区块');
assert.ok(renderSrc.includes('block.imageUrl'), '区块须支持替换图片源');
assert.ok(renderSrc.includes('.filter((b) => b.visible)'), '隐藏区块不得出现在导出图里');
assert.ok(renderSrc.includes('presetLayout'), '导出须能回退到预设版式');

// 设计器交互
const designerSrc = read('apps/admin/src/components/PosterDesigner.vue');
assert.ok(designerSrc.includes('beginDrag'), '设计器须支持拖拽区块');
assert.ok(designerSrc.includes('resize-se') && designerSrc.includes('resize-nw'), '设计器须支持四角缩放');
assert.ok(designerSrc.includes('ArrowLeft'), '设计器须支持方向键微调');
assert.ok(designerSrc.includes('renderPoster'), '设计器预览须复用真实渲染器（所见即所得）');
assert.ok(designerSrc.includes('posterLayoutSchema.safeParse'), '保存前须按同一 schema 自检');
assert.ok(designerSrc.includes('duplicateBlock'), '设计器须支持复制区块');
assert.ok(designerSrc.includes('toFront') && designerSrc.includes('toBack'), '设计器须支持置顶/置底');
assert.ok(designerSrc.includes('addBlock'), '设计器须支持添加区块');
// 画布与热区必须同尺度：高度交给 aspect-ratio，宽度量准，否则框和内容会错位/拉伸
assert.ok(designerSrc.includes('aspect-ratio: 1080 / 1620'), '画布容器须用 aspect-ratio 锁定比例，避免图片被拉伸');
// 三栏之后高度预算分两级：--pd-pane-h（弹窗内可用栏高）再扣掉画布栏自身的控制条得到 --pd-canvas-h
// 画布只能吃 --pd-canvas-h，写回 --pd-pane-h 会让画布比可用空间高出控制条那一段，视口又出滚动条
assert.ok(/max-width: calc\(var\(--pd-canvas-h\) \* 0\.6667\)/.test(designerSrc), '画布须按可用高度限制宽度，保证整张一屏可见');
assert.ok(designerSrc.includes('--pd-canvas-h: calc(var(--pd-pane-h) -'), '须有 --pd-canvas-h 从栏高里扣掉画布栏控制条与提示行');
assert.ok(designerSrc.includes('watch(stageViewportEl'), '须在画布视口元素出现后测量宽度（v-if 渲染时机；量视口而非内层，避免缩放正反馈）');
assert.ok(designerSrc.includes('if (w > 0) baseW.value = w'), '量到 0 时不得覆盖已有基准宽度（baseW 为视口宽，zoom 另算）');
// 预览必须画在模板里那个固定 canvas 上，不能替换 DOM 节点（替换会丢 scoped 样式，导致内容不跟框动）
assert.ok(designerSrc.includes('ctx.drawImage(rendered, 0, 0)'), '预览须把渲染结果画到固定 canvas，而不是更换节点');
assert.ok(!designerSrc.includes('replaceChild'), '不得用 replaceChild 替换预览 canvas');
// 点击层必须与画面一致：热区按 z 排序，跳过的区块不拦截点击
assert.ok(designerSrc.includes('v-for="b in hitOrderBlocks"'), '热区须按 z 顺序渲染（否则点到的和看到的不是同一个）');
assert.ok(designerSrc.includes('const hitOrderBlocks = orderedBlocks'), '热区顺序须等同渲染顺序');
assert.ok(designerSrc.includes('is-skipped'), '本场不绘制的区块须标记为跳过');
assert.ok(designerSrc.includes("'is-skipped': skippedInRender.has(b.id)"), '跳过状态须反映到热区样式上');
assert.ok(designerSrc.includes('skippedInRender'), '须计算「本场不绘制的区块」并禁用其点击');
assert.ok(designerSrc.includes('onDiagnostics'), '渲染器须回报实际跳过的区块，供设计器对齐点击层');
assert.ok(renderSrc.includes('onDiagnostics?.({ skippedIds'), '渲染器须在结束时回报跳过清单');
// 重叠时能选到下层区块
assert.ok(designerSrc.includes('onHotspotClick'), '点击须走统一的选中逻辑');
assert.ok(designerSrc.includes('ev.altKey'), '须支持 Alt+点击在重叠区块间循环选中');
// 拖动对齐辅助线
assert.ok(designerSrc.includes('guides'), '设计器须有对齐辅助线');
assert.ok(designerSrc.includes('collectSnapTargets'), '须收集其它区块的边缘/中线作为吸附目标');
assert.ok(designerSrc.includes('snapAnchors'), '须把区块锚点吸附到参考线');
assert.ok(designerSrc.includes('poster-guide'), '须有辅助线的渲染节点');
assert.ok(designerSrc.includes('guides.value = { vertical: [], horizontal: [] }'), '松手后须清掉辅助线');
assert.ok(eventsView.includes('PosterDesigner'), '场次页须接入海报设计器');
assert.ok(eventsView.includes('openDesigner'), '导出弹窗须提供设计器入口');

// 区块之间不得互相压字：宽高都要参与排版计算
assert.ok(renderSrc.includes('availH'), '标题须按区块可用高度退字号');
assert.ok(renderSrc.includes('const clipped = '), '文字区块须限制在自己的矩形内绘制');
assert.ok(renderSrc.includes("case 'wardrobe': return '当日服装'"), '服装图须带「当日服装」角标');
assert.ok(renderSrc.includes("case 'venue': return '场地照片'"), '场地图须带「场地照片」角标');

/* ---------- 第 27 组：前台场次拆「猫爪 / 玉竹」+ 报名截止只读分组 ---------- */
const webEventsView = read('apps/web/src/views/EventsView.vue');
const webEventCard = read('apps/web/src/components/EventCard.vue');
assert.ok(webEventsView.includes("{ key: 'cat', label: '猫爪'"), '前台须有「猫爪」Tab');
assert.ok(webEventsView.includes("{ key: 'jade', label: '玉竹'"), '前台须有「玉竹」Tab');
assert.ok(webEventsView.includes("e.visibility === 'PUBLIC'"), '猫爪须只含公开场次');
assert.ok(webEventsView.includes("e.visibility !== 'PUBLIC'"), '玉竹须含会员场次（VIP + SVIP）');
assert.ok(webEventsView.includes("session.level !== 'NONE'"), '普通会员不得看到玉竹入口');
assert.ok(!webEventsView.includes('仅对相应会员可见'), '不得再强调会员专属场的可见性');
assert.ok(webEventsView.includes('isRegistrationClosed'), '须按报名截止时间区分场次');
assert.ok(webEventsView.includes('e.registrationCloseAt'), '截止判断须用报名截止时间');
assert.ok(webEventsView.includes('报名已截止'), '报名截止场次须单独分组展示');
assert.ok(webEventsView.includes('仅供查看'), '截止分组须提示只读');
assert.ok(/<EventCard[^>]*:event="event" closed/.test(webEventsView), '截止场次卡片须传 closed 只读标记');
assert.ok(webEventCard.includes('closed?: boolean'), '卡片须支持只读截止态');
assert.ok(webEventCard.includes("closed ? 'div' : 'RouterLink'"), '截止场次整卡不可点击、不进详情');
assert.ok(webEventCard.includes('报名已截止'), '截止场次须展示截止状态而非「查看详情」');

/* ---------- 第 28 组：优惠券（发放/场次开关/逐席核销/退款退券） ---------- */
const couponSchemaSrc = read('packages/shared/src/schemas/coupon.ts');
const couponsModuleSrc = read('apps/server/src/modules/coupons.module.ts');
const migrationsSrc = read('apps/server/src/migrations/015_coupons.sql');
const registrationModuleSrc = read('apps/server/src/modules/registrations.module.ts');
const webEventDetail = read('apps/web/src/views/EventDetailView.vue');
const adminCouponsView = read('apps/admin/src/views/CouponsView.vue');

// 份额：折扣在最终价基础上打，立减不越过原价，可减到 0
// 注意 discountBp 是「实付比例」：85 折 = 8500bp = 实付 85%，减免额 = 18900 × 15% = 2835
// （曾把 18900 × 85% = 16065 当成减免额，导致 8 折券只收原价 20%）
assert.equal(S.couponDiscountOf({ type: 'DISCOUNT', discountBp: 8500 }, 18900), 2835, '折扣券须按最终价打 85 折（返回减免额）');
assert.equal(S.couponDiscountOf({ type: 'DISCOUNT', discountBp: 8500, maxDiscountCent: 2000 }, 18900), 2000, '折扣券须受封顶限制');
assert.equal(S.couponDiscountOf({ type: 'DISCOUNT', discountBp: 10000 }, 18900), 0, '10 折即无减免');
assert.equal(S.couponDiscountOf({ type: 'DISCOUNT', discountBp: 8000 }, 14900), 2980, '8 折：149 积分应减 29.8');
assert.equal(S.couponDiscountOf({ type: 'AMOUNT', amountCent: 5000 }, 3000), 3000, '立减券不得超过原价');
assert.equal(S.couponDiscountOf({ type: 'AMOUNT', amountCent: 5000 }, 5000), 5000, '立减可减到 0 元');

// 发券契约：类型互斥、门槛/封顶可留空、批量 1–50
const oneCoupon = {
  wechatIds: ['svip_catpaw'], title: '全场 85 折', type: 'DISCOUNT', discountBp: 8500,
};
assert.ok(S.adminCouponIssueSchema.safeParse(oneCoupon).success, '合法折扣券须通过校验');
assert.ok(!S.adminCouponIssueSchema.safeParse({ ...oneCoupon, amountCent: 1000 }).success, '折扣券不得同时填立减金额');
assert.ok(!S.adminCouponIssueSchema.safeParse({ ...oneCoupon, type: 'AMOUNT' }).success, '立减券不得带折扣比例');
assert.ok(!S.adminCouponIssueSchema.safeParse({ ...oneCoupon, wechatIds: [] }).success, '发券微信号不得为空');
assert.ok(!S.adminCouponIssueSchema.safeParse({ ...oneCoupon, title: '券' }).success, '券名过短须拒绝');
assert.ok(S.adminCouponIssueSchema.safeParse({
  wechatIds: ['a', 'b'], title: '满 150 减 50', type: 'AMOUNT', amountCent: 5000, minSpendCent: 15000,
}).success, '立减券 + 门槛须通过校验');

// 报名契约：券数不得多于名额；未选券默认空数组
const regSeats = (over) => S.registrationCreateSchema.safeParse({ eventId: '1', sessionId: '11', seats: 1, ...over });
assert.ok(regSeats({ couponIds: [] }).success, '不选券须可提交');
assert.ok(!regSeats({ seats: 2, couponIds: ['1', '2', '3'] }).success, '券数超过名额须拒绝');
assert.ok(!regSeats({ couponIds: ['1', '1'] }).success, '重复券须拒绝');

// 服务端：开关、逐席占用、条件核销、退款/取消退券、动态过期
assert.ok(couponsModuleSrc.includes("mine.get('/'"), '须提供我的优惠券接口');
assert.ok(couponsModuleSrc.includes('releaseCouponOf'), '须提供退券方法');
assert.ok(couponsModuleSrc.includes('expires_at <= NOW(3)'), '过期须按时间动态判定');
assert.ok(couponSchemaSrc.includes('优惠券数量不能超过报名名额数') || read('packages/shared/src/schemas/event.ts').includes('优惠券数量不能超过报名名额数'), '券数与名额须双向校验');
assert.ok(registrationModuleSrc.includes('if (!event.allow_coupon) throw new AppError(BIZ_CODES.COUPON_NOT_ALLOWED)'), '场次关券须拦新报名');
assert.ok(registrationModuleSrc.includes('FOR UPDATE'), '取券须加行锁防并发重复核销');
assert.ok(/UPDATE coupons SET status = 'USED'[\s\S]*?AND status = 'UNUSED'/.test(registrationModuleSrc), '核销须带状态条件更新');
assert.ok(registrationModuleSrc.includes('original_fee_cent'), '报名须记录原价用于展示折扣');
assert.ok(read('apps/server/src/modules/balance.module.ts').includes('await releaseCouponOf(conn, String(reg.id))'), '退款通过后须退券');
assert.ok(read('apps/server/src/modules/events.module.ts').includes('await releaseCouponOf(conn, regId)'), '场次取消须退券');
assert.ok(S.BIZ_CODES.COUPON_INVALID === 4022 && S.BIZ_CODES.COUPON_NOT_ALLOWED === 4023, '券错误码须稳定');
assert.ok(S.COUPON_STATUSES.includes('EXPIRED') && !S.COUPON_STATUSES.includes('USED_UP'), '券状态枚举须含动态过期');

// 迁移与回滚
assert.ok(migrationsSrc.includes('CREATE TABLE IF NOT EXISTS coupons'), '须新建 coupons 表');
assert.ok(migrationsSrc.includes('allow_coupon TINYINT(1) NOT NULL DEFAULT 1'), '场次须有券开关且默认允许');
assert.ok(migrationsSrc.includes('original_fee_cent') && migrationsSrc.includes('discount_cent'), '报名须落原价与折扣快照');
assert.ok(migrationsSrc.includes('回滚'), '迁移须写明回滚思路');

// 双端界面
assert.ok(webEventDetail.includes('api.coupons.mine()'), '报名弹窗须加载我的优惠券');
assert.ok(webEventDetail.includes('每个名额只能用 1 张券') || webEventDetail.includes('每个名额仅可使用 1 张优惠券'), '须提示一名额一张券');
assert.ok(webEventDetail.includes('本场次不可使用优惠券'), '场次关券须在前台提示');
assert.ok(webEventDetail.includes('基准积分') && webEventDetail.includes('本次消耗'), '确认弹窗须拆分基准积分与券后消耗');
assert.ok(read('apps/web/src/views/ProfileView.vue').includes('我的优惠券'), '个人中心须可查看优惠券');
assert.ok(read('apps/web/src/views/MyRegistrationsView.vue').includes('discountCent'), '我的报名须展示折后信息');
assert.ok(eventsView.includes('allowCoupon'), '后台场次编辑须有券开关');
assert.ok(adminCouponsView.includes('生成') || adminCouponsView.includes('发放'), '后台须可发券');
assert.ok(adminCouponsView.includes('DISCOUNT') && adminCouponsView.includes('AMOUNT'), '后台须支持折扣券与立减券');
assert.ok(read('apps/admin/src/router/index.ts').includes("path: 'coupons'"), '后台须有优惠券路由');
assert.ok(read('apps/admin/src/views/RegistrationsView.vue').includes('originalFeeCent'), '后台报名列表须展示原价与折扣');

// ---- 30) 积分化与协议同意留痕 ----
// 1 积分 = 1 元；账本仍按分存储，展示换算不得丢精度
assert.equal(S.CENT_PER_POINT, 100, '1 积分须等于 1 元');
assert.equal(S.pointsOf(29800), 298, '298 元须显示为 298 积分');
assert.equal(S.formatPoints(24850), '248.5', '非整数积分须保留小数');
assert.equal(S.pointsToCent(248.5), 24850, '积分录入须准确换算回分');
assert.equal(S.messageFor(S.BIZ_CODES.BALANCE_INSUFFICIENT), '积分不足', '余额不足提示须改为积分不足');

const legalSrc = read('packages/shared/src/legal.ts');
assert.ok(/LEGAL_VERSION = '\d{4}-\d{2}-\d{2}'/.test(legalSrc), '须定义协议版本号');
assert.ok(!S.consentAcceptSchema.safeParse({}).success, '同意接口须拒绝空请求');
assert.ok(S.consentAcceptSchema.safeParse({ agreed: true }).success, '同意接口须接受明确勾选');
assert.ok(read('packages/shared/src/api/endpoints.ts').includes('consents:'), '须声明同意状态端点');

const consentMigration = read('apps/server/src/migrations/016_user_consents.sql');
assert.ok(consentMigration.includes('CREATE TABLE IF NOT EXISTS user_consents'), '须新建同意留痕表');
assert.ok(consentMigration.includes('UNIQUE KEY uk_user_type_version'), '同一版本同意须唯一');
assert.ok(consentMigration.includes('回滚'), '迁移须写明回滚思路');
assert.ok(read('apps/server/src/modules/index.ts').includes('mountConsents(app)'), '同意模块须挂载');
const consentsModuleSrc = read('apps/server/src/modules/consents.module.ts');
assert.ok(consentsModuleSrc.includes('/me/consents') && consentsModuleSrc.includes('validateBody(consentAcceptSchema)'), '同意接口须校验明确勾选');
const authSvcSrc = read('apps/server/src/modules/auth/service.ts');
assert.ok(authSvcSrc.includes('INSERT IGNORE INTO user_consents'), '注册须写入同意留痕');

assert.ok(read('apps/web/src/router/index.ts').includes("path: '/terms'") && read('apps/web/src/router/index.ts').includes("path: '/privacy'"), '前台须有协议与隐私页路由');
assert.ok(read('apps/web/src/views/LoginView.vue').includes('agreed'), '注册须有同意勾选');
assert.ok(read('apps/web/src/components/ConsentGate.vue').includes('api.consents.accept()'), '存量用户须能补勾同意');
assert.ok(read('apps/web/src/layouts/WebLayout.vue').includes('湘ICP备2026012181号-2'), '页脚须展示备案号');
assert.ok(read('apps/web/index.html').includes('noindex'), '前台须禁止搜索引擎收录');
assert.ok(read('apps/web/public/robots.txt').includes('Disallow: /'), 'robots 须全站禁止收录');
assert.ok(read('apps/admin/src/utils/labels.ts').includes("BALANCE_ADJUST: '积分调账'"), '后台审计文案须改为积分');

/* ---------- 第 31 组：注册入口隐藏、未登录导航、退款场次回填、权限日志对象 ---------- */
const loginSrc = read('apps/web/src/views/LoginView.vue');
assert.ok(loginSrc.includes('const SHOW_REGISTER = false'), '注册入口须暂时隐藏');
assert.ok(loginSrc.includes('v-if="SHOW_REGISTER"'), '登录/注册切换须受开关控制');
assert.ok(loginSrc.includes('账号由管理员开通'), '登录页须提示账号由管理员开通');

const layoutSrc = read('apps/web/src/layouts/WebLayout.vue');
assert.ok(layoutSrc.includes('if (!session.user) return base'), '未登录不得展示我的报名与个人中心');

assert.ok(/interface RefundOrderDto[\s\S]*?eventTitle: string \| null/.test(read('packages/shared/src/types/domain.ts')),
  '退款单契约须回填场次名称');
assert.ok(balanceSrc.includes('LEFT JOIN registrations reg ON reg.id = r.registration_id'),
  '后台退款列表须 join 报名 / 场次');
assert.ok(balanceSrc.includes('s.label AS session_label'), '后台退款列表须带出时段名称');
assert.ok(read('apps/admin/src/views/FinanceView.vue').includes('r.eventTitle'), '退款审核列表须展示场次');

const permDtoSrc = read('apps/server/src/domain/dto.ts');
assert.ok(/permissionLogDtoOf[\s\S]*?targetType: 'user'[\s\S]*?target_user_id/.test(permDtoSrc),
  '权限日志须回填对象，避免列表显示 undefined');

/* ---------- 第 32 组：手动录入 + 后台易用性 ---------- */
// 手动录入已与自助登记对齐：名额、优惠券、扣积分/线下收款/免费由运营显式指定
const manualOk = S.adminRegistrationCreateSchema.safeParse({
  wechatId: 'u1_catpaw', eventId: '1', sessionId: '2',
});
assert.ok(manualOk.success && manualOk.data.settleMode === 'OFFLINE_UNPAID',
  '手动录入默认「线下待收」');
assert.ok(manualOk.data.seats === 1 && Array.isArray(manualOk.data.couponIds),
  '手动录入默认 1 个名额、不使用优惠券');
assert.ok(!S.adminRegistrationCreateSchema.safeParse({ eventId: '1', sessionId: '2' }).success, '手动录入须填微信号');
assert.ok(
  !S.adminRegistrationCreateSchema.safeParse({
    wechatId: 'u1_catpaw', eventId: '1', sessionId: '2', settleMode: 'NOT_REQUIRED',
  }).success,
  '结算方式只允许 CREDIT / OFFLINE_PAID / OFFLINE_UNPAID / FREE',
);
assert.ok(
  !S.adminRegistrationCreateSchema.safeParse({
    wechatId: 'u1_catpaw', eventId: '1', sessionId: '2', seats: 1, couponIds: ['c1', 'c2'],
  }).success,
  '优惠券数量不得超过名额数',
);
assert.ok(
  !S.adminRegistrationCreateSchema.safeParse({
    wechatId: 'u1_catpaw', eventId: '1', sessionId: '2', seats: 2, couponIds: ['c1', 'c1'],
  }).success,
  '同一张券不得重复使用',
);

const regModuleSrc = read('apps/server/src/modules/registrations.module.ts');
assert.ok(regModuleSrc.includes("admin.post('/', validateBody(adminRegistrationCreateSchema)"), '须提供后台手动录入接口');
assert.ok(regModuleSrc.includes("admin.get('/lookup'"), '须提供微信号校验接口，运营无需会员管理权限');
assert.ok(regModuleSrc.includes("action: 'REGISTRATION_MANUAL_CREATE'"), '手动录入须写审计日志');
assert.ok(regModuleSrc.includes('capacity_used + ? <= capacity'), '手动录入须按名额数原子校验余量，避免超卖');
assert.ok(regModuleSrc.includes('effectiveLevel('), '手动录入须按账号当前有效等级取价');
// 与自助登记同一套券校验：归属/状态/过期/门槛
const manualFnSrc = regModuleSrc.slice(
  regModuleSrc.indexOf('async function createManualRegistration'),
  regModuleSrc.indexOf('export function mountRegistrations'),
);
assert.ok(manualFnSrc.includes('couponDiscountOf'), '手动录入须用与自助登记相同的券折扣算法');
assert.ok(manualFnSrc.includes("coupon.status !== 'UNUSED'"), '手动录入须校验券状态');
assert.ok(manualFnSrc.includes('min_spend_cent'), '手动录入须校验券门槛');
assert.ok(manualFnSrc.includes('allow_coupon'), '手动录入须遵守场次的「允许用券」开关');
assert.ok(manualFnSrc.includes("op: 'FREEZE'"), '选「扣积分」时须走账本冻结，与自助登记同链路');
assert.ok(manualFnSrc.includes('BALANCE_INSUFFICIENT'), '扣积分前须校验余额');
assert.ok(manualFnSrc.includes('MAX_SEATS_PER_EVENT'), '手动录入须遵守同一场次名额上限');
assert.ok(manualFnSrc.includes("'MANUAL'"), '手动录入须显式写 source=MANUAL');
// 弹窗用选人下拉的返回值判断余额，少这个字段会员会被误判成「无积分账户」
assert.ok(
  regModuleSrc.includes('availableCent: balanceOf.get') && regModuleSrc.includes('availableCent: balRows[0]'),
  '选人与 lookup 两端都必须返回可用积分，否则手动录入会误判余额不足',
);
assert.ok(
  read('apps/admin/src/views/RegistrationsView.vue').includes('refreshLookup'),
  '选人后须再查一次权威账号信息，不能只信下拉缓存',
);

const regViewSrc = read('apps/admin/src/views/RegistrationsView.vue');
assert.ok(regViewSrc.includes('api.admin.registrations.create'), '报名管理须接入手动录入');
assert.ok(regViewSrc.includes('手动录入报名') && regViewSrc.includes('UserPicker'), '手动录入须有入口与下拉选人');
assert.ok(regViewSrc.includes("paymentFilter = 'UNPAID'"), '报名管理须支持待收款快捷筛选');
assert.ok(read('apps/admin/src/views/DashboardView.vue').includes("'/registrations?pay=UNPAID'"), '概览待收款须直达筛选结果');
assert.ok(read('apps/admin/src/views/DashboardView.vue').includes("'/finance?tab=refunds'"), '概览待审核退款须直达退款页签');
assert.ok(read('apps/admin/src/views/FinanceView.vue').includes("route.query.tab"), '财务页须支持页签深链');
assert.ok(read('apps/admin/src/views/EventsView.vue').includes('>报名名单<'), '场次行操作须写明「报名名单」');
assert.ok(read('apps/admin/src/views/GovernanceView.vue').includes("label: '报名记录'"), '脱敏导出须用中文对象名');


/* ---------- 第 33 组：后台整体优化（审计筛选 / 操作人回填 / 表格折行） ---------- */
const auditQueryOk = S.auditLogQuerySchema.safeParse({ action: 'USER_PASSWORD_RESET', keyword: 'admin' });
assert.ok(auditQueryOk.success && auditQueryOk.data.page === 1 && auditQueryOk.data.pageSize === 20,
  '审计日志查询须支持 action / keyword 且保留分页默认值');
assert.ok(!S.auditLogQuerySchema.safeParse({ action: 'x'.repeat(65) }).success, '审计日志动作筛选须限长');

assert.ok(read('packages/shared/src/types/domain.ts').includes('actorWechatId: string | null'),
  '审计日志契约须回填操作人微信号');
assert.ok(adminModuleSrc.includes('u.wechat_id AS actor_wechat_id'), '审计 / 权限日志须 join 出操作人微信号');
assert.ok(adminModuleSrc.includes('LEFT JOIN users t ON t.id = p.target_user_id'), '权限日志须 join 出对象微信号');
assert.ok(adminModuleSrc.includes('auditLogQuerySchema'), '两条日志路由须使用扩展后的查询 schema');

const adminCss = read('apps/admin/src/style.css');
assert.ok(adminCss.includes('.clamp-1') && adminCss.includes('.clamp-2'),
  '后台表格使用的 clamp 工具类必须有定义，否则标题换行撑高行高');
assert.ok(read('apps/admin/src/views/FinanceView.vue').includes('refundKeyword')
  && read('apps/admin/src/views/FinanceView.vue').includes('txnKeyword'), '财务退款与流水须支持关键词筛选');
assert.ok(read('apps/admin/src/views/GovernanceView.vue').includes('auditAction'), '治理页须支持按动作筛选审计日志');
assert.ok(read('apps/admin/src/views/VotesView.vue').includes('visibleVoters'), '投票实时明细须支持投票人过滤');
assert.ok(read('apps/admin/src/views/EventsView.vue').includes("route.query.new === '1'"), '概览「新建场次」须直接打开弹窗');

/* ---------- 第 34 组：下拉选人 / 表单默认值 / 时段名额可视化 / 筛选导出 ---------- */
const optQueryOk = S.adminUserOptionsQuerySchema.safeParse({ keyword: 'vip', limit: '50' });
assert.ok(optQueryOk.success && optQueryOk.data.limit === 50, '选人选项查询须支持 keyword/limit 且 coerce 数字');
assert.ok(!S.adminUserOptionsQuerySchema.safeParse({ limit: 51 }).success, '选人选项须限上限，避免一次拉全表');
assert.ok(S.adminRegistrationListQuerySchema.safeParse({ eventId: '1', sessionId: '2' }).success, '报名列表查询须声明 sessionId 筛选');
assert.ok(read('packages/shared/src/schemas/event.ts').includes('freeCancelBeforeHours: 48'), '新建场次默认免费取消须为 48 小时');

const eventsViewSrc = read('apps/admin/src/views/EventsView.vue');
assert.ok(eventsViewSrc.includes("venue: '咕咕摄影棚'") && eventsViewSrc.includes('refundFreeHours: 48'), '场次表单默认须为咕咕摄影棚 / 48 小时');
assert.ok(eventsViewSrc.includes('例：猫爪社摄影会·犬了个牙') && eventsViewSrc.includes('例：仪玄OL') && eventsViewSrc.includes('例：咕咕摄影棚'), '标题/副标题/场地示例须用新文案');
assert.ok(eventsViewSrc.includes('名额/名单') && eventsViewSrc.includes('查看名单') && eventsViewSrc.includes('已满'), '场次管理须可视化时段名额与名单');
assert.ok(regViewSrc.includes('时段名额：') && regViewSrc.includes('sessionFilter'), '报名管理须有时段占用条与时段筛选');
assert.ok(regViewSrc.includes('导出筛选结果') && regViewSrc.includes('\\uFEFF'), '报名管理须导出筛选结果（CSV 带 BOM）');
assert.ok(read('apps/admin/src/views/CouponsView.vue').includes('UserPicker') && read('apps/admin/src/views/CouponsView.vue').includes('multiple'), '发券对象须改为下拉多选');
/**
 * 选人选项端点必须存在，且**不能**只挂在对 admin:registration:write 有硬要求的 admin 组上。
 * 财务要用它发起积分调账，但财务没有报名写权限，所以该端点需走「任一能力」的独立 router。
 */
assert.ok(
  regModuleSrc.includes("picker.get('/users'") || regModuleSrc.includes("admin.get('/users'"),
  '须提供选人选项端点，运营无需会员管理权限',
);
assert.ok(
  regModuleSrc.includes('requireAnyCapability') && regModuleSrc.includes("'admin:balance:adjust:request'"),
  '选人选项端点须放宽给财务（调账选人），否则财务下拉列表为空',
);
assert.ok(regModuleSrc.includes('session_capacity_used'), '报名列表须回填时段容量，供余位/已满展示');
assert.ok(read('packages/shared/src/api/client.ts').includes('userOptions'), 'client 须提供选人选项方法');

/* ---------- 第 35 组：赠送积分（赠金）——单一余额 + BONUS 标记 ---------- */
// 契约：调账 / 授予 / 录入 / 导入四处入口都能带赠送，且各有边界
assert.ok(S.BALANCE_BIZ_TYPES.includes('BONUS'), 'biz_type 枚举须含 BONUS');
assert.equal(S.labelOf('BONUS'), '赠送积分', 'BONUS 须有中文标签「赠送积分」');

const adjustOk = S.balanceAdjustmentSchema.safeParse({ wechatId: 'catpaw01', amountCent: 10000, bonusCent: 2000, reason: '充值赠送' });
assert.ok(adjustOk.success, '调账应接受随充值的赠送积分');
assert.ok(!S.balanceAdjustmentSchema.safeParse({ wechatId: 'catpaw01', amountCent: -5000, bonusCent: 2000, reason: '退款扣减' }).success, '赠送只能随正数充值，扣减不得带赠送');
assert.ok(!S.balanceAdjustmentSchema.safeParse({ wechatId: 'catpaw01', amountCent: 10000, bonusCent: -1, reason: '充值赠送' }).success, '赠送积分不能为负');

const grantOk = S.membershipGrantSchema.safeParse({ wechatId: 'catpaw01', level: 'VIP', startAt: '2026-11-01T00:00:00.000Z', amountYuan: 500, bonusYuan: 100, reason: '授予会员' });
assert.ok(grantOk.success, '授予会员应接受赠送积分');
assert.ok(S.membershipGrantBaseSchema.shape.bonusYuan, '授予 schema 须声明 bonusYuan');

const createOk = S.adminCreateUserSchema.safeParse({ wechatId: 'catpaw01', nickname: '测试用户', password: 'pass1234', level: 'VIP', balanceYuan: 500, bonusYuan: 100 });
assert.ok(createOk.success, '录入用户应接受赠送积分');
assert.ok(!S.adminCreateUserSchema.safeParse({ wechatId: 'catpaw01', nickname: '测试用户', password: 'pass1234', level: 'NONE', bonusYuan: 100 }).success, '普通用户不得带赠送积分');

const importRowBase = { row: 2, wechatId: 'catpaw01', nickname: '测试用户', level: 'VIP', expireAt: null, balanceCent: 50000, remark: null, status: 'OK', messages: [], exists: false, existingUserId: null };
assert.ok(S.memberImportRowSchema.safeParse({ ...importRowBase, bonusCent: 10000 }).success, '导入行应接受赠送积分列');
assert.ok(!S.memberImportRowSchema.safeParse({ ...importRowBase, bonusCent: -1 }).success, '导入赠送积分不能为负');

// DTO 契约：累计赠送为派生值（不新增账户列）
assert.ok(read('packages/shared/src/types/domain.ts').includes('bonusGrantedCent'), '余额账户 / 用户列表 DTO 须含 bonusGrantedCent');
assert.ok(read('packages/shared/src/types/imports.ts').includes('bonusCent'), '导入行 DTO 须含 bonusCent');

// 迁移 017：ENUM 末尾追加 BONUS + balance_adjustments.bonus_cent + 回滚先平账再删结构
const ddl17 = read('apps/server/src/migrations/017_bonus_points.sql');
assert.ok(/MODIFY biz_type ENUM\('REGISTRATION','REFUND','MANUAL_ADJUST','BONUS'\)/.test(ddl17), '017 须在 biz_type ENUM 末尾追加 BONUS');
assert.ok(ddl17.includes('ADD COLUMN bonus_cent'), '017 须为 balance_adjustments 增加 bonus_cent');
assert.ok(ddl17.includes('回滚') && ddl17.includes("DELETE FROM balance_transactions WHERE biz_type='BONUS'") && ddl17.includes('DROP COLUMN bonus_cent'), '017 须给出先平账再删结构的回滚步骤');

// 服务端四处入口都要落 BONUS 流水；累计赠送由 BONUS IN 求和派生，不改对账
const balanceSrc35 = read('apps/server/src/modules/balance.module.ts');
const membersSrc35 = read('apps/server/src/modules/memberships.module.ts');
for (const [name, src] of [['balance', balanceSrc35], ['admin', adminSrc], ['memberships', membersSrc35], ['member-import', importSrc]]) {
  assert.ok(src.includes("'BONUS'"), `${name} 须写入 BONUS 流水`);
}
assert.ok(balanceSrc35.includes("t.biz_type = 'BONUS' AND t.direction = 'IN'") && balanceSrc35.includes('bonus_granted_cent'), 'GET /balance 须由 BONUS IN 求和派生累计赠送');
assert.ok(balanceSrc35.includes('`bonus:${id}`'), '调账赠送须用独立幂等键 bonus:${id}，避免与本金唯一键冲突');
assert.ok(adminSrc.includes("biz_type = 'BONUS' AND direction = 'IN'") && adminSrc.includes('bonusGrantedCent'), '用户列表须派生累计赠送');
assert.ok(read('apps/server/src/domain/dto.ts').includes('bonusGrantedCent: Number(r.bonus_granted_cent'), 'dto 须映射 bonus_granted_cent → bonusGrantedCent');

// 双端界面：调账/授予/录入赠送输入、列表累计赠送、财务按业务筛选、前台 chip、驾驶舱统计
const financeView35 = read('apps/admin/src/views/FinanceView.vue');
assert.ok(financeView35.includes('bonusPoints') && financeView35.includes('bonusCent:'), '财务调账须有赠送输入并提交 bonusCent');
assert.ok(financeView35.includes('txnBizType') && financeView35.includes('BALANCE_BIZ_TYPES'), '财务流水须支持按业务类型（含赠送）筛选');
const membersView35 = read('apps/admin/src/views/MembersView.vue');
assert.ok(membersView35.includes('bonusYuan') && membersView35.includes('累计赠送'), '用户管理须有授予/录入赠送输入与累计赠送列');
assert.ok(read('apps/admin/src/views/CockpitView.vue').includes('bonusGrantedTotal'), '驾驶舱须统计会员累计赠送');
// 累计赠送随积分明细一起移到 /points 页
const pointsView35 = read('apps/web/src/views/PointsView.vue');
assert.ok(pointsView35.includes('bonusGrantedCent') && pointsView35.includes('累计赠送'), '积分明细页须展示累计赠送');


/* ---------- 第 36 组：报名来源（线上/线下）+ 退款渠道按支付方式而非会员等级 ---------- */
// 契约：报名来源枚举与标签；退款单带出支付状态，用于区分「积分回充 / 线下退款」
assert.ok(S.REGISTRATION_SOURCES.includes('ONLINE') && S.REGISTRATION_SOURCES.includes('MANUAL'), '报名来源枚举须含 ONLINE/MANUAL');
assert.equal(S.labelOf('ONLINE'), '线上报名', 'ONLINE 须有中文标签「线上报名」');
assert.equal(S.labelOf('MANUAL'), '线下录入', 'MANUAL 须有中文标签「线下录入」');
const domain36 = read('packages/shared/src/types/domain.ts');
assert.ok(/source: RegistrationSource;/.test(domain36), 'RegistrationDto 须含 source');
assert.ok(/paymentStatus: PaymentStatus \| null;/.test(domain36), 'RefundOrderDto 须含 paymentStatus（可空，用户端未 join 报名）');

// 迁移 018：registrations.source 默认 ONLINE + 回滚直接删列（纯展示列，无资金/状态语义）
const ddl18 = read('apps/server/src/migrations/018_registration_source.sql');
assert.ok(/ADD COLUMN source ENUM\('ONLINE','MANUAL'\) NOT NULL DEFAULT 'ONLINE'/.test(ddl18), '018 须为 registrations 增加 source 列，默认 ONLINE');
assert.ok(ddl18.includes('AFTER payment_status'), '018 source 列应紧随 payment_status');
assert.ok(ddl18.includes('回滚') && ddl18.includes('DROP COLUMN source'), '018 须给出删列回滚思路');

// 服务端：dto 映射来源与退款支付状态；退款列表 join 报名支付状态；手动录入写 MANUAL；资金路由仍看 payment_status
const dto36 = read('apps/server/src/domain/dto.ts');
assert.ok(dto36.includes("source: (r.source ?? 'ONLINE')"), 'registrationDtoOf 须映射 source 并兜底 ONLINE');
assert.ok(dto36.includes('paymentStatus: r.reg_payment_status'), 'refundDtoOf 须映射 reg_payment_status → paymentStatus');
const balance36 = read('apps/server/src/modules/balance.module.ts');
assert.ok(balance36.includes('reg.payment_status AS reg_payment_status'), '退款审核列表须 join 报名支付状态');
assert.ok(balance36.includes("const fromBalance = reg.payment_status === 'NOT_REQUIRED'"), '退款资金路由须仍按 payment_status（NOT_REQUIRED 才回充），不得按会员等级');
const reg36 = read('apps/server/src/modules/registrations.module.ts');
assert.ok(
  /payment_status, source\b/.test(reg36) && /'MANUAL'/.test(reg36),
  '手动录入 INSERT 须显式写 source=MANUAL',
);
assert.ok(!reg36.includes('wait_seq'), '报名 INSERT 不得再写已删除的 wait_seq 列');

// 后台：来源徽标 + 取消/审核文案按支付方式分支，移除「会员…立即回充」写死口径
const adminLabels36 = read('apps/admin/src/utils/labels.ts');
assert.ok(adminLabels36.includes('REGISTRATION_SOURCE') && adminLabels36.includes('线上报名') && adminLabels36.includes('线下录入'), '后台须有来源徽标配色表');
const regView36 = read('apps/admin/src/views/RegistrationsView.vue');
assert.ok(regView36.includes('metaOf(REGISTRATION_SOURCE, r.source)'), '报名列表须渲染来源徽标');
assert.ok(regView36.includes("r.paymentStatus === 'NOT_REQUIRED'") && !regView36.includes('会员会自动生成退款单'), '取消文案须按支付方式分支，移除写死的「会员会自动生成退款单」');
assert.ok(regView36.includes("'来源'"), '报名导出须含来源列');
const finView36 = read('apps/admin/src/views/FinanceView.vue');
assert.ok(finView36.includes("order.paymentStatus === 'NOT_REQUIRED'") && !finView36.includes('会员积分会立即回充，非会员需线下退款'), '退款审核文案须按支付方式分支，移除写死的「会员积分会立即回充」');
assert.ok(finView36.includes('refundChannel') && finView36.includes('积分回充') && finView36.includes('线下退款'), '退款列表须标识退款方式（积分回充/线下退款）');
assert.ok(finView36.includes('已通过，请线下退款'), '线下支付退款通过后的 notify 不得宣称回充积分');


/* ---------- 第 37 组：点1 投票页移动端图片完整显示 + 点击放大灯箱 ---------- */
const voteViewSrc = read('apps/web/src/views/VoteView.vue');
// 选项图 object-contain 完整显示（不裁剪）+ 固定 4:3 容器，移动端不塌高
assert.ok(voteViewSrc.includes('object-contain'), '投票选项图须 object-contain 完整显示，不得裁剪');
assert.ok(voteViewSrc.includes('aspect-[4/3]'), '投票选项图须有固定宽高比容器，移动端不塌高');
// 放大镜按钮独立放大，@click.stop 不触发整卡选择
assert.ok(voteViewSrc.includes('zoomOption') && voteViewSrc.includes('@click.stop="zoomOption(o.id)"'), '投票图须有独立放大按钮且不干扰选择');
assert.ok(voteViewSrc.includes('import ImageLightbox from'), '投票页须接入图片灯箱');
const lightboxSrc = read('apps/web/src/components/ImageLightbox.vue');
// Teleport 到 body + 高层级，避免被父级 overflow 裁剪（移动端「展示不全」根因）
assert.ok(lightboxSrc.includes('<Teleport to="body">') && lightboxSrc.includes('z-[200]'), '灯箱须 Teleport 到 body 且层级高于页面');
assert.ok(lightboxSrc.includes('onTouchStart') && lightboxSrc.includes('onTouchMove') && lightboxSrc.includes('onTouchEnd'), '灯箱须支持触屏手势（左右切换/下滑关闭）');
assert.ok(lightboxSrc.includes('toggleZoom') && lightboxSrc.includes('max-h-full max-w-full'), '灯箱须能切换原始大小/适应屏幕');

/* ---------- 第 38 组：点2 人工分批报名门槛 registerMinLevel（与 visibility 正交） ---------- */
assert.equal(S.BIZ_CODES.REGISTRATION_LEVEL_GATE, 4024, '须有报名门槛业务码');
assert.equal(S.messageFor(S.BIZ_CODES.REGISTRATION_LEVEL_GATE), '当前报名尚未开放到你的会员等级', '门槛提示须中文');
assert.equal(S.httpStatusFor(S.BIZ_CODES.REGISTRATION_LEVEL_GATE), 409, '门槛属业务状态冲突 → 409');
// 校验链：可见性 → 门槛 → 余额 → 容量；门槛=SVIP 时 VIP 看得到却报不了
assert.equal(decide({ event: { registerMinLevel: 'SVIP' }, level: 'VIP' }).reasonCode, S.BIZ_CODES.REGISTRATION_LEVEL_GATE);
assert.equal(decide({ event: { registerMinLevel: 'SVIP' }, level: 'SVIP' }).ok, true);
assert.equal(decide({ event: { registerMinLevel: 'VIP' }, level: 'VIP' }).ok, true);
// 门槛在可见性之后：visibility=SVIP 时 VIP 先被可见性拦截（不是门槛）
assert.equal(decide({ event: { visibility: 'SVIP', registerMinLevel: 'SVIP' }, level: 'VIP' }).reasonCode, S.BIZ_CODES.LEVEL_INSUFFICIENT);
// 门槛在余额/容量之前：即便余额为 0 / 已满，也先报门槛
assert.equal(decide({ event: { registerMinLevel: 'SVIP' }, level: 'VIP', availableCent: 0 }).reasonCode, S.BIZ_CODES.REGISTRATION_LEVEL_GATE);
assert.equal(decide({ event: { registerMinLevel: 'SVIP' }, level: 'VIP', session: { capacityUsed: 2 } }).reasonCode, S.BIZ_CODES.REGISTRATION_LEVEL_GATE);
// 正交关键：PUBLIC 场次普通用户看得到，但门槛=VIP 时报不了
assert.equal(decide({ event: { visibility: 'PUBLIC', registerMinLevel: 'VIP' }, level: 'NONE', hasBalance: false, availableCent: 0 }).reasonCode, S.BIZ_CODES.REGISTRATION_LEVEL_GATE);
// 默认 NONE：所有人可报，与改造前一致
assert.equal(decide({ event: { visibility: 'PUBLIC', registerMinLevel: 'NONE' }, level: 'NONE', hasBalance: false, availableCent: 0 }).ok, true);

const eventSchemaSrc = read('packages/shared/src/schemas/event.ts');
assert.ok(eventSchemaSrc.includes("registerMinLevel: z.enum(MEMBER_LEVELS).default('NONE')"), '场次 schema 须含 registerMinLevel 且默认 NONE');
const ddl19 = read('apps/server/src/migrations/019_event_register_min_level.sql');
assert.ok(/ADD COLUMN register_min_level ENUM\('NONE','VIP','SVIP'\) NOT NULL DEFAULT 'NONE'/.test(ddl19), '019 须为 events 增加 register_min_level，默认 NONE');
assert.ok(ddl19.includes('AFTER visibility'), '019 门槛列应紧随 visibility');
assert.ok(ddl19.includes('回滚') && ddl19.includes('DROP COLUMN register_min_level'), '019 须给出删列回滚思路');
const policySrc = read('apps/server/src/domain/policy.ts');
assert.ok(policySrc.includes("satisfiesLevel(level, event.registerMinLevel ?? 'NONE')"), '门槛判定须沿用等级继承 satisfiesLevel');
assert.ok(eventsModuleSrc.includes('register_min_level') && eventsModuleSrc.includes('registerMinLevel'), '场次读写须落 register_min_level');
assert.ok(regModuleSrc.includes('registerMinLevel: event.register_min_level'), '报名创建须把门槛传入校验链');
const eventsView38 = read('apps/admin/src/views/EventsView.vue');
assert.ok(eventsView38.includes('v-model="form.registerMinLevel"'), '后台场次表单须有门槛下拉');
assert.ok(eventsView38.includes('仅 SVIP') && eventsView38.includes('VIP 及以上'), '门槛下拉须含 SVIP/VIP/所有人三档');
const detailView38 = read('apps/web/src/views/EventDetailView.vue');
assert.ok(detailView38.includes('gateBlocked') && detailView38.includes('BIZ_CODES.REGISTRATION_LEVEL_GATE'), '前台详情须按门槛业务码显示拦截');
assert.ok(detailView38.includes('本场登记尚未开放到你的会员等级'), '前台须有门槛提示文案');

/* ---------- 第 39 组：点3 模特身高/三围录入 + 仅会员可见 + 报名/投票双页弹窗 ---------- */
assert.ok(modelSchemaSrc.includes('heightCm') && modelSchemaSrc.includes('measurements'), '模特 schema 须含身高与三围');
assert.ok(S.modelProfileUpsertSchema.safeParse({ stageName: '测试模特', heightCm: 168, measurements: { bustCm: 86, waistCm: 60, hipCm: 88 } }).success, '模特录入应接受身高/三围');
assert.ok(!S.modelProfileUpsertSchema.safeParse({ stageName: 'x', heightCm: 999 }).success, '身高须限合理范围');
assert.ok(!S.modelProfileUpsertSchema.safeParse({ stageName: 'x', measurements: { bustCm: 999 } }).success, '三围须限合理范围');
const domain39 = read('packages/shared/src/types/domain.ts');
assert.ok(domain39.includes('ModelMeasurements') && domain39.includes('heightCm'), '模特契约须含身高/三围类型');
// 身体数据列早已存在于 001，点3 无需新迁移；服务端按 includeBody 收口
assert.ok(ddl1.includes('height_cm') && ddl1.includes('measurements_json'), '001 须已有身高/三围列（点3 无需新迁移）');
const dto39 = read('apps/server/src/domain/dto.ts');
assert.ok(/modelDtoOf\(r: RowDataPacket, includeBody = false\)/.test(dto39), 'modelDtoOf 须默认不输出身体数据（安全兜底）');
assert.ok(dto39.includes('includeBody && r.height_cm != null') && dto39.includes('includeBody ? measurementsOf'), '身高/三围须受 includeBody 控制');
assert.ok(eventsModuleSrc.includes("satisfiesLevel(currentLevel(), 'VIP')"), '公开端身体数据须仅 VIP/SVIP 可见');
assert.ok(eventsModuleSrc.includes('height_cm') && eventsModuleSrc.includes('measurements_json'), '模特写入须落身高/三围列');
const modelsView39 = read('apps/admin/src/views/ModelsView.vue');
assert.ok(modelsView39.includes('form.heightCm') && modelsView39.includes('form.bustCm') && modelsView39.includes('form.waistCm') && modelsView39.includes('form.hipCm'), '后台须能录入身高/三围');
assert.ok(modelsView39.includes("String(v ?? '').trim()"), '身高/三围须先 String 再 trim（type=number 的 v-model 会被转成 number）');
assert.ok(modelsView39.includes('仅 VIP / SVIP 会员在前台可见'), '后台须提示身体数据仅会员可见');
const dialog39 = read('apps/web/src/components/ModelInfoDialog.vue');
assert.ok(dialog39.includes('canViewBody') && dialog39.includes('<div v-if="canViewBody">'), '弹窗须按会员身份展示数据，非会员整块隐藏（点D）');
assert.ok(!dialog39.includes('身高、三围等详细资料仅会员可见'), '弹窗不得再有「仅会员可见」锁定诱导提示（点D）');
assert.ok(dialog39.includes('z-[150]'), '弹窗层级须低于灯箱 z-200');
assert.ok(detailView38.includes('ModelInfoDialog') && detailView38.includes('查看资料'), '报名详情页须能查看模特资料');
assert.ok(voteViewSrc.includes('ModelInfoDialog') && voteViewSrc.includes('campaign.value?.model'), '投票页须带出直接关联的模特资料（点C）');

/* ---------- 第 40 组：点4 场景库（一个场地多个场景）+ 场次下拉自动带出、保留自由文本 ---------- */
assert.ok(S.sceneUpsertSchema.safeParse({ venue: '如懿映画', name: '办公室景', address: '上海市徐汇区', photoUrls: ['/posters/a.jpg'], capacity: 8 }).success, '场景录入应接受场地/名称/地址/照片/容量');
assert.ok(!S.sceneUpsertSchema.safeParse({ venue: '', name: 'x' }).success, '所属场地必填');
assert.ok(!S.sceneUpsertSchema.safeParse({ venue: 'v', name: '' }).success, '场景名称必填');
assert.ok(!S.sceneUpsertSchema.safeParse({ venue: 'v', name: 'x', capacity: 0 }).success, '容纳人数须 >= 1');
assert.equal(S.sceneUpsertSchema.safeParse({ venue: 'v', name: 'x' }).data.photoUrls.length, 0, '照片默认空数组');
const ddl20 = read('apps/server/src/migrations/020_scenes.sql');
assert.ok(ddl20.includes('CREATE TABLE IF NOT EXISTS scenes'), '020 须建场景库表');
assert.ok(ddl20.includes('ADD COLUMN scene_id'), '020 须为 events 增加 scene_id 引用');
assert.ok(ddl20.includes('回滚') && ddl20.includes('DROP TABLE IF EXISTS scenes') && ddl20.includes('DROP COLUMN scene_id'), '020 须给出先摘引用再删表的回滚');
// 点4 扩展：场景增加所属场地 venue（一个场地多个场景），旧数据归入默认场地
const ddl21 = read('apps/server/src/migrations/021_scene_venue.sql');
assert.ok(ddl21.includes('ADD COLUMN venue') && ddl21.includes("DEFAULT '默认场地'"), '021 须为 scenes 增加 venue 且存量归入默认场地');
assert.ok(ddl21.includes('回滚') && ddl21.includes('DROP COLUMN venue'), '021 须给出删字段回滚');
assert.ok(S.CAPABILITIES.includes('admin:scene:write'), '须声明场景写入能力');
for (const r of ['OPERATOR', 'ADMIN', 'SUPER_ADMIN']) assert.ok(capsOfRole(r).has('admin:scene:write'), `${r} 应具备场景写入`);
for (const r of ['FINANCE', 'MODEL']) assert.ok(!capsOfRole(r).has('admin:scene:write'), `${r} 不应具备场景写入`);
assert.ok(read('apps/server/src/modules/index.ts').includes('mountScenes(app)'), '场景模块须挂载');
const scenesModuleSrc = read('apps/server/src/modules/scenes.module.ts');
assert.ok(scenesModuleSrc.includes("requireCapabilities('admin:scene:write')"), '场景接口须按能力判权');
assert.ok(scenesModuleSrc.includes('/options') && scenesModuleSrc.includes('sceneUpsertSchema'), '场景须提供下拉选项与写入校验');
assert.ok(scenesModuleSrc.includes('INSERT INTO scenes (venue, name') && scenesModuleSrc.includes('venue = COALESCE(?, venue)'), '场景写入须落 venue 列');
assert.ok(dto39.includes('sceneDtoOf') && dto39.includes('venue: r.venue'), 'dto 须有场景映射并带出 venue');
const labels40 = read('apps/admin/src/utils/labels.ts');
assert.ok(labels40.includes('SCENE_UPSERT:') && labels40.includes('SCENE_DELETE:'), '场景审计动作须有中文标签');
const scenesView40 = read('apps/admin/src/views/ScenesView.vue');
assert.ok(scenesView40.includes('api.admin.scenes'), '后台须有场景管理页');
assert.ok(scenesView40.includes('form.venue') && scenesView40.includes('groupedScenes') && scenesView40.includes('所属场地'), '后台须能录入所属场地并按场地分组');
assert.ok(scenesView40.includes("String(form.capacity ?? '').trim()"), '场景容量须先 String 再 trim（type=number 的 v-model 会被转成 number）');
const adminRouter40 = read('apps/admin/src/router/index.ts');
assert.ok(adminRouter40.includes("path: 'scenes'") && adminRouter40.includes("capabilities: ['admin:scene:write']"), '后台须有场景路由并按能力收口');
assert.ok(eventsView38.includes('v-model="form.sceneId"') && eventsView38.includes('@change="onSceneChange"'), '场次表单须有场景下拉并触发自动带出');
assert.ok(eventsView38.includes('form.venue = s.venue') && eventsView38.includes('form.scene = s.name') && eventsView38.includes('form.venuePhotos = [...s.photoUrls]'), '选场景须带出场地名/场景名/照片，且保留自由文本');
assert.ok(eventsView38.includes('optgroup') && eventsView38.includes('sceneGroups'), '场次场景下拉须按场地分组');
assert.ok(read('packages/shared/src/api/client.ts').includes('scenes:'), 'client 须提供场景方法');
assert.ok(read('packages/shared/src/api/endpoints.ts').includes('scenes'), '须声明场景端点');

/* ---------- 第 41 组：点5 会话延长 access 8h / refresh 30d + 无操作到期提示 + 主动续期 ---------- */
assert.equal(S.ACCESS_TOKEN_TTL_SECONDS, 8 * 3600, 'access 时效须为 8 小时');
assert.equal(S.REFRESH_TOKEN_TTL_DAYS, 30, 'refresh 时效须为 30 天');
assert.equal(S.SESSION_IDLE_WARN_SECONDS, 7 * 3600, '无操作告警阈值须为 7 小时');
assert.equal(S.SESSION_IDLE_GRACE_SECONDS, 10 * 60, '告警后宽限期须为 10 分钟');
// 纯状态机：假时钟确定性验证 active → warned → expired，以及主动续期/保持登录
{
  let clock = 0;
  const calls = { refresh: 0, warn: 0, keepAlive: 0, logout: 0, warnSeconds: -1 };
  const tk = S.createIdleTracker({
    now: () => clock, refreshIntervalMs: 1000, warnAfterMs: 5000, graceMs: 2000,
    onRefresh: () => { calls.refresh += 1; },
    onWarn: (s) => { calls.warn += 1; calls.warnSeconds = s; },
    onKeepAlive: () => { calls.keepAlive += 1; },
    onLogout: () => { calls.logout += 1; },
  });
  assert.equal(tk.phase, 'active');
  clock = 1000; tk.tick();
  assert.equal(calls.refresh, 1, '活跃满一个间隔须主动续期一次');
  assert.equal(tk.phase, 'active');
  clock = 5000; tk.tick();
  assert.equal(tk.phase, 'warned', '无操作达阈值须进入告警');
  assert.equal(calls.warnSeconds, 2, '告警剩余秒数须等于宽限期');
  clock = 5500; tk.activity();
  assert.equal(tk.phase, 'active', '告警期间用户操作须回到活跃');
  assert.equal(calls.keepAlive, 1, '回到活跃须触发收起提示回调');
  tk.keepAlive();
  assert.equal(calls.refresh, 2, '显式保持登录须立即续期');
  clock = 12500; tk.tick();
  assert.equal(tk.phase, 'expired', '宽限期结束仍无操作须登出');
  assert.equal(calls.logout, 1);
  tk.activity(); tk.tick();
  assert.equal(calls.logout, 1, 'expired 为终态，不再重复登出');
}
// 忽略告警 → 倒计时递减 → 到期登出
{
  let c = 0; let warn = 0; let logout = 0;
  const tk = S.createIdleTracker({
    now: () => c, refreshIntervalMs: 1000, warnAfterMs: 5000, graceMs: 2000,
    onRefresh: () => {}, onWarn: () => { warn += 1; }, onLogout: () => { logout += 1; },
  });
  c = 5000; tk.tick(); assert.equal(tk.phase, 'warned');
  c = 6000; tk.tick(); assert.equal(tk.secondsLeft, 1, '倒计时须随无操作递减');
  c = 7000; tk.tick(); assert.equal(tk.phase, 'expired'); assert.equal(logout, 1);
  assert.equal(warn, 2);
}
const httpSrc41 = read('packages/shared/src/api/http.ts');
assert.ok(httpSrc41.includes('refresh: refreshAccessToken'), 'http 须暴露主动续期入口（复用单飞）');
for (const p of ['apps/web/src/composables/useIdleSession.ts', 'apps/admin/src/composables/useIdleSession.ts']) {
  const src = read(p);
  assert.ok(src.includes('createIdleTracker') && src.includes('http.refresh()'), `${p}: 须接入状态机与主动续期`);
  assert.ok(src.includes('session.logout()'), `${p}: 到期须清登录态`);
}
assert.ok(read('apps/admin/src/composables/useIdleSession.ts').includes('import.meta.env.BASE_URL'), '后台登出跳转须带 /admin/ base');
const webApp41 = read('apps/web/src/App.vue');
const adminApp41 = read('apps/admin/src/App.vue');
for (const [name, src] of [['web', webApp41], ['admin', adminApp41]]) {
  assert.ok(src.includes('useIdleSession') && src.includes('warningOpen'), `${name}: App 须挂载无操作提示`);
  assert.ok(src.includes('即将退出登录') && src.includes('保持登录'), `${name}: 须有即将登出文案与保持登录按钮`);
}
assert.ok(webApp41.includes('z-[180]'), '前台提示层级须高于页面、低于灯箱');
const compose41 = read('deploy/docker-compose.prod.yml');
assert.ok(compose41.includes('ACCESS_TOKEN_TTL_SECONDS: "28800"') && compose41.includes('REFRESH_TOKEN_TTL_DAYS: "30"'), 'compose 须配置 8h/30d');
const env41 = read('apps/server/.env.example');
assert.ok(env41.includes('ACCESS_TOKEN_TTL_SECONDS=28800') && env41.includes('REFRESH_TOKEN_TTL_DAYS=30'), '.env.example 须配置 8h/30d');

/* ---------- 第 42 组：点A 列表行内改报名门槛 + 点B 客户端票数（手动刷新，无投票人） ---------- */
// 点A：admin 列表行内 select 直接 PATCH registerMinLevel，乐观更新 + 失败回滚（复用既有接口，不改契约）
const eventsView42 = read('apps/admin/src/views/EventsView.vue');
assert.ok(eventsView42.includes('async function setGate('), '后台须有行内门槛处理函数');
assert.ok(eventsView42.includes('api.admin.events.update(e.id, { registerMinLevel: level })'), '行内门槛须复用既有 PATCH 接口');
assert.ok(eventsView42.includes('e.registerMinLevel = prev'), '行内门槛失败须回滚到原值');
assert.ok(eventsView42.includes(':value="e.registerMinLevel"') && eventsView42.includes('@change="setGate('), '列表须有行内门槛下拉（桌面+移动）');
assert.ok(eventsView42.includes('报名门槛') && eventsView42.includes('colspan="8"'), '桌面表须新增报名门槛列且空态 colspan 同步');
assert.ok(eventsView42.includes('mt-2 flex flex-wrap gap-2'), '移动端卡片操作按钮须换行，避免窄屏裁切');
// 点B：服务端结果接口开放 OPEN/CLOSED/PUBLISHED（仅 DRAFT 拦截），聚合数不抑制
const votesModule42 = read('apps/server/src/modules/votes.module.ts');
assert.ok(votesModule42.includes("if (campaign.status === 'DRAFT') throw"), '客户端结果接口须仅拦草稿，开放期即可看票数');
assert.ok(!votesModule42.includes("campaign.status !== 'PUBLISHED'"), '不得再把客户端结果限定为已发布');
assert.ok(!votesModule42.includes('shouldSuppressCounts'), '客户端聚合票数不做小样本抑制（抑制函数已随候补一起下线）');
// 客户端结果 DTO 始终不含投票人身份（仅后台实时面板可见）
const domain42 = read('packages/shared/src/types/domain.ts');
const resultDtoBlock = domain42.split('export interface VoteResultDto')[1].split('export interface')[0];
assert.ok(!/voters|wechatId|nickname/.test(resultDtoBlock), '客户端结果 DTO 不得含投票人身份');
// web 票数：不自动轮询（用户刷新页面或点「刷新」），投后立即刷新 + 手动刷新按钮 + 隐私说明
const voteView42 = read('apps/web/src/views/VoteView.vue');
assert.ok(voteView42.includes('async function refreshResult('), '投票页须有独立刷新票数函数');
assert.ok(!voteView42.includes('setInterval') && !voteView42.includes('RESULT_POLL_MS'), '不得自动轮询票数（按需手动刷新）');
assert.ok(!voteView42.includes('onBeforeUnmount') && !voteView42.includes('pollTimer'), '移除轮询后不得残留定时器与卸载清理');
assert.ok(!voteView42.includes('实时') && !voteView42.includes('每 10 秒自动刷新'), '不得再有实时标识与自动刷新文案');
assert.ok(voteView42.includes('@click="refreshResult"'), '须保留手动「刷新」按钮');
assert.ok(/cast[\s\S]*?await refreshResult\(\)/.test(voteView42), '投票成功后须立即刷新票数');
assert.ok(voteView42.includes('不公开投票人'), '须保留不公开投票人说明');

/* ---------- 第 43 组：点C 投票直接关联模特 + 点D 全系统去除诱导开通会员 ---------- */
// 点C：迁移 022 给 vote_campaigns 加可空 model_id + 索引，附回滚（先摘索引再删字段）
const mig43 = read('apps/server/src/migrations/022_vote_campaign_model.sql');
assert.ok(mig43.includes('ADD COLUMN model_id BIGINT UNSIGNED NULL'), '迁移022须新增可空 model_id');
assert.ok(mig43.includes('ADD KEY idx_model (model_id)'), '迁移022须加 idx_model 索引');
assert.ok(mig43.includes('DROP COLUMN model_id') && mig43.includes('DROP KEY idx_model'), '迁移022须给出回滚思路');
// 契约：schema + DTO 增加可选 modelId / 内嵌 model（其余字段不变）
const voteSchema43 = read('packages/shared/src/schemas/vote.ts');
assert.ok(voteSchema43.includes('modelId: idSchema.nullish()'), '投票 schema 须允许可选 modelId');
const domain43 = read('packages/shared/src/types/domain.ts');
const campaignDtoBlock = domain43.split('export interface VoteCampaignDto')[1].split('export interface')[0];
assert.ok(campaignDtoBlock.includes('modelId: Id | null') && campaignDtoBlock.includes('model: ModelProfileDto | null'), 'VoteCampaignDto 须含 modelId 与内嵌 model');
// 服务端：DTO 组装带模特，create/patch 落 model_id；仅 SVIP/运营可达故身体数据恒可见，模特软删除则隐藏
const dto43 = read('apps/server/src/domain/dto.ts');
assert.ok(/voteCampaignDtoOf\([^)]*model: ModelProfileDto \| null = null\)/.test(dto43), 'voteCampaignDtoOf 须接受内嵌 model 参数');
assert.ok(dto43.includes('modelId: r.model_id == null ? null : String(r.model_id)'), 'voteCampaignDtoOf 须输出 modelId');
const votesModule43 = read('apps/server/src/modules/votes.module.ts');
assert.ok(votesModule43.includes('async function campaignModelOf('), '服务端须有投票模特组装函数');
assert.ok(votesModule43.includes('deleted_at IS NULL') && votesModule43.includes('modelDtoOf(rows[0], true)'), '模特须过滤软删除且身体数据对 SVIP/运营可见');
assert.ok(votesModule43.includes('INSERT INTO vote_campaigns (event_id, model_id,'), '新建投票须落 model_id');
assert.ok(votesModule43.includes("sets.push('model_id = ?')"), '修改投票须支持改 model_id');
assert.ok(votesModule43.includes('await campaignModelOf(campaign.model_id)'), '前台投票详情/提交须带出模特');
// 后台：新建/修改弹窗下拉选模特并回填，列表展示模特名
const votesView43 = read('apps/admin/src/views/VotesView.vue');
assert.ok(votesView43.includes('const models = ref<ModelProfileDto[]>') && votesView43.includes('api.admin.models.list({ pageSize: 100 })'), '后台须加载模特下拉数据');
assert.ok(votesView43.includes('v-model="form.modelId"') && votesView43.includes('v-model="editForm.modelId"'), '新建/修改弹窗须有模特下拉');
assert.ok(votesView43.includes('modelId: form.modelId || null') && votesView43.includes('modelId: editForm.modelId || null'), '新建/修改须提交 modelId');
assert.ok(votesView43.includes('editForm.modelId = c.modelId ??'), '修改弹窗须回填已关联模特');
assert.ok(votesView43.includes('模特：{{ c.model.stageName }}'), '列表须展示关联模特名（桌面+移动）');
// 前台：投票页直接用 campaign.model 展示模特入口，不再依赖 eventId 间接带出
const voteView43 = read('apps/web/src/views/VoteView.vue');
assert.ok(voteView43.includes('const voteModel = computed(() => campaign.value?.model ?? null)'), '投票页模特须取自 campaign.model');
assert.ok(voteView43.includes('v-if="voteModel"') && voteView43.includes(':model="voteModel"'), '模特入口与弹窗须绑定 voteModel');
assert.ok(!voteView43.includes('eventModel') && !voteView43.includes('api.events.detail'), '不得再靠 eventId 间接取模特');
// 点D：无权限直接隐藏，全系统不得诱导开通会员
const modelDialog43 = read('apps/web/src/components/ModelInfoDialog.vue');
assert.ok(!modelDialog43.includes('开通 VIP / SVIP 会员后即可查看') && !modelDialog43.includes('可联系客服了解开通方式'), '模特弹窗不得再有开通诱导文案');
assert.ok(!modelDialog43.includes('身高、三围等详细资料仅会员可见'), '模特弹窗不得再有「仅会员可见」锁定提示');
assert.ok(modelDialog43.includes('<div v-if="canViewBody">') && !modelDialog43.includes('border-amber-200 bg-amber-50'), '非会员须整块隐藏身体数据，不留琥珀色诱导框');
const profile43 = read('apps/web/src/views/ProfileView.vue');
assert.ok(!profile43.includes('开通会员，解锁专属场次与价格') && !profile43.includes('const benefits ='), '个人中心须移除开通会员引导块与权益清单');
assert.ok(profile43.includes('当前为普通用户') && !profile43.includes('需要开通请联系客服'), '普通用户仅保留中性状态说明，不劝开通');
const eventDetail43 = read('apps/web/src/views/EventDetailView.vue');
assert.ok(!eventDetail43.includes('开通会员可享专属价与积分抵扣'), '报名页价格说明不得诱导开通会员');
assert.ok(!eventDetail43.includes('线下付款、开通会员、改期与退款'), '客服服务清单不得含「开通会员」诱导');
assert.ok(!domain43.includes('改用升级引导'), '余额 DTO 注释不得再描述升级引导');

/* ---------- 第 44 组：点E 投票结果带方案缩略图 + 点F 名额/名单改弹窗 ---------- */
// 点E：方案名可能只是编号，结果行必须回填方案图，投的是哪件服装一眼可辨（服务端结果 DTO 不带图，前端按 optionId 从 campaign 回填）
const resultDtoBlock44 = domain43.split('export interface VoteResultDto')[1].split('export interface')[0];
assert.ok(!resultDtoBlock44.includes('imageUrl'), '客户端结果 DTO 保持仅聚合票数，不改契约新增图片字段');
const voteView44 = read('apps/web/src/views/VoteView.vue');
assert.ok(voteView44.includes('function optionImageOf(optionId: string)'), '前台结果行须按 optionId 回填方案图');
assert.ok(voteView44.includes('campaign.value?.options.find((o) => o.id === optionId)?.imageUrl'), '回填来源须是 campaign.options');
assert.ok(/v-for="o in result\.options"[\s\S]{0,600}?optionImageOf\(o\.optionId\)/.test(voteView44), '结果行须在方案名旁渲染缩略图');
assert.ok(voteView44.includes('>无图<'), '无方案图时须有中性「无图」占位');
const votesView44 = read('apps/admin/src/views/VotesView.vue');
assert.ok(votesView44.includes('function voterOptionImage(optionId: string)'), '后台投票人明细须按 optionId 回填方案图');
assert.ok(/v-for="o in live\.options"[\s\S]{0,500}?o\.imageUrl/.test(votesView44), '后台方案票数行须显示缩略图');
assert.ok(/v-for="v in visibleVoters"[\s\S]{0,700}?voterOptionImage\(v\.optionId\)/.test(votesView44), '后台投票人表所选方案须显示缩略图');
// 点F：名额/名单从列表下方内嵌面板改为弹窗（列表不再被挤占），加载/名额进度/查看名单逻辑沿用
const eventsView44 = read('apps/admin/src/views/EventsView.vue');
assert.ok(eventsView44.includes('const seatsOpen = ref(false)'), '名额/名单须由弹窗开关驱动');
assert.ok(eventsView44.includes('async function openSeats(e: EventDto)'), '打开弹窗须复用按场次加载报名逻辑');
assert.ok(eventsView44.includes('<el-dialog v-model="seatsOpen"'), '名额/名单须使用弹窗展示');
assert.ok(eventsView44.includes('width="min(820px, 94vw)"') && eventsView44.includes('max-h-[70vh] overflow-y-auto'), '弹窗须限宽并在移动端可滚动');
assert.ok(eventsView44.includes('const seatsTitle = computed('), '弹窗标题须带场次名');
assert.ok(eventsView44.includes(':type="seatsOpen && expandedId === e.id ? \'primary\' : \'default\'"'), '同一时刻只能有一个场次按钮处于激活态');
assert.ok(eventsView44.includes('@click="goSessionRegistrations(expandedEvent, s)"'), '弹窗内须保留按时段查看名单入口');
assert.ok(eventsView44.includes('<el-button @click="seatsOpen = false">关闭</el-button>'), '弹窗须有显式关闭按钮');
assert.ok(!eventsView44.includes('class="mt-3 rounded-xl border border-slate-200 bg-white p-4"'), '不得再保留列表下方的内嵌名额面板');

/* ---------- 第 45 组：后台账号自助修改密码（复用 /me/password，不改契约） ---------- */
const meRoutes45 = read('apps/server/src/modules/me/routes.ts');
assert.ok(meRoutes45.includes("router.post(\n  '/password'") && meRoutes45.includes('changePassword('), '本人改密接口须沿用 /me/password（不新增后台专用接口）');
const adminLayout45 = read('apps/admin/src/layouts/AdminLayout.vue');
assert.ok(adminLayout45.includes('changePasswordSchema'), '后台改密须复用共享校验规则');
assert.ok(adminLayout45.includes('await api.auth.changePassword(parsed.data)'), '后台改密须调用本人改密接口');
assert.ok(adminLayout45.includes('function openPassword(') && adminLayout45.includes('async function submitPassword('), '后台须有改密弹窗开关与提交逻辑');
assert.ok((adminLayout45.match(/@click="openPassword"/g) || []).length >= 2, '桌面侧边栏与移动抽屉都须有「修改密码」入口');
assert.ok(adminLayout45.includes('>修改密码</button>') && adminLayout45.includes('>退出登录</button>'), '侧边栏底部须同时保留修改密码与退出登录');
assert.ok(adminLayout45.includes('<el-dialog v-model="pwdOpen" title="修改密码"'), '改密须用弹窗，不打断当前页面');
assert.ok(adminLayout45.includes('当前密码') && adminLayout45.includes('新密码') && adminLayout45.includes('确认新密码'), '改密表单须含当前密码 / 新密码 / 确认新密码');
assert.ok(adminLayout45.includes('两次输入的新密码不一致'), '前端须校验两次新密码一致');
assert.ok(adminLayout45.includes('session.resetState()') && adminLayout45.includes('await session.hydrate()'), '改密成功后须重载内存态，避免旧能力视图');

/* ---------- 第 46 组：场次图片区按模特配置（每位模特各自照片 + 服装） ---------- */
const eventsView46 = read('apps/admin/src/views/EventsView.vue');
assert.ok(eventsView46.includes('本场照片') && !eventsView46.includes('>活动海报<'), '场次图片区须用「本场照片」而不是「活动海报」');
// 已无「主模特」单一概念：每位模特各有一张卡片
assert.ok(!eventsView46.includes('const selectedModel = computed('), '不再区分主模特，去掉 selectedModel');
assert.ok(
  eventsView46.includes('function onModelsChange(') && eventsView46.includes('@change="onModelsChange"'),
  '切换模特须触发照片联动',
);
assert.ok(eventsView46.includes('photos[Math.floor(Math.random() * photos.length)]'), '选定模特后须随机带出该模特库的一张图');
assert.ok(eventsView46.includes('modelPhotoPool(mid)'), '指定模特后只能从该模特照片库中点选');
assert.ok(eventsView46.includes('function pickModelPhotoAt(') && eventsView46.includes('@click="pickModelPhotoAt(idx, url)"'),
  '须支持按模特替换已选图');
assert.ok(eventsView46.includes('function randomModelPhotoAt(') && eventsView46.includes('>随机换一张<'), '须支持随机换一张');
assert.ok(eventsView46.includes('<ImageUploader v-model="form.posters" :max="1" cover-hint="" />'), '未指定模特时保留自由上传，且限制为 1 张');
assert.ok(eventsView46.includes('该模特还没有照片'), '模特无照片时须给出中性提示，不落回上传');
assert.ok(eventsView46.includes('posterUrls: f.posters.slice(0, 1)') && eventsView46.includes('coverUrl: f.posters[0] ?? null'), '保存时模特图仅 1 张，首张即封面');
assert.ok(eventsView46.includes('].slice(0, 1)'), '编辑回填时旧多图只取首张，避免单张语义被破坏');
const eventSchema46 = read('packages/shared/src/schemas/event.ts');
assert.ok(eventSchema46.includes('posterUrls: z.array(z.string().trim().max(512)).max(9)'), '不变更 posterUrls 契约（仍为数组，仅前端限制 1 张）');

/* ---------- 第 47 组：退款对账痕迹（会员自动落定 / 非会员线下登记，2026-11-13） ---------- */
const refundSettleSql47 = read('apps/server/src/migrations/024_refund_offline_settle.sql');
assert.ok(refundSettleSql47.includes('settled_by') && refundSettleSql47.includes('settled_at'), '退款单须有 settled_by / settled_at 两列记录资金落定');
assert.ok(refundSettleSql47.includes('ADD KEY idx_unsettled (status, settled_at)'), '须有 (status, settled_at) 索引支撑「待线下退款」查询');
const balanceMod47 = read('apps/server/src/modules/balance.module.ts');
assert.ok(balanceMod47.includes('const settledAt = fromBalance ? now : null;'), '会员回充自动落定、非会员留空，两者必须区分');
assert.ok(balanceMod47.includes('async function settleRefund('), '须有 settleRefund 用于补记线下退款');
assert.ok(balanceMod47.includes("throw new AppError(BIZ_CODES.ILLEGAL_TRANSITION, '只有已通过的退款单才能登记线下退款完成')"), '只有 REFUNDED 的单子才能登记线下退款');
assert.ok(balanceMod47.includes("admin.post('/refunds/:id/settle'"), '须暴露 POST /admin/refunds/:id/settle 路由');
assert.ok(balanceMod47.includes("requireCapabilities('admin:refund:review')"), '登记线下退款须复用 admin:refund:review 权限');
assert.ok(balanceMod47.includes('unsettledTotal'), '退款列表须带出 unsettledTotal 挂账数');
// 场次取消的整场退款同样要写 settled_*，否则同一条退款链路出现两种口径
const eventsMod47 = read('apps/server/src/modules/events.module.ts');
assert.ok(eventsMod47.includes('SET balance_txn_id = ?, settled_by = ?, settled_at = ?'), '场次取消的会员退款也须写入资金落定痕迹');
const refundSchema47 = read('packages/shared/src/schemas/finance.ts');
assert.ok(refundSchema47.includes('refundSettleSchema'), '契约层须有 refundSettleSchema');
const endpoints47 = read('packages/shared/src/api/endpoints.ts');
assert.ok(endpoints47.includes('refundSettle: (id: string) => `/admin/refunds/${id}/settle`'), '契约层须声明 refundSettle 端点');
const domainTypes47 = read('packages/shared/src/types/domain.ts');
assert.ok(domainTypes47.includes('settledAt: ISODateTime | null;'), 'RefundOrderDto 须带 settledAt');
const financeView47 = read('apps/admin/src/views/FinanceView.vue');
assert.ok(financeView47.includes('function needSettle(') && financeView47.includes('api.admin.refunds.settle('), '财务页须能登记线下退款完成');
assert.ok(financeView47.includes("value=\"UNSETTLED\""), '财务页须能筛出「待线下退款」挂账单');
assert.ok(financeView47.includes('待线下退款'), '挂账单须在列表里显式标出');

/* ---------- 第 48 组：工程化与真分页（2026-11-13） ---------- */
// 锁文件与 CI：没有它们，依赖版本与类型检查都靠本地自觉
assert.ok(fs.existsSync(path.join(ROOT, 'pnpm-lock.yaml')), '须提交 pnpm-lock.yaml 锁死依赖版本');
const ciYml48 = read('.github/workflows/ci.yml');
assert.ok(ciYml48.includes('--frozen-lockfile') && ciYml48.includes('pnpm typecheck') && ciYml48.includes('pnpm verify'),
  'CI 须冻结锁文件安装后跑 typecheck 与 verify');
const rootPkg48 = JSON.parse(read('package.json'));
assert.ok(rootPkg48.scripts.typecheck.includes('pnpm -r'), '根 typecheck 须递归覆盖全部子包（此前只跑 shared）');
for (const p of ['apps/web/package.json', 'apps/admin/package.json']) {
  assert.ok(JSON.parse(read(p)).scripts.typecheck.includes('vue-tsc'), `${p}: 前端包须用 vue-tsc 做类型检查`);
}
// 真分页：列表页不得再靠 loadAllPages 拉全量
const registrations48 = read('apps/server/src/modules/registrations.module.ts');
assert.ok(registrations48.includes('adminRegistrationListQuerySchema'), '报名列表须走带筛选的查询 schema');
assert.ok(registrations48.includes('unpaidTotal'), '报名列表须返回全局待收款数（不受分页影响）');
const balance48 = read('apps/server/src/modules/balance.module.ts');
assert.ok(balance48.includes('adminRefundListQuerySchema') && balance48.includes('adminBalanceTxnListQuerySchema'),
  '退款与积分流水列表须走带筛选的查询 schema');
const registrationsView48 = read('apps/admin/src/views/RegistrationsView.vue');
assert.ok(!registrationsView48.includes('loadAllPages((page, pageSize) => api.admin.registrations.list'),
  '报名列表页不得再整表拉全量');
assert.ok(registrationsView48.includes('pageCount'), '报名列表须有分页控件');
const financeView48 = read('apps/admin/src/views/FinanceView.vue');
assert.ok(financeView48.includes('refundPageCount') && financeView48.includes('txnPageCount'), '财务两个列表都须分页');
assert.ok(!financeView48.includes('pendingRefunds'), '页签角标须用服务端 pendingTotal，不能用当前页过滤结果');
// 死代码与巨型文件
const ledger48 = read('apps/server/src/domain/ledger.ts');
assert.ok(!ledger48.includes('export async function reconcileAccount'), '零调用的 reconcileAccount 不应保留实现');
assert.ok(ledger48.includes('HAVING diff <> 0'), '对账口径须以 SQL 注释形式留在账本文件里，便于运维照抄');
const cockpit48 = read('apps/admin/src/views/CockpitView.vue');
assert.ok(cockpit48.includes("from './cockpit/chartOptions'"), '驾驶舱图表配置须抽到独立模块');
assert.ok(cockpit48.includes('<style src="./cockpit.css" scoped>'), '驾驶舱样式须外置，视图只留业务逻辑');
assert.ok(cockpit48.split('\n').length < 700, '驾驶舱单文件须控制体量（拆分前 994 行）');

// ---------- 合规：账号注销 / 敏感信息单独同意 / 处理者身份 ----------
// PIPL 第 47 条（删除权）要求「承诺即能落地」，故必须有真实接口而非只写进政策
const meRoutes49 = read('apps/server/src/modules/me/routes.ts');
assert.ok(meRoutes49.includes("'/delete'"), '须提供本人注销账号接口');
assert.ok(meRoutes49.includes('deleteAccountSchema'), '注销须校验密码，避免被 CSRF 或会话劫持触发');
const authService49 = read('apps/server/src/modules/auth/service.ts');
assert.ok(authService49.includes("action: 'USER_ACCOUNT_DELETE'"), '注销须写审计日志');
assert.ok(authService49.includes('已注销用户') && authService49.includes('deleted_'),
  '注销须匿名化昵称与微信号（履行业务记录留存的同时抹除身份信息）');
assert.ok(read('apps/web/src/views/ProfileView.vue').includes('注销账号') || read('apps/web/src/views/SettingsView.vue').includes('注销账号'), '须有注销入口');
assert.ok(read('apps/web/src/views/ProfileView.vue').includes('/settings'), '个人中心须能进入设置页');
// PIPL 第 17 条：必须告知处理者名称与联系方式
const privacy49 = read('apps/web/src/views/PrivacyView.vue');
assert.ok(privacy49.includes('个人信息处理者'), '隐私政策须告知个人信息处理者身份');
assert.ok(privacy49.includes('Cookie'), '隐私政策须说明 Cookie 用途');
// PIPL 第 28–29 条：身高/三围属敏感个人信息，需单独同意并留痕
const consentMigration49 = read('apps/server/src/migrations/025_model_body_data_consent.sql');
assert.ok(consentMigration49.includes('body_data_consent_at'), '须为身高/三围单独同意留痕');
assert.ok(read('apps/admin/src/views/ModelsView.vue').includes('bodyDataConsent'), '后台模特编辑须有单独同意勾选');
assert.ok(read('apps/server/src/modules/events.module.ts').includes('body_data_consent_at'),
  '服务端须写入同意时间，而不是只存前端勾选');
// 折扣券语义回归：discountBp 是实付比例，减免额 = 原价 ×(1 − bp/10000)
assert.equal(S.couponDiscountOf({ type: 'DISCOUNT', discountBp: 8000 }, 10000), 2000,
  '8 折必须减免 20%，不能把 80% 当减免额');

// ---------- SVIP 专属：登记中场次的「同场的人」（只给昵称） ----------
// 复用文件前面已算好的 capsSvipP / capsVipP / capsNoneP
assert.ok(capsSvipP.has('event:participants:view'), 'SVIP 须能查看同场名单');
assert.ok(!capsVipP.has('event:participants:view'), 'VIP 不得查看同场名单');
assert.ok(!capsNoneP.has('event:participants:view'), '普通用户不得查看同场名单');
const participantsModule = read('apps/server/src/modules/events.module.ts');
assert.ok(participantsModule.includes("requireCapabilities('event:participants:view')"),
  '同场名单接口须按能力位鉴权，不能只看登录态');
// 隐私：该接口只允许查昵称，绝不能把 wechat_id 带出来
const participantsStart = participantsModule.indexOf("'/:id/participants'");
const participantsEnd = participantsModule.indexOf("pub.get('/:id'", participantsStart);
assert.ok(participantsStart > 0 && participantsEnd > participantsStart, '同场名单路由须存在于 events 模块');
const participantsSrc = participantsModule.slice(participantsStart, participantsEnd);
assert.ok(participantsSrc.includes('u.nickname'), '同场名单须查昵称');
assert.ok(!participantsSrc.includes('wechat_id'), '同场名单不得查询或返回微信号');
assert.ok(participantsSrc.includes("'CONFIRMED', 'CHECKED_IN', 'COMPLETED'"),
  '已取消/退款中的登记不得出现在同场名单里');
assert.ok(read('apps/web/src/views/EventDetailView.vue').includes("session.can('event:participants:view')"),
  '前台须按能力位决定是否请求同场名单');
// ---------- 登记按钮必须按「选中时段」判断，而不是整场一刀切 ----------
// 只回整场一个 canRegister 会让「第1场满、第2场有位」时按钮整体禁用
assert.ok(
  read('apps/server/src/modules/events.module.ts').includes('sessionChecks'),
  '余量接口须逐时段返回可报状态',
);
assert.ok(
  !/const target = sessions\.find\(\(s\) => s\.status === 'OPEN'\)/.test(
    read('apps/server/src/modules/events.module.ts'),
  ),
  '余量接口不得只挑第一个 OPEN 时段判定整场',
);
const webDetail = read('apps/web/src/views/EventDetailView.vue');
assert.ok(webDetail.includes('canSubmitSelected'), '登记按钮须按选中时段判断是否可用');
assert.ok(
  !webDetail.includes(':disabled="!availability?.canRegister"'),
  '登记按钮不得再用整场 canRegister 做禁用条件',
);
assert.ok(
  /function openConfirm[\s\S]{0,400}?canSubmitSelected/.test(webDetail),
  'openConfirm 也须校验，不能只靠按钮 disabled',
);
assert.ok(
  /async function doSubmit[\s\S]{0,300}?canSubmitSelected/.test(webDetail),
  'doSubmit 提交前须再校验一次',
);
// 已满时段仍要能选中，否则看不到「同场的人」
assert.ok(
  !webDetail.includes(':disabled="!stateOf(s).ok"'),
  '时段卡片不得整体禁用：满员时段也要能选中查看同场名单',
);
// 空输入登录不得直接抛后端/英文报错
assert.ok(
  /wechatId: z\.string\(\)\.trim\(\)\.min\(1, '请输入微信号'\)/.test(read('packages/shared/src/schemas/auth.ts')),
  'loginSchema 必须为必填项提供中文文案',
);
// 会员无积分账户时应补建，而不是报「仅会员可调整积分」
const balanceAdjustSrc = read('apps/server/src/modules/balance.module.ts');
assert.ok(balanceAdjustSrc.includes('INSERT IGNORE INTO balance_accounts'), '会员缺积分账户时须自动补建');
assert.ok(
  balanceAdjustSrc.includes('该用户不是有效会员，无法调整积分'),
  '非会员调账仍须拒绝，且文案要说明原因',
);

// ---------- 时段级回避名单（SVIP 择邻） ----------
// 语义：某个时段不接受某人报名；不是全局黑名单，换时段仍可报名
assert.equal(S.BIZ_CODES.SESSION_RESTRICTED, 4025, '回避拦截须有独立业务码');
assert.ok(
  /该时段暂不可选/.test(S.BIZ_CODE_MESSAGES[4025] ?? ''),
  '回避拦截文案必须中性，不得暴露「被某会员排除」',
);
const avoidMigration = read('apps/server/src/migrations/026_session_avoid_rules.sql');
assert.ok(avoidMigration.includes('session_avoid_rules'), '须有回避名单表');
assert.ok(avoidMigration.includes('uk_session_blocked'), '同一时段对同一人只保留一条规则');
assert.ok(avoidMigration.includes('revoked_at'), '回避规则须软删除，保留解除痕迹');
const avoidModule = read('apps/server/src/modules/avoid-rules.module.ts');
assert.ok(
  avoidModule.includes("requireCapabilities('admin:registration:write')"),
  '回避名单只给运营（报名写权限）配置，不开放给会员',
);
assert.ok(read('apps/server/src/modules/index.ts').includes('mountSessionAvoidRules'), '须挂载回避名单路由');

const regAvoid = read('apps/server/src/modules/registrations.module.ts');
assert.ok(regAvoid.includes('BIZ_CODES.SESSION_RESTRICTED'), '自助报名须拦截回避名单');
assert.ok(
  regAvoid.includes('session_avoid_rules') && regAvoid.includes('owner_user_id = ?'),
  '发起人取消报名后，其回避规则须自动失效',
);
// 运营手动录入：只警告不阻断
const manualForAvoid = regAvoid.slice(
  regAvoid.indexOf('async function createManualRegistration'),
  regAvoid.indexOf('export function mountRegistrations'),
);
assert.ok(manualForAvoid.includes('warnings'), '手动录入命中回避名单须回传警告而不是阻断');

const eventsForAvoid = read('apps/server/src/modules/events.module.ts');
assert.ok(eventsForAvoid.includes('restrictedSessionIds'), '余量接口须回传被回避的时段，供前端置灰');
assert.ok(
  read('apps/web/src/views/EventDetailView.vue').includes('暂不可选'),
  '前台须把被回避的时段标成中性文案',
);
assert.ok(
  read('apps/admin/src/views/RegistrationsView.vue').includes('回避名单'),
  '后台须有回避名单管理入口',
);

// ---------- 代拍：独立于时段的报名项 ----------
const proxyMigration = read('apps/server/src/migrations/027_proxy_shoot_session.sql');
assert.ok(proxyMigration.includes("'PROXY'"), 'event_sessions 须有 kind 区分代拍');
assert.ok(proxyMigration.includes('uk_event_proxy'), '同一场次最多一个代拍行');
const proxyDto = read('apps/server/src/domain/dto.ts');
assert.ok(proxyDto.includes("r.kind === 'PROXY'"), '时段 DTO 须映射 kind');
const proxyEvents = read('apps/server/src/modules/events.module.ts');
assert.ok(proxyEvents.includes('proxySessionOf'), '创建场次时须自动生成代拍行');
assert.ok(
  proxyEvents.includes("String((s as { kind?: string }).kind ?? 'NORMAL') === 'PROXY'"),
  '编辑场次时代拍行须单独处理，不能被当作未提交的常规时段删掉',
);
assert.ok(proxyEvents.includes('rawBodyOf'), '须区分「字段缺省」与「显式传 false」，否则改时段会误关代拍');
// 只切开关、不带 sessions 的编辑也要生成代拍，否则后台勾了但前台没入口
assert.ok(
  /hasProxyFlag && !wantsRelations/.test(proxyEvents),
  '只改代拍开关（不提交时段）时也必须生成/清理代拍项',
);
assert.ok(proxyEvents.includes('不能关闭本场的代拍'), '已有代拍报名时不得关闭代拍');
// 代拍不参与时间冲突
const proxyReg = read('apps/server/src/modules/registrations.module.ts');
assert.ok(proxyReg.includes("const isProxy"), '报名链路须识别代拍');
assert.ok(proxyReg.includes("s.kind <> 'PROXY'"), '代拍不参与常规时段的时间冲突检测');
assert.ok(read('apps/server/src/domain/policy.ts').includes('isProxy ? t >= parseUtc(session.endAt)'),
  '代拍以整场结束为界，不是时段开始');
assert.ok(read('apps/web/src/views/EventDetailView.vue').includes('代拍服务'), '前台须展示代拍选项');
// 代拍不限人数：跳过容量校验，也不累加计数器
assert.ok(
  read('apps/server/src/domain/policy.ts').includes('!isProxy && session.capacityUsed'),
  '代拍须跳过满员校验',
);
assert.ok(
  /isProxySession[\\s\\S]{0,400}?capacity_used = capacity_used \\+ \\?/.test(proxyReg) === false || proxyReg.includes('if (!isProxySession)'),
  '代拍不得累加时段占用计数',
);
assert.ok(read('apps/admin/src/views/EventsView.vue').includes('allowProxyShoot'), '后台须有代拍开关');
// 代拍不限人数：容量汇总、退名额、退款驳回都不得把它算进去
assert.ok(
  read('apps/server/src/domain/dto.ts').includes("kind !== 'PROXY'"),
  '场次汇总容量须排除代拍',
);
assert.ok(
  read('apps/server/src/modules/registrations.module.ts').includes("kind <> 'PROXY' AND capacity_used > 0"),
  '取消报名回退名额时须跳过代拍',
);
assert.ok(
  read('apps/server/src/modules/balance.module.ts').includes("kind <> 'PROXY' AND capacity_used < capacity"),
  '退款驳回回补名额时须跳过代拍',
);

/* ---------- 第 50 组：双模特各自照片与服装（不区分主副） ---------- */
// 数据模型：按「场次 × 模特」存服装与照片，而不是整场一份
const migration029 = read('apps/server/src/migrations/029_event_model_wardrobe.sql');
assert.ok(migration029.includes('wardrobe_urls'), '每位模特的服装须单独持久化');
assert.ok(migration029.includes('event_models'), '服装须挂在 event_models 上（场次 × 模特）');
const migration030 = read('apps/server/src/migrations/030_event_model_photos.sql');
assert.ok(migration030.includes('photo_urls'), '每位模特的照片须单独持久化');

const domainSlotSrc = read('packages/shared/src/types/domain.ts');
assert.ok(domainSlotSrc.includes('EventModelSlotDto'), '须有「模特在场次中的槽位」DTO');
assert.ok(domainSlotSrc.includes('modelSlots'), 'EventDto 须下发每人的照片与服装');
const slotBlock = domainSlotSrc.slice(
  domainSlotSrc.indexOf('export interface EventModelSlotDto'),
  domainSlotSrc.indexOf('export interface EventDto'),
);
assert.ok(slotBlock.includes('photoUrls') && slotBlock.includes('wardrobeUrls'),
  '槽位须同时含照片与服装');

const eventSlotSchemaSrc = read('packages/shared/src/schemas/event.ts');
assert.ok(eventSlotSchemaSrc.includes('modelWardrobes'), '输入 schema 须支持按模特的服装');
assert.ok(eventSlotSchemaSrc.includes('modelPhotos'), '输入 schema 须支持按模特的照片');

// 服务端：写入 / 读取 / 回退
assert.ok(eventsModuleSrc.includes('replaceEventModels'), '须有模特槽位写入函数');
assert.ok(eventsModuleSrc.includes('em.wardrobe_urls') && eventsModuleSrc.includes('em.photo_urls'),
  '读取须带上按模特的服装与照片');
assert.ok(eventsModuleSrc.includes('modelSlotsOf'), '须把模特行映射成槽位并做回退');
const slotFn = eventsModuleSrc.slice(
  eventsModuleSrc.indexOf('function modelSlotsOf'),
  eventsModuleSrc.indexOf('async function withRelations'),
);
assert.ok(slotFn.includes('eventWardrobes'), '服装须回退到整场那组');
assert.ok(slotFn.includes('eventPhotos') || slotFn.includes('profilePhoto'),
  '照片须回退到整场或档案首图');
assert.ok(eventsModuleSrc.includes('hasPhotoField'), '只改某位模特照片时也须落库');
// 按模特 id 对齐，而不是按数组下标（删掉第一位后下标会左移，会串图）
assert.ok(eventsModuleSrc.includes('prevWardrobe') && eventsModuleSrc.includes('prevPhoto'),
  '服装与照片须按模特 id 保留原值');

// 后台：不分主副模特，每人一套
const slotEventsViewSrc = read('apps/admin/src/views/EventsView.vue');
assert.ok(!slotEventsViewSrc.includes('selectedModel'), '不得再有「主模特」这一概念');
assert.ok(slotEventsViewSrc.includes('modelWardrobes') && slotEventsViewSrc.includes('modelPhotos'),
  '后台表单须按模特分别收集照片与服装');
assert.ok(slotEventsViewSrc.includes('模特 {{ idx + 1 }}'), '后台须为每位模特各渲染一张卡片');
assert.ok(slotEventsViewSrc.includes('场地照片由整场共用'), '场地照片须说明为整场共用，无需按模特重复上传');
assert.ok(slotEventsViewSrc.includes('pickModelPhotoAt'), '每位模特须能各自选照片');

// 海报：双模特各自展示自己的服装
const slotPosterSrc = read('apps/admin/src/utils/poster.ts');
assert.ok(slotPosterSrc.includes("case 'wardrobe2'"), '海报须支持第二模特的服装区块');
assert.ok(slotPosterSrc.includes('slotWardrobe'), '海报服装须按模特取值');
assert.ok(slotPosterSrc.includes('hasSecondModel'), '单模特场次须跳过第二模特区块');
const slotPosterSchemaSrc = read('packages/shared/src/schemas/poster.ts');
assert.ok(slotPosterSchemaSrc.includes('modelIndex'), '海报区块须能绑定到具体模特');
const duoBlock = slotPosterSchemaSrc.slice(
  slotPosterSchemaSrc.indexOf('const DUO'),
  slotPosterSchemaSrc.indexOf('const COMPACT'),
);
assert.ok(duoBlock.includes("mk('wardrobe'") && duoBlock.includes("mk('wardrobe2'"),
  '双人版式须同时含两位模特的服装');

// 前台：服装按模特分组展示
const webDetailSrc = read('apps/web/src/views/EventDetailView.vue');
assert.ok(webDetailSrc.includes('wardrobeGroups'), '前台服装须按模特分组');
assert.ok(webDetailSrc.includes('服装照片 · ${m.stageName}'), '双人场服装标题须带模特名');
assert.ok(webDetailSrc.includes('modelSlots'), '前台须使用按模特的照片与服装');

/* ---------- 第 51 组：部署打包的归档根目录必须是 photo-club/ ---------- */
// 踩过的坑：pack.py 曾把暂存目录名一起打进归档，
// 于是包内路径变成 .pack-staging/photo-club/deploy/…，
// 上线后解压到 /www/wwwroot 只多出一个隐藏目录，线上一个字节都没覆盖 → 「传了没生效」。
const packPy = read('deploy/pack.py');
assert.ok(packPy.includes("TOP = 'photo-club'"), '打包脚本须固定归档顶层为 photo-club');
assert.ok(packPy.includes('arcname=TOP'), '打包须用固定 arcname，不能带暂存目录名');
assert.ok(!packPy.includes('arcname=os.path.basename(SRC)'), '不得再用暂存目录名当归档根');
assert.ok(packPy.includes('打包自检失败'), '打包后须自检归档路径');
assert.ok(packPy.includes("m.name.startswith(TOP + '/')"), '自检须校验所有条目都在 photo-club/ 下');
assert.ok(packPy.includes("elif info.name.endswith('.sh')"), '脚本须保留 .sh 可执行位');
assert.ok(packPy.includes('info.mode = 0o755'), '目录与脚本须为 0755');

// Windows 上没有 bash 时用 pack.ps1 打包；它必须复用 pack.py 来写权限位，
// 否则会退回 bsdtar —— 那个 tar 会把 .sh 打成 666，线上 ./deploy.sh 直接 Permission denied。
const packPs1 = read('deploy/pack.ps1');
assert.ok(packPs1.includes("'deploy/pack.py'"), 'pack.ps1 须调用 pack.py 写入 Unix 权限位');
assert.ok(packPs1.includes('dist/index.html'), 'pack.ps1 须先检查双端构建产物存在');
assert.ok(packPs1.includes('pnpm build'), '缺少 dist 时须提示先执行 pnpm build');
assert.ok(!packPs1.includes('system32\\tar'), 'pack.ps1 不得使用会丢执行位的 Windows bsdtar');
assert.ok(read('package.json').includes('"build": "pnpm --filter @photo/web --filter @photo/admin build"'), '根 package.json 须提供 build 脚本');

/* ---------- 第 52 组：只给账号串认不出人，全站须同时下发并显示昵称 ---------- */
// 运营反馈：报名管理「用户」列只有 c1021522802 / symj_sunshine_young 这类自起的微信号，
// 想确认「这是谁」得去会员管理再搜一次。凡是展示用户的地方，昵称必须和微信号一起到手。
const nickDomainSrc = read('packages/shared/src/types/domain.ts');
assert.ok(nickDomainSrc.includes('userNickname: string | null'), '报名 DTO 须带报名人昵称');
assert.ok(nickDomainSrc.includes('accountNickname: string | null'), '积分流水 DTO 须带账户昵称');
assert.ok(nickDomainSrc.includes('actorNickname: string | null'), '审计日志 DTO 须带操作人昵称');
assert.ok(nickDomainSrc.includes('createdByNickname') && nickDomainSrc.includes('usedByNickname'),
  '邀请码 DTO 须带生成人与使用人昵称');
assert.ok(nickDomainSrc.includes('targetNickname'), '权限日志 DTO 须带被操作对象昵称');
assert.ok(nickDomainSrc.includes('boundNickname'), '模特档案 DTO 须带绑定账号昵称');

// 服务端：五张列表的 SQL 都要 join users 把昵称取回来，光有 wechat_id 不够
assert.ok(regModuleSrc.includes('u.nickname AS user_nickname'), '报名列表须 join 出昵称');
assert.ok(regModuleSrc.includes('u.nickname LIKE ?'), '报名搜索须能按昵称搜到人');
const nickBalSrc = read('apps/server/src/modules/balance.module.ts');
assert.ok(nickBalSrc.includes('u.nickname AS account_nickname'), '积分流水须 join 出昵称');
assert.ok(nickBalSrc.includes('u.nickname LIKE ?'), '流水搜索须能按昵称搜');
assert.ok(adminModuleSrc.includes('u.nickname AS actor_nickname'), '审计日志须 join 出操作人昵称');
assert.ok(adminModuleSrc.includes('t.nickname AS target_nickname'), '权限日志须 join 出被操作人昵称');
assert.ok(adminModuleSrc.includes('u.nickname LIKE ?'), '审计与权限日志搜索须能按昵称搜');
const nickInviteSrc = read('apps/server/src/modules/invite-codes.ts');
assert.ok(nickInviteSrc.includes('creator.nickname AS creator_nickname')
  && nickInviteSrc.includes('used.nickname AS used_nickname'), '邀请码须 join 出生成人与使用人昵称');

// CSV 导出：只有 user_id 时运营在 Excel 里认不出人，昵称列必须跟着导
const nickExportBlock = adminModuleSrc.slice(
  adminModuleSrc.indexOf('const EXPORT_TARGETS'),
  adminModuleSrc.indexOf('function csvCell'),
);
assert.ok(nickExportBlock.includes('user_nickname') && nickExportBlock.includes('actor_nickname')
  && nickExportBlock.includes('account_nickname') && nickExportBlock.includes('requester_nickname'),
  '四张导出表都须带昵称列');
assert.ok(nickExportBlock.includes('LEFT JOIN users'), '导出须 join users 才能拿到昵称');
// id 列不能因为加了昵称就被删掉：对账还要靠它回库核对
assert.ok(nickExportBlock.includes("columns: ['id', 'event_id', 'user_id', 'user_nickname'"),
  '导出加昵称后仍须保留裸 id 列供对账');

// 前端：统一走 personLabel，昵称优先、微信号兜底、最后才是 #id
const nickLabelsSrc = read('apps/admin/src/utils/labels.ts');
assert.ok(nickLabelsSrc.includes('export function personLabel'), '须有共用的「昵称（微信号）」拼接函数');
const personLabelFn = nickLabelsSrc.slice(
  nickLabelsSrc.indexOf('export function personLabel'),
  nickLabelsSrc.indexOf('export function', nickLabelsSrc.indexOf('export function personLabel') + 10),
);
assert.ok(personLabelFn.includes('withWechat'), '须支持「只显示昵称不带微信号」的窄列场景');
assert.ok(personLabelFn.includes("'—'"), '昵称与微信号都缺时须显示 — 而不是空白或 null');

// 各视图不得再把裸微信号当主名渲染
for (const [file, needles] of [
  ['apps/admin/src/views/RegistrationsView.vue', ['personLabel(r.userNickname, r.userWechatId']],
  ['apps/admin/src/views/FinanceView.vue', ['personLabel(t.accountNickname, t.accountWechatId', 'personLabel(r.requesterNickname, r.requesterWechatId']],
  ['apps/admin/src/views/CockpitView.vue', ['personLabel(r.userNickname, r.userWechatId', 'personLabel(r.requesterNickname, r.requesterWechatId']],
  ['apps/admin/src/views/GovernanceView.vue', ['personLabel(l.actorNickname, l.actorWechatId', 'personLabel(p.targetNickname, p.targetWechatId']],
  ['apps/admin/src/views/InviteCodesView.vue', ['personLabel(c.createdByNickname', 'personLabel(c.usedByNickname']],
  ['apps/admin/src/views/CouponsView.vue', ['personLabel(String(row.userNickname ?? \'\')']],
  ['apps/admin/src/views/ModelsView.vue', ['personLabel(m.boundNickname, m.boundWechatId']],
  ['apps/admin/src/views/EventsView.vue', ['personLabel(r.userNickname, r.userWechatId']],
  ['apps/admin/src/components/UserPicker.vue', ['personLabel(o.nickname, o.wechatId']],
]) {
  const src = read(file);
  assert.ok(src.includes('personLabel'), `${file} 须用 personLabel 拼用户显示名`);
  for (const needle of needles) assert.ok(src.includes(needle), `${file} 须把昵称作为主名（缺 ${needle}）`);
  assert.ok(src.includes("from '../utils/labels'"), `${file} 须从 utils/labels 引入 personLabel`);
}


/*
 * 昵称必显（第二批）：审计日志的「对象」列、会员管理列序、导入凭证与失败明细、
 * 以及登录/改密页的「当前账号」，凡是只给账号串或 #id 的地方都要有名字。
 */
assert.ok(adminModuleSrc.includes("tu.nickname AS target_nickname") && adminModuleSrc.includes("a.target_type = 'user'"),
  '审计日志须在 targetType=user 时 join 出被操作对象昵称（其它实体无法统一 join，保持 #id）');
assert.ok(nickDomainSrc.includes('targetNickname: string | null'),
  'AuditLogDto 须带 targetNickname（权限日志继承同一字段）');

const nickMembersSrc = read('apps/admin/src/views/MembersView.vue');
assert.ok(nickMembersSrc.includes('personLabel(c.nickname, c.wechatId)'),
  '导入凭证清单须显示「昵称（微信号）」而不是裸账号串');
assert.ok(nickMembersSrc.includes('personLabel(e.nickname, e.wechatId)'),
  '导入失败明细须显示昵称');
assert.ok(nickMembersSrc.includes("{{ u.nickname || '—' }}"),
  '会员管理主表须以昵称为主名');
assert.ok(
  nickMembersSrc.indexOf("{{ u.nickname || '—' }}") < nickMembersSrc.indexOf('{{ u.wechatId }}</td>'),
  '会员管理主表昵称列须排在微信号列之前',
);

const nickImportSrc = read('apps/server/src/modules/member-import.ts');
assert.ok(nickImportSrc.includes('nickname: r.nickname || null'),
  '导入凭证与失败明细都要回传昵称，否则运营只能看到账号串');
const nickImportsTypeSrc = read('packages/shared/src/types/imports.ts');
assert.ok(nickImportsTypeSrc.includes('nickname: string | null'),
  'MemberImportCredentialDto 与 MemberImportErrorDto 须带 nickname');

assert.ok(read('apps/web/src/views/ChangePasswordView.vue').includes('session.user?.nickname || session.user?.wechatId'),
  '前台改密页「当前账号」须昵称优先');
assert.ok(read('apps/admin/src/views/ForbiddenView.vue').includes('session.user.nickname || session.user.wechatId'),
  '后台 403 页「当前账号」须昵称优先');
assert.ok(read('apps/admin/src/views/GovernanceView.vue').includes('l.targetNickname || l.targetWechatId'),
  '审计日志「对象」列有昵称时须显示昵称，缺才退化成 #id');

// ---- 53) E2E 全流程修复守门：幂等重放不双重包裹 + 冲突详情透传 ----
// 背景：scripts/e2e-local.mjs 真实后端全流程测试发现两个真实 bug，此处固化防回归。
const idemSrc53 = read('apps/server/src/db/idempotency.ts');
assert.ok(idemSrc53.includes('replay: { data: unknown } | null'),
  '幂等缓存回放的是业务数据而非完整响应包，避免路由层 sendOk 二次包裹');
assert.ok(idemSrc53.includes('data: unknown'),
  'completeIdempotency 须接收业务数据（不是 ApiResponse），否则重放双重包裹');
assert.ok(idemSrc53.includes("typeof row.response_json === 'string'"),
  'mysql2 JSON 列可能返回对象或字符串，回放须兼容两种形态');
const regSrc53 = read('apps/server/src/modules/registrations.module.ts');
assert.ok(regSrc53.includes('completeIdempotency(conn, scopedKey, batch)'),
  '报名幂等须缓存 batch 业务数据，不能存 successResponse(batch) 整包');
assert.ok(regSrc53.includes('return claim.replay.data as RegistrationBatchDto'),
  '重放须取缓存业务数据返回，路由层再包响应壳');
const errMidSrc53 = read('apps/server/src/middleware/error.ts');
assert.ok(errMidSrc53.includes('appError.details'),
  '错误出口须透传 AppError.details（如时段冲突 conflicts），不能恒为 null');
const apiRespSrc53 = read('packages/shared/src/errors.ts');
assert.ok(apiRespSrc53.includes('details?: unknown'),
  'ApiResponse 须带可选 details 字段承载错误附加详情');
const httpSrc53 = read('packages/shared/src/api/http.ts');
assert.ok(httpSrc53.includes('body.details') && httpSrc53.includes('serverBody.details'),
  'HTTP 客户端还原 AppError 时须并入服务端 details，前台才能拿到撞期明细');

// ---- 54) 普通用户报名「待支付」流程守门（2026-11-17 需求：确认收款才算已确认） ----
// 背景：非会员线上登记原来直接落 CONFIRMED，运营还没收到钱状态就是「已确认」。
// 现在非会员先落 PENDING_PAYMENT（占名额），确认收款才转 CONFIRMED；待支付可直接取消（无退款单）。
const enumsSrc54 = read('packages/shared/src/enums.ts');
assert.ok(enumsSrc54.includes("'PENDING_PAYMENT'") && enumsSrc54.includes("PENDING_PAYMENT: ['CONFIRMED', 'CANCELLED']"),
  '报名状态枚举须含 PENDING_PAYMENT，且只能转 CONFIRMED/CANCELLED（不允许直接签到）');
assert.ok(read('packages/shared/src/labels.ts').includes("PENDING_PAYMENT: '待支付'"),
  'PENDING_PAYMENT 须有中文文案「待支付」');
const migSrc54 = read('apps/server/src/migrations/031_registration_pending_payment.sql');
assert.ok(migSrc54.includes('PENDING_PAYMENT'),
  '迁移 031 须把 registrations.status ENUM 扩出 PENDING_PAYMENT');
const regSrc54 = read('apps/server/src/modules/registrations.module.ts');
assert.ok(regSrc54.includes("const regStatus = member ? 'CONFIRMED' : 'PENDING_PAYMENT'"),
  '非会员线上报名须先落 PENDING_PAYMENT，不能直接 CONFIRMED');
assert.ok(regSrc54.includes("IN ('PENDING_PAYMENT','CONFIRMED','CHECKED_IN')"),
  '冲突检测与名额上限须把待支付算作占位，防止「先登记不付钱」绕过限制');
assert.ok(regSrc54.includes("const noMoney = reg.status === 'PENDING_PAYMENT' || reg.status === 'WAITLISTED'"),
  '待支付取消走 CANCELLED（无资金可退），不进退款流程');
assert.ok(regSrc54.includes("target === 'CANCELLED' && reg.status === 'PENDING_PAYMENT'") && regSrc54.includes('releaseCouponOf(conn, regId)'),
  '待支付取消须归还名额并立即退券（钱没收到，无需等退款完成）');
assert.ok(regSrc54.includes("const promoting = row.status === 'PENDING_PAYMENT'"),
  '确认收款须把待支付转 CONFIRMED（历史 CONFIRMED+UNPAID 只改收款标记）');
assert.ok(regSrc54.includes("status IN ('PENDING_PAYMENT','CONFIRMED')"),
  '待收款统计须同时覆盖待支付新流程与历史 CONFIRMED+UNPAID');
const evSrc54 = read('apps/server/src/modules/events.module.ts');
assert.ok(evSrc54.includes("'PENDING_PAYMENT'") && evSrc54.includes("reg.status === 'PENDING_PAYMENT'"),
  '主办方取消须处理待支付单：直接 CANCELLED、退名额退券，不建退款单');
assert.ok(read('apps/server/src/modules/auth/service.ts').includes("'PENDING_PAYMENT'"),
  '注销拦截须把待支付也算作有效占位登记');
// 前台：非会员登记成功弹「待支付」引导 + 我的登记/票根/后台文案
const webDetail54 = read('apps/web/src/views/EventDetailView.vue');
assert.ok(webDetail54.includes('pendingGuide') && webDetail54.includes('登记成功，待支付'),
  '非会员登记成功须弹待支付引导（含客服二维码），不能 toast 一句就跳走');
assert.ok(webDetail54.includes('联系客服线下付款，确认收款后登记生效'),
  '确认弹窗结算方式须按会员/非会员分支，非会员提示联系客服付款');
const webMine54 = read('apps/web/src/views/MyRegistrationsView.vue');
assert.ok(webMine54.includes("PENDING_PAYMENT: '待支付'") && webMine54.includes('联系客服付款'),
  '我的登记须显示待支付徽章并提供联系客服付款入口');
assert.ok(webMine54.includes("r.status !== 'PENDING_PAYMENT'"),
  '待支付登记不展示票根入口（钱没付，票根无效）');
const webTicket54 = read('apps/web/src/views/TicketView.vue');
assert.ok(webTicket54.includes('pendingPayment') && webTicket54.includes("PENDING_PAYMENT: '待支付'"),
  '票根页待支付须显示「尚未付款，票根暂不可用」而不是可用票根');
const adminLabels54 = read('apps/admin/src/utils/labels.ts');
assert.ok(adminLabels54.includes('PENDING_PAYMENT') && adminLabels54.includes('待支付'),
  '后台状态徽章须含待支付');
const adminRegs54 = read('apps/admin/src/views/RegistrationsView.vue');
assert.ok(adminRegs54.includes("r.status === 'PENDING_PAYMENT'") && adminRegs54.includes('确认收款'),
  '后台报名管理须支持待支付：可取消、确认收款按钮文案为「确认收款」');
assert.ok(adminRegs54.includes('不产生退款单'),
  '后台取消待支付单的确认文案须说明不产生退款单');

/* ---------- 第 56 组：已取消报名不得再收款 + 非会员取消提示联系客服 ---------- */
// 已取消/已退款的报名 payment_status 可能仍是 UNPAID，只查收款标记会把「确认收款」按钮露给死单
assert.ok(regSrc54.includes("row.status !== 'PENDING_PAYMENT' && row.status !== 'CONFIRMED'") && regSrc54.includes('不能再确认收款'),
  '确认收款（单条+批量）须拒绝已取消/已退款的报名');
assert.ok(adminRegs54.includes("r.paymentStatus === 'UNPAID' && (r.status === 'PENDING_PAYMENT' || r.status === 'CONFIRMED')"),
  '后台确认收款按钮只对有效状态（待支付/已确认）展示');
// 非会员线下付款：取消提示不能提「退回积分」，要引导联系客服
assert.ok(webMine54.includes("const offline = r.paymentStatus !== 'NOT_REQUIRED'") && webMine54.includes('请联系客服处理退款'),
  '非会员取消登记的确认框与成功提示须引导联系客服退款，不提退回积分');
assert.ok(read('apps/web/src/views/TermsView.vue').includes('线下付款的登记，取消后请联系客服处理退款事宜'),
  '用户协议须写明线下付款取消走客服退款，不走积分退回');

/* ---------- 第 55 组：近期排序报名中优先 + 游客价格/登记信息隐藏 ---------- */
const evSrc55 = read('apps/server/src/modules/events.module.ts');
assert.ok(evSrc55.includes("CASE WHEN status = 'REGISTRATION_OPEN' AND registration_close_at > ? THEN 0 ELSE 1 END ASC"),
  '近期列表须报名中优先排序，避免已截止场次把可报名场次挤到第二页');
assert.ok(evSrc55.includes("scope === 'past' && !identity"),
  '游客请求历史场次须返回空页（不暴露历史内容）');
const webCard55 = read('apps/web/src/components/EventCard.vue');
assert.ok(webCard55.includes('session.user ? myPrice : fullPrice') && webCard55.includes('session.user && !session.isMember'),
  '场次卡片各档价格游客可见，但结算提示只对登录用户展示');
const webDetail55 = read('apps/web/src/views/EventDetailView.vue');
assert.ok(webDetail55.includes('v-if="event.prices?.length"') && webDetail55.includes('session.user && p.level === myPriceLevel'),
  '详情页价格表游客可见，但等级高亮只对登录用户展示');
assert.ok(webDetail55.includes('须知：仅登录用户可见'),
  '登记须知游客不可见');
assert.ok(webDetail55.includes('游客整条不显示') && !webDetail55.includes('登录后登记'),
  '游客吸底登记条整条不显示（不展示登记按钮、结算金额与登录引导）');

/* ---------- 第 57 组：海报体现整场人数比 ---------- */
// 人数比是整场固定一个值（events.ratio_label），不按时段区分；
// 海报场次块标题行必须印出来，否则导出的海报看不到「4V1」这类关键信息。
const poster57 = read('apps/admin/src/utils/poster.ts');
assert.ok(poster57.includes('drawSessionsBlock(ctx, block, event.sessions ?? [], hasProxy, event.ratioLabel ?? null, pal)'),
  '海报场次块须接收整场人数比与主题调色板');
assert.ok(poster57.includes("const ratio = (eventRatio ?? '').trim()") && poster57.includes('ctx.fillText(`· ${ratio}`, headCursor, block.y + 22)'),
  '海报场次安排标题行须印整场人数比（支持代拍之后，一次即可）');
assert.ok(/if \(ratio\) \{\s*ctx\.fillStyle = pal\.accent;/.test(poster57),
  '人数比须用主题主色，与橙色「支持代拍」区分颜色');
assert.ok(poster57.includes("const PROXY_TAG = '#f5a524'") && poster57.includes('ctx.fillStyle = PROXY_TAG;'),
  '「支持代拍」保持固定橙色，不跟随主题（两个标签必须分得开）');
const dom57 = read('packages/shared/src/types/domain.ts');
assert.ok(dom57.includes('ratioLabel: string | null'),
  'EventDto 须保留整场人数比字段');
const sch57 = read('packages/shared/src/schemas/event.ts');
assert.ok(sch57.includes('ratioLabel: z.string().trim().max(16).nullable().optional()'),
  '场次输入 schema 须保留整场人数比');
// 用户明确：人数比固定一个，不按时段来——时段级字段不得残留
assert.ok(!read('apps/server/src/domain/dto.ts').includes('session_ratio_label'),
  '时段 DTO 不得带时段级人数比（人数比整场固定）');
assert.ok(!read('apps/server/src/modules/events.module.ts').includes('ratio_label, sort_no'),
  'event_sessions 写入不得带时段级人数比列');
assert.ok(!read('apps/admin/src/views/EventsView.vue').includes('s.ratioLabel'),
  '后台时段行不得有人数比输入（整场一个值）');
assert.ok(!read('apps/web/src/views/EventDetailView.vue').includes('s.ratioLabel'),
  '前台时段按钮不得按时间段显示人数比');

/* ---------- 第 58 组：海报多配色主题 + 设计器工作台增强 ---------- */
// 配色不是「换几个色块」：整张海报的次要文字、三档价格、图片蒙层与描边
// 都由 bg/accent/text 三个色派生，浅色底必须自动转深色文字，否则白底白字。
const sch58 = read('packages/shared/src/schemas/poster.ts');
assert.ok(sch58.includes('export const posterThemeSchema') && sch58.includes('export type PosterThemeDto'),
  '须有主题契约（bg/accent/text）');
assert.ok(sch58.includes("theme: posterThemeSchema.nullable().default(null)"),
  '版式须带可选主题字段，旧版式（无 theme）仍可通过校验');
for (const key of ['midnight', 'ink', 'porcelain', 'forest', 'violet', 'ocean']) {
  assert.ok(sch58.includes(`'${key}'`), `须内置配色方案 ${key}`);
}
assert.ok(sch58.includes('export function posterThemeOf') && sch58.includes('export const DEFAULT_POSTER_THEME'),
  '须有取主题与默认主题的工具');
assert.ok(sch58.includes('theme: PosterThemeDto | null = null'),
  '换版式时须能保留当前配色（否则切版式会把配色冲掉）');

const poster58 = read('apps/admin/src/utils/poster.ts');
assert.ok(poster58.includes('interface PosterPalette') && poster58.includes('function paletteOf'),
  '渲染器须有调色板派生层，而不是各处写死色值');
assert.ok(poster58.includes('const pal = paletteOf(layout.theme)') && poster58.includes('ctx.fillStyle = pal.bg'),
  'renderPoster 须按版式主题铺底色');
assert.ok(poster58.includes('luminance(bg) > 0.45'),
  '须按底色亮度自动切换深/浅配色（浅色主题不能白底白字）');
assert.ok(poster58.includes('pal.price[item.level]'),
  '三档价格配色须由主题派生');
assert.ok(!poster58.includes('const PRICE_TONES'),
  '不得残留写死的三档价格色表');
// 二维码卡片必须始终白底深字，否则扫不出来
assert.ok(/function drawQrBlock[\s\S]*?'rgba\(255,255,255,0\.97\)'/.test(poster58),
  '二维码卡片保持白底（不跟随主题，否则扫码失败）');

const designer58 = read('apps/admin/src/components/PosterDesigner.vue');
for (const fn of [
  'function applyTheme', 'function setThemeColor', 'function resetTheme',
  'function undo', 'function redo', 'function pushHistory',
  'function toggleSelect', 'function selectAll', 'function clearSelection',
  'function alignSelection', 'function distributeSelection', 'function matchSize',
  'function moveLayer', 'function nudgeSelection', 'function duplicateSelection',
  'function copySelection', 'function pasteClipboard',
  'function exportLayoutJson', 'function importLayoutJson', 'function zoomBy',
]) {
  assert.ok(designer58.includes(fn), `设计器须实现 ${fn}`);
}
assert.ok(designer58.includes('const HISTORY_LIMIT = 60') && designer58.includes('const snapshot = (): string => JSON.stringify(layout.value)'),
  '撤销重做须存整份版式快照（任何改动都能回退）');
assert.ok(designer58.includes('ev.shiftKey && mode === \'move\''),
  'Shift+按下须是多选而不是把区块拖走');
assert.ok(designer58.includes('const group = mode === \'move\' && multiSelected.value.size > 1'),
  '多选拖动须整组平移');
assert.ok(designer58.includes('multiSelected.value.has(b.id)') && designer58.includes('collectSnapTargets'),
  '吸附须排除整个选区（组内不互相吸附，否则被拉扯变形）');
assert.ok(designer58.includes("case 'z': ev.shiftKey ? redo() : undo()") && designer58.includes("case 'd': duplicateSelection()") && designer58.includes("case 's': void save()"),
  '须有 Ctrl+Z / Ctrl+D / Ctrl+S 快捷键');
assert.ok(designer58.includes('const fitW = computed(() => {') && designer58.includes('const stageW = computed(() => fitW.value * zoom.value)'),
  '缩放须作用在内层宽度、基准宽取自外层视口与视口高（断开越量越大的正反馈，且 100% 时整张一屏可见）');
assert.ok(designer58.includes('viewportH.value = h') && designer58.includes("window.addEventListener('resize', measure)"),
  '基准高须随窗口尺寸更新，否则换屏幕后画布仍按旧高度算');
assert.ok(/stageStyle = computed\(\(\) => \(\{[\s\S]*?maxWidth: `\$\{Math\.round\(stageW\.value\)\}px`/.test(designer58),
  '行内 max-width 须覆盖 CSS 里那条高度基准，否则点 + 号只让 stage 变宽、画布不动');
assert.ok(designer58.includes('.poster-viewport') && designer58.includes('max-height: var(--pd-canvas-h)'),
  '画布视口须限高并自绘滚动条，放大后才能滚而不是撑破弹窗');
assert.ok(designer58.includes('showSafeArea') && designer58.includes('showGrid') && designer58.includes('showFrames'),
  '须有安全边距 / 网格 / 区块框三个参考层开关');
assert.ok(designer58.includes('lightCanvas') && designer58.includes("'is-light-canvas': lightCanvas"),
  '浅色主题下画布辅助框须换深色描边');
assert.ok(designer58.includes('.pd-swatch') && designer58.includes('.pd-colorrow'),
  '须有色卡与三色取色器 UI');
assert.ok(designer58.includes('::-webkit-scrollbar-thumb') && designer58.includes('scrollbar-color'),
  '滚动条须按面板调色板自绘（含 Firefox 兜底），不留浏览器默认灰条');
assert.ok(designer58.includes('跟随主题配色'),
  '文字色留空提示须说明跟随主题，而不是写死「默认白色」');
// 对齐 / 分布 / 同尺寸 / 图层微调 / 复制粘贴 都是「一次操作一条历史」，
// 否则批量操作撤销时只回退最后一格，用户会以为撤销坏了。
assert.ok(/function (alignSelection|distributeSelection|matchSize|moveLayer|nudgeSelection|duplicateSelection|pasteClipboard|removeSelection)\b[\s\S]{0,400}?pushHistory\(\)/.test(designer58),
  '批量与图层操作须各自记一条历史快照');
assert.ok(designer58.includes('function moveLayer') && designer58.includes('if (a.z === b.z)'),
  '同 z 交换须让出一格，否则图层顺序看起来没变');
assert.ok(designer58.includes('function pasteClipboard') && designer58.includes('clipboard'),
  '复制粘贴须有独立剪贴板，且粘贴后偏移呈阶梯（连续粘贴不叠在同一处）');
assert.ok(designer58.includes('function exportLayoutJson') && designer58.includes('function importLayoutJson'),
  '须能导出 / 导入版式 JSON（模板复用与备份）');

/* ---------- 第 59 组：场次安排高度自适应 + 溢出一键修复 ---------- */
/**
 * 用户实测：双人版场次安排只有 160px 高，三个时段里第三场被静默丢掉。
 * 根因是把「能排几行」当成「能排几个时段」去 slice（双列布局下容量应是行×2）。
 * 这一组盯住三件事：容量算法、放不下时的显式回报、以及三套预设都留足高度。
 */
const poster59 = read('apps/admin/src/utils/poster.ts');
assert.ok(poster59.includes('interface SessionsLayout') && poster59.includes('neededH: number'),
  '场次绘制须回报排版结果（缺几场 + 需要多高）');
assert.ok(poster59.includes('const capacity = fitRows * cols'),
  '双列布局的容量必须是「行数 × 列数」，不能拿行数当时段数（否则第三场被丢）');
assert.ok(poster59.includes('const needRows = Math.max(1, Math.ceil(sorted.length / cols))'),
  '行高须按实际需要的行数收缩，而不是先砍内容');
assert.ok(poster59.includes('const rowH = Math.max(24, Math.min(40, Math.floor(avail / needRows) || 24))'),
  '行高压缩须有下限（低于 24px 字会挤成一团）');
assert.ok(poster59.includes('const hidden = Math.max(0, sorted.length - shown.length)'),
  '须算出被省略的时段数');
assert.ok(poster59.includes('（+${hidden} 场）') || poster59.includes('`（+${hidden} 场）`'),
  '放不下时标题须显式标出还差几场，不能只写「共 N 场」让人以为全画了');
assert.ok(poster59.includes('overflow.push({ id: block.id, hidden: layoutInfo.hidden, neededH: layoutInfo.neededH })'),
  '渲染器须把溢出区块回报给设计器');
assert.ok(poster59.includes('input.onDiagnostics?.({ skippedIds, hasSecondModel, overflow })'),
  '诊断回调须带上 overflow（导出路传了也无副作用）');
assert.ok(poster59.includes('const labelSize = Math.max(16, Math.min(25, Math.round(rowH * 0.62)))'),
  '行内字号须跟行高走，否则压扁行距后上下行叠字');
assert.ok(/let headSize = 22;[\s\S]*?while \(headSize > 16 && headWidth\(main, headSize\) > block\.w\)/.test(poster59),
  '标题行三段（场次/代拍/人数比）超宽时须先缩字号，人数比不能被裁掉');

const sch59 = read('packages/shared/src/schemas/poster.ts');
const duo59 = sch59.slice(sch59.indexOf('const DUO'), sch59.indexOf('const COMPACT'));
const compact59 = sch59.slice(sch59.indexOf('const COMPACT'), sch59.indexOf('const PRESETS'));
assert.ok(duo59.includes("mk('sessions', 72, 1184, 540, 192)"),
  '双人版场次区块须留 192px（三/四场都排得下），原 160 会丢第三场');
assert.ok(compact59.includes("mk('sessions', 72, 1204, 660, 192)"),
  '通栏版场次区块同样须留 192px');
assert.ok(duo59.includes("mk('prices', 72, 1392, 540, 96)") && compact59.includes("mk('prices', 72, 1408, 660, 96)"),
  '场次拉高后价格须顺移，不能与场次叠在一起');
assert.ok(sch59.includes('高度不足时行高自动压缩'),
  '区块说明须写清新的自适应行为（不再是「自动减少行数」）');

const designer59 = read('apps/admin/src/components/PosterDesigner.vue');
assert.ok(designer59.includes('const renderOverflow = ref<') && designer59.includes('renderOverflow.value = [...info.overflow]'),
  '设计器须接收渲染器回报的溢出清单');
assert.ok(designer59.includes('const overflowBlocks = computed(') && designer59.includes('byId.get(o.id)?.visible'),
  '溢出提示须过滤已删除 / 已隐藏的区块，避免留下点不动的僵尸告警');
assert.ok(designer59.includes('function fitOverflow') && designer59.includes('block.h = Math.min(3240, Math.max(block.h, target.neededH))'),
  '须能一键把区块拉高到刚好排得下');
assert.ok(/function fitOverflow[\s\S]{0,400}?pushHistory\(\)/.test(designer59),
  '一键拉高须可撤销');
assert.ok(designer59.includes('class="pd-overflow mb-2"') && designer59.includes('个时段未显示') && designer59.includes('拉高到 {{ o.neededH }}px'),
  '画布上方须有可见的溢出告警与修复按钮');
assert.ok(designer59.includes('.pd-overflow-row') && designer59.includes('.pd-overflow-fix'),
  '溢出告警须有自己的视觉语言（琥珀警示条），不能是一行灰字');
assert.ok(designer59.includes('sessions: { x: 72, y: 1200, w: 528, h: 192 }'),
  '新增场次区块的默认高度也须是 192，否则一加出来就缺场');

/* ---------- 第 60 组：文字排版/效果/锁定 + 设计器三栏布局 ---------- */

const sch60 = read('packages/shared/src/schemas/poster.ts');
assert.ok(sch60.includes('rotation: z.number().int().min(-180).max(180).default(0)'),
  '旋转必须限定 -180..180 的整数：小数会在 JSON 里留下 12.000000000000002');
assert.ok(sch60.includes("fontWeight: z.union([z.literal(400), z.literal(600), z.literal(800)]).nullable().default(null)"),
  '字重只开放三档：中文黑体在浏览器里只有这三档能明显分辨，给 100..900 全是同样的字形');
assert.ok(sch60.includes('letterSpacing: z.number().int().min(-6).max(24).nullable().default(null)'),
  '字间距须 nullable：null 表示「用渲染器给的默认值」，写死 0 会把标题默认的收紧字距废掉');
assert.ok(sch60.includes('lineHeightPct: z.number().int().min(80).max(260).nullable().default(null)'),
  '行高存百分比而不是 px：存 px 时一改字号多行就会挤成一坨');
assert.ok(sch60.includes('strokeWidth: z.number().int().min(0).max(12).default(0)') && sch60.includes('bgColor:'),
  '描边宽度与底板色须独立于文字色，才能「只描边不改字色」');
assert.ok(sch60.includes('locked: z.boolean().default(false)'),
  '区块锁定须落进版式 JSON：否则刷新页面锁定就丢了');

const poster60 = read('apps/admin/src/utils/poster.ts');
assert.ok(/function setFont\([\s\S]{0,200}?block: PosterBlockDto,?\s*\): void/.test(poster60),
  '字号与字重必须在同一个入口统一设置，散落各处必然漏掉新增区块');
assert.ok(poster60.includes("spacing === 0 ? '0px'") && poster60.includes('letterSpacing?: string }'),
  '字间距优先用原生 letterSpacing（逐字绘制会丢中文连字与英文 kerning）');
assert.ok(poster60.includes('function applyTextEffects(') && poster60.includes('function clearTextEffects('),
  '文字效果须有统一的开与关：只开不关会让后续区块连带吃到描边与阴影');
assert.ok(/function paintText\([\s\S]{0,600}?strokeText[\s\S]{0,200}?fillText/.test(poster60),
  '必须先描边再填充：反过来会把字形内部削细一圈，中文小字尤其明显');
assert.ok(poster60.includes('function fillTracked(') && poster60.includes('function trackedWidth('),
  '有字间距时不能直接用 fillText，否则 textAlign 对不齐');
assert.ok(poster60.includes('function lineHeightOf('),
  '行高须走统一换算，各区块各写一份比值迟早不一致');
assert.ok(/const rotation = block\.rotation \?\? 0;[\s\S]{0,400}?ctx\.rotate\(\(rotation \* Math\.PI\) \/ 180\)/.test(poster60),
  '渲染器须真的把 rotation 应用到画布');
assert.ok(poster60.indexOf('if (rotated) {') < poster60.indexOf('if (clipped) {'),
  '旋转必须在裁切之前 save：顺序反了裁切矩形不跟着转，斜排文字会被直边切掉');

const designer60 = read('apps/admin/src/components/PosterDesigner.vue');
assert.ok(designer60.includes('class="pd-workbench"') && designer60.includes('pd-pane-left') && designer60.includes('pd-pane-right'),
  '设计器须改成三栏：配色与图层在左、画布在中、选中属性在右');
assert.ok(/\.pd-pane-left \{[\s\S]{0,240}?height: var\(--pd-pane-h\);[\s\S]{0,80}?overflow: hidden;/.test(designer60),
  '左栏须定高且自己不滚（整栏一条 + 图层列表一条 = 套娃滚动条），剩余高度全给图层卡内部滚');
assert.ok(designer60.includes('.pd-pane-right') && designer60.includes('max-height: var(--pd-pane-h)'),
  '右栏须限高滚动（用 --pd-pane-h 统一预算），否则整页还是会出滚动条、画布被顶出视口');
assert.ok(designer60.includes('class="pd-layer-scroll"') && designer60.includes('function editableOf('),
  '图层列表须有独立滚动容器，卡片高度不再压扁其它卡');
assert.ok(designer60.includes('v-model="selected.rotation"') && designer60.includes('v-model="selected.letterSpacing"'),
  '属性面板须能直接调旋转与字间距');
assert.ok(designer60.includes('function toggleLock(id: string)') && designer60.includes('@click.stop="toggleLock(b.id)"'),
  '图层行须能一键锁定/解锁，不然解个锁要翻到右栏找');
assert.ok(/if \(block\.locked\) \{[\s\S]{0,200}?selectOnly\(block\.id\);[\s\S]{0,40}?return;/.test(designer60),
  '锁定只拦几何变更不拦选中：锁上之后还得能点开面板解锁、改文字');
assert.ok(designer60.includes('function editableOf(') && designer60.includes('filter((b) => !b.locked)'),
  '对齐/分布/微调须跳过锁定区块，否则「锁定」形同虚设');
assert.ok(designer60.includes("'is-locked': b.locked") && designer60.includes('.poster-hotspot.is-locked'),
  '锁定的区块在画布上要有可辨识的态（框直接收起，只留透明命中区）');
assert.ok(!designer60.includes('lg:w-[336px]'),
  '原来的右侧单列容器必须拆掉，否则三栏之外还挂着一列');

/* ---------- 第 61 组：后台取消不受「免费取消提前量」限制 ---------- */
const reg61 = read('apps/server/src/modules/registrations.module.ts');
assert.ok(reg61.includes('bypassCancelWindow?: boolean'),
  'cancelRegistration 须有开窗口开关：后台取消要被放行，会员自助取消仍要拦');
assert.ok(reg61.includes('!opts.bypassCancelWindow && !canCancel('),
  '带开关时不得再走 canCancel 判断，否则运营仍会撞上「已超过可取消时间」');
assert.ok(reg61.includes('await cancelRegistration(identity.userId, req.params.id, payload.reason);'),
  '前台自助取消必须保持原样：会员提前量限制是给会员的，不是给运营的');
assert.ok(reg61.includes('await cancelRegistration(String(row.user_id), req.params.id, payload.reason, { bypassCancelWindow: true });'),
  '后台单条取消须越过取消窗口');
assert.ok(reg61.includes('await cancelRegistration(String(row.user_id), id, payload.reason, { bypassCancelWindow: true });'),
  '后台批量取消须与单条同口径，否则批量里那几条会被跳过');
assert.equal((reg61.match(/\.\.\.\(payload\.action === 'CANCEL' \? \{ bypassCancelWindow: true \} : \{\}\)/g) ?? []).length, 2,
  '单条与批量两条审计路径都要记 bypassCancelWindow，事后能查出谁在窗口外放的');
const adminRegView61 = read('apps/admin/src/views/RegistrationsView.vue');
assert.ok(adminRegView61.includes('后台取消不受「免费取消截止时间」限制'),
  '确认弹窗要明说后台不受时间限制，否则运营会以为还得赶截止');

/* ---------- 第 62 组：同场次内更换时间段 ---------- */
// 纯函数：校验链顺序 + 自助与后台两档口径
const swBase = () => ({
  status: 'CONFIRMED',
  eventId: '1',
  from: { id: '21', kind: 'NORMAL', startAt: '2026-12-20 10:00:00.000' },
  to: {
    id: '22', eventId: '1', kind: 'NORMAL', status: 'OPEN',
    startAt: '2026-12-20 12:00:00.000', capacity: 4, capacityUsed: 1,
  },
  restricted: false, conflict: false, switchCount: 0, freeCancelBeforeHours: 24, now,
});
const sw = (over = {}, opts) => S.decideSessionSwitch({ ...swBase(), ...over }, opts);
assert.equal(sw().ok, true, '同场次、目标有空位、旧时段在取消窗口内，应当允许改期');
// 跨场次等于换商品（价格/政策/券都可能不同），只能取消后重报
assert.equal(sw({ to: { ...swBase().to, eventId: '2' } }).reasonCode, S.BIZ_CODES.SESSION_SWITCH_CROSS_EVENT);
// 已签到（等于伪造出勤）与退款中（退款单挂在旧时段上）都不能改
assert.equal(sw({ status: 'CHECKED_IN' }).reasonCode, S.BIZ_CODES.SESSION_SWITCH_NOT_ALLOWED);
assert.equal(sw({ status: 'REFUND_PENDING' }).reasonCode, S.BIZ_CODES.SESSION_SWITCH_NOT_ALLOWED);
assert.equal(sw({ to: { ...swBase().to, id: '21' } }).reasonCode, S.BIZ_CODES.SESSION_SWITCH_NOT_ALLOWED);
// 代拍与常规时段计费与出勤口径不同，互改须走取消 + 重报
assert.equal(sw({ to: { ...swBase().to, kind: 'PROXY' } }).reasonCode, S.BIZ_CODES.SESSION_SWITCH_NOT_ALLOWED);
assert.equal(sw({ to: { ...swBase().to, status: 'CLOSED' } }).reasonCode, S.BIZ_CODES.EVENT_NOT_OPEN);
// 已开演的时段不能再往里挪人：现场名单已经定了
assert.equal(sw({ to: { ...swBase().to, startAt: '2026-11-08 10:00:00.000' } }).reasonCode, S.BIZ_CODES.EVENT_NOT_OPEN);
assert.equal(sw({ to: { ...swBase().to, capacityUsed: 4 } }).reasonCode, S.BIZ_CODES.EVENT_FULL);
// 代拍不占人数，容量对它无意义
assert.equal(sw({ from: { ...swBase().from, kind: 'PROXY' }, to: { ...swBase().to, kind: 'PROXY', capacityUsed: 9 } }).ok, true);
// 满员先于回避与冲突：先说「满了」比先说「你被回避了」争议小
assert.equal(sw({ to: { ...swBase().to, capacityUsed: 4 }, restricted: true, conflict: true }).reasonCode, S.BIZ_CODES.EVENT_FULL);
assert.equal(sw({ restricted: true }).reasonCode, S.BIZ_CODES.SESSION_RESTRICTED);
assert.equal(sw({ restricted: true }, { admin: true, force: true }).ok, true, 'force 只给后台，且只放开回避名单');
assert.equal(sw({ conflict: true }).reasonCode, S.BIZ_CODES.SCHEDULE_CONFLICT);
assert.equal(sw({ conflict: true }, { admin: true, force: true }).reasonCode, S.BIZ_CODES.SCHEDULE_CONFLICT,
  'force 不得越过时间冲突：会员同一时间只能出现在一个现场');
// 自助限次与免费取消窗口；后台都不受（运营常在人已经到临场时接电话）
assert.equal(sw({ switchCount: 3 }).reasonCode, S.BIZ_CODES.SESSION_SWITCH_LIMIT);
assert.equal(sw({ switchCount: 3 }, { admin: true }).ok, true);
assert.equal(sw({ from: { ...swBase().from, startAt: '2026-11-09 00:00:00.000' } }).reasonCode, S.BIZ_CODES.REFUND_WINDOW_CLOSED);
assert.equal(sw({ from: { ...swBase().from, startAt: '2026-11-09 00:00:00.000' } }, { admin: true }).ok, true);
// 后台也越不过容量：越过就是超卖
assert.equal(sw({ to: { ...swBase().to, capacityUsed: 4 } }, { admin: true, force: true }).reasonCode, S.BIZ_CODES.EVENT_FULL);
assert.equal(S.MAX_SESSION_SWITCH_SELF, 3, '自助改期上限须为常量，前端提示与服务端判定共用同一个值');

// 服务端：先占新位再放旧位，且冲突查询排除自己
const reg62 = read('apps/server/src/modules/registrations.module.ts');
const switchFn = reg62.slice(reg62.indexOf('async function switchRegistrationSession'), reg62.indexOf('async function sessionSwitchOptionsOf'));
assert.ok(switchFn.length > 0, '改期主函数须独立成函数，两条路由共用同一份逻辑');
const takeIdx = switchFn.indexOf('capacity_used = capacity_used + 1 WHERE id = ? AND capacity_used + 1 <= capacity');
const releaseIdx = switchFn.indexOf("capacity_used = capacity_used - 1 WHERE id = ? AND kind <> 'PROXY' AND capacity_used > 0");
assert.ok(takeIdx > 0 && releaseIdx > takeIdx,
  '必须先占新位再放旧位：反序会出现「旧位已放、新位没抢到」的空窗，名额白丢');
assert.ok(/r\.user_id = \? AND r\.id <> \?/.test(switchFn),
  '时间冲突查询须排除正在移动的这条报名，否则新旧时段一重叠就自己跟自己撞车，永远改不动');
assert.ok(switchFn.includes('session_switch_count = session_switch_count + 1'),
  '改期次数必须落库：不记次数，自助上限根本无从判断');
assert.ok(switchFn.includes('prev_session_id = ?'),
  '须记下原时段：会员说「我没改过」时，运营要能当场对上');
assert.ok(switchFn.includes('owner_user_id = ?') && switchFn.includes('revoked_at = ?'),
  '人挪走后旧时段里他设的回避规则要一并失效，与取消同口径');
assert.ok(reg62.includes("pub.post('/:id/switch-session'") && reg62.includes("admin.post('/:id/switch-session'"),
  '两端各要一个改时段入口，共用同一个服务端函数');
assert.ok(/switchRegistrationSession\([\s\S]{0,200}?admin: true, force: payload\.force,/.test(reg62),
  '后台入口须把 admin 与 force 一起传下去，否则 force 开关形同虚设');
assert.ok(!/switch-session[\s\S]{0,400}?IDEMPOTENCY_KEY_HEADER/.test(reg62),
  '改时段不该收幂等键：不涉及钱，重复提交必然撞「已经在该时段」被拒，天然幂等');

// 迁移：三个新列 + 允许回滚
const mig62 = read('apps/server/src/migrations/032_registration_session_switch.sql');
for (const col of ['session_switch_count', 'prev_session_id', 'session_switched_at']) {
  assert.ok(mig62.includes(col), `迁移 032 须加列 ${col}`);
}
assert.ok(!/prev_session_id[\s\S]{0,200}?FOREIGN KEY/i.test(mig62),
  'prev_session_id 刻意不加外键：时段被运营删掉时，不能让历史改期记录把删除挡住');

// 契约层：错误码、常量、schema、DTO
const err62 = read('packages/shared/src/errors.ts');
assert.ok(err62.includes('SESSION_SWITCH_CROSS_EVENT: 4026') && err62.includes('SESSION_SWITCH_NOT_ALLOWED: 4027')
  && err62.includes('SESSION_SWITCH_LIMIT: 4028'), '改时段三个错误码须从 4026 起（4004/4009 已退役留空）');
const sch62 = read('packages/shared/src/schemas/event.ts');
assert.ok(sch62.includes('export const sessionSwitchSchema = z') && !/sessionSwitchSchema = z[\s\S]{0,120}?eventId/.test(sch62),
  '自助改期 schema 刻意不收 eventId：目标时段必须属于原场次，由服务端从报名记录取 event_id 比对');
assert.ok(sch62.includes('export const adminSessionSwitchSchema = z') && sch62.includes('reason: reasonSchema'),
  '后台改期须必填原因，事后要能查到为什么挪');
const dom62 = read('packages/shared/src/types/domain.ts');
assert.ok(dom62.includes('SessionSwitchOptionDto') && dom62.includes('canSwitch: boolean') && dom62.includes('reason: string | null'),
  '候选时段须由服务端给 canSwitch 与中文 reason，前端不自算（名额/回避/冲突/次数都在服务端）');
assert.ok(dom62.includes('remainingSwitches: number | null'),
  '剩余次数须为 null 表示后台不限次，写死 0 会让后台显示「已用完」');

// 两端 UI：入口按钮 + 复用同一份候选接口
const web62 = read('apps/web/src/views/MyRegistrationsView.vue');
assert.ok(web62.includes('改时间段') && web62.includes('api.registrations.switchSession('),
  '用户端须有改时段入口并真的调接口');
assert.ok(web62.includes('费用不变，无需重新付款'),
  '用户端须说明费用不变：否则会员以为又要付一次钱，还是宁可取消重报');
const admin62 = read('apps/admin/src/views/RegistrationsView.vue');
assert.ok(admin62.includes('改时段') && admin62.includes('api.admin.registrations.switchSession('),
  '管理端须有改时段入口并真的调接口');
assert.ok(admin62.includes('容量与状态仍会拦截'),
  '后台 force 开关须写明边界：运营要知道它不是万能放行');


/* ---------- 第 63 组：登录页「记住账号密码」 ---------- */
const mkStore63 = () => {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
};
const now63 = () => 1_700_000_000_000;

const store63 = mkStore63();
assert.equal(
  S.saveRememberedLogin({ wechatId: 'catpaw01', password: 'pass1234' }, { store: store63, now: now63 }),
  true,
  '记住账号密码须写入成功',
);
const back63 = S.readRememberedLogin({ store: store63, now: now63 });
assert.equal(back63?.wechatId, 'catpaw01', '下次进登录页须能读回账号');
assert.equal(back63?.password, 'pass1234', '勾了「账号密码」就要连密码一起填，只填账号等于没做到「不用重新输入」');
assert.equal(back63?.savedAt, now63(), '写入时间戳供过期判断，不能用「最后一次登录时间」');

// 过期：半年后自动失效，并且顺手删掉，不让过期数据一直躺在本地
const afterTtl = () => now63() + (S.REMEMBERED_LOGIN_TTL_DAYS + 1) * 24 * 3600 * 1000;
assert.equal(S.readRememberedLogin({ store: store63, now: afterTtl }), null, '超过有效期须当作没记住');
assert.equal(store63.map.size, 0, '过期数据须顺手删除，而不是每次进登录页都读一遍无效数据');

// 损坏数据 / 手改字段：localStorage 用户可编辑，坏数据要当「没记住」而不是白屏
const broken63 = mkStore63();
broken63.setItem(S.REMEMBERED_LOGIN_KEY, '{not json');
assert.equal(S.readRememberedLogin({ store: broken63 }), null, '坏 JSON 须被吞掉');
assert.equal(broken63.map.size, 0, '解析失败的记录也要清掉');
const tampered63 = mkStore63();
tampered63.setItem(S.REMEMBERED_LOGIN_KEY, JSON.stringify({ password: 'x', savedAt: Date.now() }));
assert.equal(S.readRememberedLogin({ store: tampered63 }), null, '缺微信号的记录不合 schema，须当没记住');

// 时钟回拨：savedAt 在未来时不可信，否则把有效期无限拉长
const future63 = mkStore63();
future63.setItem(S.REMEMBERED_LOGIN_KEY, JSON.stringify({ wechatId: 'a', password: 'b', savedAt: 2_000_000_000_000 }));
assert.equal(S.readRememberedLogin({ store: future63, now: () => 1_000_000_000_000 }), null,
  '系统时间被改早时须按过期处理，不能反过来延长记住的有效期');

// 存储被禁用（隐私模式）：读不到当没记住、写不下返回 false，登录本身不能因此中断
const throwing63 = {
  getItem() { throw new Error('SecurityError'); },
  setItem() { throw new Error('QuotaExceededError'); },
  removeItem() { throw new Error('SecurityError'); },
};
assert.equal(S.readRememberedLogin({ store: throwing63 }), null, '隐私模式读失败要降级成「没记住」');
assert.equal(S.saveRememberedLogin({ wechatId: 'a', password: 'b' }, { store: throwing63 }), false,
  '存不下要返回 false：不能让用户因为存不了密码而登不进去');
S.clearRememberedLogin(throwing63); // 不抛即可

// 只记账号不记密码也是合法状态（部分用户不愿意存密码）
const accountOnly63 = mkStore63();
S.saveRememberedLogin({ wechatId: 'catpaw02', password: '' }, { store: accountOnly63, now: now63 });
assert.equal(S.readRememberedLogin({ store: accountOnly63, now: now63 })?.password, '', '密码允许为空串');
S.clearRememberedLogin(accountOnly63);
assert.equal(S.readRememberedLogin({ store: accountOnly63, now: now63 }), null, '取消勾选须立刻抹掉');

// Node 里没有 localStorage：适配器要返回 null 而不是抛错
assert.equal(typeof S.localStorageAvailable(), 'boolean');
assert.equal(S.browserRememberStore(), null, '无 localStorage 环境须返回 null 供 UI 置灰勾选框');

const cred63 = read('packages/shared/src/session/credential.ts');
assert.ok(!cred63.includes('document.cookie'),
  '记住账号密码只存用户自己的登录信息，不能去读写 Cookie（会话凭证走 HttpOnly，JS 本来就拿不到）');
assert.ok(cred63.includes("REMEMBERED_LOGIN_KEY = 'photo_remembered_login_v1'"),
  '存储键名带版本号：将来格式变了旧数据自然失效，而不是炸在读端');
assert.ok(read('packages/shared/src/session/index.ts').includes("export * from './credential'"),
  'shared/session 子路径须导出凭证记忆模块，两端才能共用一套规则');

const webLogin63 = read('apps/web/src/views/LoginView.vue');
const adminLogin63 = read('apps/admin/src/views/LoginView.vue');
for (const [name63, src63] of [['前台', webLogin63], ['后台', adminLogin63]]) {
  assert.ok(src63.includes('记住账号密码'), `${name63}登录页须有「记住账号密码」勾选`);
  assert.ok(src63.includes('readRememberedLogin') && src63.includes('saveRememberedLogin')
    && src63.includes('clearRememberedLogin'),
    `${name63}: 读/写/清三个动作都要接上，否则会出现「关了勾选密码还在」的中间态`);
  assert.ok(src63.includes('persistRemembered'),
    `${name63}: 登录成功要按勾选状态补落一次，否则勾选后才输入的密码记不住`);
  assert.ok(src63.includes('仅限私人设备'),
    `${name63}: 须写明勾选只适合私人设备，公共电脑勾了等于泄露密码`);
  assert.ok(!src63.includes('localStorage.setItem('),
    `${name63}: 页面不要直接碰 localStorage，存储细节留在 shared 里统一处理`);
}
assert.ok(webLogin63.indexOf('await api.auth.login') < webLogin63.indexOf('persistRemembered();'),
  '前台须在登录成功后再落一次记住的凭据');
const rolesIdx63 = adminLogin63.indexOf('if (!caps.backendRoles.length)');
assert.ok(rolesIdx63 > 0 && adminLogin63.indexOf('persistRemembered();') > rolesIdx63,
  '后台要等角色校验通过才记住：非后台账号记住了下次也是白填一次');
assert.ok(webLogin63.includes("mode === 'login'"),
  '前台记住勾选只在登录模式出现：注册时填的是新密码，记住了下次会拿它去登录');

assert.ok(read('apps/web/src/views/ChangePasswordView.vue').includes('clearRememberedLogin'),
  '改密成功后须清掉记住的旧密码，否则下次登录必然失败一次还多记一次失败次数');
const settings63 = read('apps/web/src/views/SettingsView.vue');
assert.ok(settings63.includes('clearRememberedLogin'), '注销账号后须清掉记住的凭据（账号已经不存在了）');
const logoutBody63 = settings63.match(/async function logout\(\)[^{]*\{([\s\S]*?)\n\}/)?.[1] ?? '';
assert.ok(logoutBody63.length > 0, '退出登录函数须可定位');
assert.ok(!logoutBody63.includes('clearRememberedLogin'),
  '退出登录刻意不清记住的账号密码：勾了就是为了下次不用重输，退出一次就抹掉等于把功能废掉');

/* ---------- 第 64 组：场次「展示状态」按时间推导 ---------- */
// 背景：events.status 是手工字段，发布之后没有任何代码推进它，于是过了开演日
// 后台还挂着「报名中」。修法是展示层推导，不动库、不动手写状态。
const dispBase = {
  status: 'REGISTRATION_OPEN',
  registrationCloseAt: '2026-11-20T00:00:00.000Z',
  startAt: '2026-11-21T10:00:00.000Z',
  endAt: '2026-11-21T18:00:00.000Z',
};
const at64 = (iso) => new Date(iso);
const disp64 = (over = {}, now = '2026-11-19T00:00:00.000Z') =>
  S.displayEventStatusOf({ ...dispBase, ...over }, at64(now));

// 报名截止前：能报就是报名中
assert.equal(disp64({}, '2026-11-19T00:00:00.000Z'), 'REGISTRATION_OPEN', '未到报名截止须是报名中');
// 过了报名截止但还没开演：报名截止
assert.equal(disp64({}, '2026-11-20T12:00:00.000Z'), 'REGISTRATION_CLOSED', '过了报名截止须显示报名截止');
// 开演之后、结束之前：进行中
assert.equal(disp64({}, '2026-11-21T12:00:00.000Z'), 'ONGOING', '开演未结束须显示进行中');
// 结束之后：已结束（用户报的 bug 就是这一档没生效）
assert.equal(disp64({}, '2026-11-22T00:00:00.000Z'), 'FINISHED', '过了结束时间须显示已结束');
// 边界：正好等于 endAt 算结束，正好等于 startAt 算进行中（与后端 SQL 的 <= / > 严格对齐）
assert.equal(disp64({}, '2026-11-21T18:00:00.000Z'), 'FINISHED', '时刻相等按已结束，与 SQL end_at <= now 一致');
assert.equal(disp64({}, '2026-11-21T10:00:00.000Z'), 'ONGOING', '时刻相等按进行中，与 SQL start_at <= now 一致');
// 人的意志优先：草稿与已取消不被时间改写
assert.equal(disp64({ status: 'DRAFT' }, '2027-01-01T00:00:00.000Z'), 'DRAFT', '草稿即便过了日期也还是草稿');
assert.equal(disp64({ status: 'CANCELLED' }, '2027-01-01T00:00:00.000Z'), 'CANCELLED', '已取消不能被时间改回已结束');
// PUBLISHED 是「恢复取消」时的中间态，时间到了要归到真实阶段，不能停在「已发布」
assert.equal(disp64({ status: 'PUBLISHED' }, '2026-11-19T00:00:00.000Z'), 'REGISTRATION_OPEN',
  '已发布未截止须归入报名中，否则后台会出现「已发布」却在收人的场次');

const policy64 = read('apps/server/src/domain/policy.ts');
assert.ok(policy64.includes('export function displayEventStatusOf'), '推导函数放在 policy 层，供 DTO 与 verify 共用');
assert.ok(read('packages/shared/src/types/domain.ts').includes('displayStatus: EventStatus'),
  'EventDto 须下发 displayStatus：前端不能自己按时间算一份，否则两端迟早漂移');
const dto64 = read('apps/server/src/domain/dto.ts');
assert.ok(dto64.includes('displayEventStatusOf'), 'DTO 出口须填充 displayStatus（唯一脱敏与派生出口）');
const events64 = read('apps/server/src/modules/events.module.ts');
assert.ok(events64.includes('function displayStatusClause'), '后台列表筛选须把推导翻译成 SQL，否则筛「已结束」永远查不到');
assert.ok(events64.includes("const live = \"status NOT IN ('DRAFT','CANCELLED')\""),
  '筛选须排除草稿与已取消，否则未发布的草稿会被算成已结束');
assert.ok(events64.includes('paginatedOf([], 0, page, pageSize)'),
  '筛不可能出现的状态（如已发布）要返回空页，不能退化成不过滤');
const eventsView64 = read('apps/admin/src/views/EventsView.vue');
assert.ok(!eventsView64.includes('metaOf(EVENT_STATUS, e.status)'),
  '后台徽章不能再读手工 status，否则过了日期仍显示报名中');
assert.ok(eventsView64.includes('metaOf(EVENT_STATUS, e.displayStatus)'), '后台徽章改读 displayStatus');
// 手动录入 / 回避名单的场次下拉：只修列表徽章是不够的，这两个下拉照样会把办完的场次排在最前面
const adminRegs64 = read('apps/admin/src/views/RegistrationsView.vue');
assert.ok(!adminRegs64.includes('metaOf(EVENT_STATUS, e.status)'),
  '手动录入与回避名单的场次下拉也要读 displayStatus，否则选项里一堆「报名中」的过去场次');
assert.ok(adminRegs64.includes('e.displayStatus !== \'FINISHED\''),
  '已结束的场次不该再能选：后台会接受草稿以外的场次，但它的时段全结束了，选完才发现下拉是空的');
const dash64 = read('apps/admin/src/views/DashboardView.vue');
assert.ok(!dash64.includes('metaOf(EVENT_STATUS, u.event.status)'),
  '概览「近期场次」的状态徽章同样要读 displayStatus');
assert.ok(dash64.includes("e.displayStatus !== 'FINISHED'"),
  '「近期场次」须按 displayStatus 排除已结束，否则办完的场次会一直留在首页');
assert.ok(read('apps/admin/src/views/DashboardView.vue').includes("e.displayStatus === 'REGISTRATION_OPEN'"),
  '驾驶舱「N 个报名中」须按推导状态计数，否则报一个永远为 0 或虚高的数');

// ---------------- 65. 驾驶舱容量口径与下拉瘦身 ----------------
/*
 * 两个都是「统计口径」问题，不是算法问题：
 * 1) 代拍时段（kind='PROXY'）的 capacity 是占位值（通常等于全场人数），把它加进容量汇总，
 *    一场 12 人 + 代拍 12 会被算成 24 人——用户看到的就是「已报 8 / 24 人」。
 * 2) 场次下拉把已结束的场次全列出来置灰，场次越攒越多，滚很久才能找到在办的那几个。
 */
const cockpit65 = read('apps/admin/src/views/CockpitView.vue');
assert.ok(cockpit65.includes('const normalSessionsOf = (e: EventDto) => e.sessions.filter((s) => s.kind !== \'PROXY\')'),
  '驾驶舱须有统一的「只取常规时段」入口，否则容量口径会在四个统计点各写一遍、迟早漂移');
assert.ok(!/\.sessions\.reduce\(\(s, x\) => s \+ x\.capacity/.test(cockpit65),
  '满员率与上座率不能再直接 reduce 全部时段（含代拍），代拍容量是占位值会翻倍');
assert.ok(!/e\.sessions\.filter\(\(x\) => x\.capacityUsed >= x\.capacity\)\.length/.test(cockpit65),
  '「已满时段」数同样要排除代拍，代拍下单不代表时段坐满');
assert.ok((cockpit65.match(/normalSessionsOf\(e\)/g) ?? []).length >= 4,
  'fillRows / occupancy / fullSessions 三处统计都要走 normalSessionsOf');

const adminRegs65 = read('apps/admin/src/views/RegistrationsView.vue');
assert.ok(adminRegs65.includes('const manualEventOptions = computed('),
  '场次下拉须另给一份「已结束的不列出」的数据源，不能只靠 disabled 置灰');
assert.ok(/manualEventOptions = computed\(\(\) => manualEvents\.value\.filter\(\(e\) => e\.displayStatus !== 'FINISHED'\)\)/.test(adminRegs65),
  'manualEventOptions 须过滤 FINISHED：场次只增不减，全列出来会越滚越长');
assert.ok((adminRegs65.match(/v-for="e in manualEventOptions"/g) ?? []).length === 2,
  '手动录入与时段回避名单两个下拉都要用 manualEventOptions，漏一个就会一个能选一个不能');
assert.ok(!adminRegs65.includes('v-for="e in manualEvents" :key="e.id"'),
  '下拉不能还绑全量 manualEvents，否则已结束的场次仍在列表里');
// 草稿与已取消仍要列出并置灰：它们还可能被发布，运营需要看到它们存在
assert.ok(adminRegs65.includes("e.displayStatus !== 'DRAFT' && e.displayStatus !== 'CANCELLED'"),
  '草稿与已取消要保留在列表中（置灰），不能一起滤掉');

const dash65 = read('apps/admin/src/views/DashboardView.vue');
assert.ok(dash65.includes("s.kind !== 'PROXY'"),
  '「近期场次」要排除代拍时段：代拍不是真的到店时段，列进去会显示成「代拍 · 余 12 位」误导排班');

// ---------------- 66. 后台列表图片可放大 ----------------
/*
 * 用户报「模特管理和场景管理都没办法看到大图」。根因不是图挂了，是列表里只放了
 * 36px 的 <img> 缩略图，运营核对长相 / 场景布置 / 海报封面时只能绕进编辑弹窗。
 * 修法是抽一个 ImageThumb，用 el-image 自带的预览层（preview-src-list + preview-teleported），
 * 不再自己写灯箱；preview-teleported 是必需的——缩略图大量出现在 el-dialog 里，
 * 不 teleport 预览层会被弹窗的 overflow 裁掉。
 */
const thumb66 = read('apps/admin/src/components/ImageThumb.vue');
assert.ok(thumb66.includes(':preview-src-list="urls"'),
  '缩略图须能点开预览，否则 36px 的方块只够判断「有没有图」');
assert.ok(thumb66.includes('preview-teleported'),
  '预览层必须 teleport 到 body：缩略图常出现在弹窗内，不 teleport 会被弹窗 overflow 裁掉');
assert.ok(thumb66.includes(':initial-index="index"'),
  '打开预览要停在点的这张，而不是永远从第一张开始翻');
assert.ok(thumb66.includes('cursor-zoom-in'), '缩略图须有可放大的光标提示，否则没人知道能点');
assert.ok(thumb66.includes('#error') && thumb66.includes('fallback'),
  '加载失败要有占位，不能让破图撑坏表格行高');
assert.ok(!/<img /.test(thumb66), '缩略图走 el-image 即可，不要再手写 <img>');

const scenes66 = read('apps/admin/src/views/ScenesView.vue');
assert.ok(scenes66.includes("import ImageThumb from '../components/ImageThumb.vue'"),
  '场景管理须接入缩略图组件');
assert.ok(scenes66.includes('<ImageThumb') && scenes66.includes(':urls="row.photoUrls as string[]"'),
  '场景照片列要能点开看大图（用户明确报了「场景管理没办法看到大图」）');
assert.ok(!/class="h-9 w-9 rounded object-cover ring-1 ring-slate-200"/.test(scenes66),
  '场景列表不能再留纯 <img> 缩略图，否则点了没反应');

const models66 = read('apps/admin/src/views/ModelsView.vue');
assert.ok(models66.includes("import ImageThumb from '../components/ImageThumb.vue'"),
  '模特管理须接入缩略图组件');
assert.ok(models66.includes("{ key: 'photos', label: '照片'"),
  '模特列表要单独有「照片」列：过去只能在编辑弹窗里看到照片，列表里完全看不到');
assert.ok(models66.includes('<ImageThumb :urls="row.photoUrls as string[]"'),
  '模特照片要能点开看大图（用户明确报了「模特管理没办法看到大图」）');

// 上传组件里的已上传缩略图同理：传完想核对一下原图，过去只能删了重传
const uploader66 = read('apps/admin/src/components/ImageUploader.vue');
assert.ok(uploader66.includes(':preview-src-list="images()"'),
  '已上传图片也要能点开看大图，否则传完没法核对');
assert.ok(uploader66.includes('preview-teleported'),
  '上传组件的预览层同样要 teleport（它几乎总在弹窗里）');
assert.ok(!/<img :src="url" alt="" class="h-full w-full object-cover" \/>/.test(uploader66),
  '上传列表不能再留纯 <img>，否则点图没反应');

/* ============================================================================
 * 第 67 组：KOL 商务分区（独立工作台 + 真金白银的算钱规则）
 *
 * 这个分区与摄影会业务完全独立，但「独立」不等于「可以随便写」：
 * 金额是要付给真人的钱，算错一分都会被达人当场指出来，所以算钱逻辑单独成组验证。
 * ========================================================================== */

// ---- 67.1 分成计算：三条不变量 ----
{
  const split = S.splitCommission(12345, 3000); // 123.45 元，抽 30%
  assert.equal(split.commissionCent, 3704, '12345 的 30% 四舍五入应为 3704 分');
  assert.equal(split.netCent, 8641, '净额必须是 12345 - 3704，不能再用 (1-30%) 乘一次');
  assert.equal(
    split.commissionCent + split.netCent,
    split.grossCent,
    '抽成 + 净额必须恒等于总额：这是对账时最先被查的一条',
  );

  // 逐单求和 ≠ 对总额重算比例：两单比例不同时后者必错
  const a = S.splitCommission(1000, 3000); // 300 / 700
  const b = S.splitCommission(1000, 5000); // 500 / 500
  const sum = S.sumSplits([a, b]);
  assert.equal(sum.grossCent, 2000, '汇总总额应为逐单相加');
  assert.equal(sum.commissionCent, 800, '汇总抽成应为逐单相加（300+500），不是 2000*40%');
  assert.equal(sum.netCent, 1200, '汇总净额应为逐单相加（700+500）');
  const naive = S.splitCommission(2000, 4000);
  assert.equal(naive.netCent, sum.netCent, '本例两者恰好一致，但只要有一单取整不同就会分叉');

  // 不抽成是合法配置，不能被当成「没填」
  const zero = S.splitCommission(999, 0);
  assert.equal(zero.commissionCent, 0, '0% 抽成应得出 0');
  assert.equal(zero.netCent, 999, '0% 抽成时净额等于总额');
  assert.equal(S.splitCommission(0, 5000).netCent, 0, '0 元单不报错');

  // 比例格式化与解析（界面按百分比填，落库存万分比）
  assert.equal(S.commissionPercentText(3000), '30%');
  assert.equal(S.commissionPercentText(2550), '25.5%');
  assert.equal(S.commissionPercentText(null), '未设置', 'null 表示未设置，与 0 是两回事');
  assert.equal(S.commissionPercentText(0), '0%');
  assert.equal(S.parseCommissionPercent('30'), 3000);
  assert.equal(S.parseCommissionPercent('25.5'), 2550);
  assert.equal(S.parseCommissionPercent('0'), 0, '0 是合法输入');
  assert.equal(S.parseCommissionPercent('101'), null, '超过 100% 应判非法');
  assert.equal(S.parseCommissionPercent('abc'), null);
  assert.equal(S.parseCommissionPercent(''), null, '空串应返回 null 而不是 0');

  // 单号格式：排序友好、可读
  assert.equal(S.kolOrderNo(2026, 1), 'KOL-2026-0001');
  assert.equal(S.kolOrderNo(2026, 1234), 'KOL-2026-1234');
  assert.equal(S.kolSettleNo(2026, 11, 3), 'JS-2026-11-K003', '结算批次号要能一眼看出是哪个月的第几批');
  assert.equal(S.kolSettleNo(2026, 1, 12), 'JS-2026-01-K012');
}

// ---- 67.2 能力点：KOL运营只管 KOL，运营不碰结算与敏感信息 ----
{
  const kolCaps = new Set(S.BACKEND_ROLE_CAPABILITIES.KOL_OPERATOR);
  assert.ok(kolCaps.has('admin:kol:read'), 'KOL运营须能看');
  assert.ok(kolCaps.has('admin:kol:write'), 'KOL运营须能录单');
  assert.ok(!kolCaps.has('admin:kol:settle'), 'KOL运营不得确认结算：钱只给管理员');
  assert.ok(!kolCaps.has('admin:kol:sensitive'), 'KOL运营不得看银行卡与税票');
  for (const cap of ['admin:event:write', 'admin:registration:write', 'admin:refund:review', 'admin:audit:read']) {
    assert.ok(!kolCaps.has(cap), `KOL运营不应具备摄影会能力 ${cap}（否则会落在两个工作台）`);
  }

  const opCaps = new Set(S.BACKEND_ROLE_CAPABILITIES.OPERATOR);
  assert.ok(opCaps.has('admin:kol:read') && opCaps.has('admin:kol:write'), '运营也要能录 KOL 单');
  assert.ok(!opCaps.has('admin:kol:settle'), '运营不得确认结算');
  assert.ok(!opCaps.has('admin:kol:sensitive'), '运营不得看敏感信息');

  const adminCaps67 = new Set(S.BACKEND_ROLE_CAPABILITIES.ADMIN);
  for (const cap of ['admin:kol:read', 'admin:kol:write', 'admin:kol:settle', 'admin:kol:sensitive']) {
    assert.ok(adminCaps67.has(cap), `管理员应具备 ${cap}`);
  }
  assert.ok(S.ASSIGNABLE_BACKEND_ROLES.includes('KOL_OPERATOR'), 'KOL运营须可在后台授予');
  assert.ok(S.BACKEND_ROLE_META.KOL_OPERATOR.label === 'KOL运营', 'KOL运营须有中文名');
}

// ---- 67.3 审计动作：八个 KOL 动作都登记了中文标签（上面的通用断言已覆盖，这里点名） ----
{
  for (const action of [
    'KOL_BRAND_UPSERT', 'KOL_BRAND_DELETE', 'KOL_PROFILE_UPSERT', 'KOL_PROFILE_DELETE',
    'KOL_ORDER_UPSERT', 'KOL_ORDER_STATUS_CHANGE', 'KOL_SETTLEMENT_CREATE', 'KOL_SETTLEMENT_STATUS_CHANGE',
  ]) {
    assert.ok(S.AUDIT_ACTIONS.includes(action), `审计动作枚举须包含 ${action}`);
  }
  // 「已打款」在结算语境里不能和余额流水的「已收款」共用同一个 key
  assert.equal(S.KOL_SETTLEMENT_STATUS_LABELS.PAID, '已打款', '结算的 PAID 是「已打款」');
  assert.equal(S.STATUS_LABELS.PAID, '已收款', '余额流水的 PAID 仍是「已收款」');
  assert.ok(S.KOL_ORDER_TYPE_LABELS.EXCHANGE === '置换' && S.KOL_ORDER_TYPE_LABELS.PAID === '付费',
    '商单类型里 PAID 是「付费」，与上面两处又不同义，必须单独一张表');
}

// ---- 67.4 服务端：算钱只在建单时发生，批次汇总逐单求和，已结算靠查询不靠存列 ----
{
  const kolSrc = read('apps/server/src/modules/kol.module.ts');
  assert.ok(kolSrc.includes('splitCommission'), '服务端必须复用 shared 的分成算法，不能各自实现一份');
  assert.ok(!/commission_amount_cent\s*\*\s*/.test(kolSrc), '不得再用「抽成额乘以比例」这类二次换算');
  assert.ok(kolSrc.includes('sumSplits('), '结算批次汇总必须用 sumSplits 逐单相加');

  // 「是否已结算」是算出来的：批次作废后商单自动回到可结算
  assert.ok(kolSrc.includes('NOT_SETTLED_SQL'), '须有统一的「未结算」口径');
  assert.ok(kolSrc.includes("s.status <> 'VOID'"), '只有非作废批次才算占用商单，作废后要能重新结算');

  // 批次生成必须在一个事务里锁单：两个人同时点「生成」不能把同一张单算进两个批次
  assert.ok(kolSrc.includes('withTransaction'), '结算批次生成须走事务');
  assert.ok(kolSrc.includes('FOR UPDATE'), '捞单须加行锁');
  assert.ok(kolSrc.includes("requireCapabilities('admin:kol:settle')"), '结算接口须单独判 settle 能力');
  assert.ok(kolSrc.includes("requireCapabilities('admin:kol:write')"), '写接口须判 write 能力');

  // 敏感字段服务端就要挡住，不能只靠前端不显示
  const dtoSrc = read('apps/server/src/domain/dto.ts');
  assert.ok(dtoSrc.includes('includeSensitive'), '脱敏必须在服务端 DTO 层完成');
  assert.ok(dtoSrc.includes('kolProfileDtoOf'), '须有 KOL 档案 DTO 映射');

  // 归属不可改：换人换品牌应取消重开，否则历史结算对不上
  const schemasSrc = read('packages/shared/src/schemas/kol.ts');
  assert.ok(schemasSrc.includes('.omit({ kolId: true, brandId: true })'),
    '商单更新 schema 必须把归属字段摘掉');
  assert.ok(schemasSrc.includes("z.enum(['true', 'false'])"),
    '布尔查询参数不能用 z.coerce.boolean：它会把 "false" 也转成 true');
}

// ---- 67.5 迁移：五张表、软引用不加外键、金额快照列齐全 ----
{
  const m33 = read('apps/server/src/migrations/033_kol_module.sql');
  for (const t of ['kol_brands', 'kol_profiles', 'kol_orders', 'kol_settlements', 'kol_settlement_orders']) {
    assert.ok(m33.includes(`CREATE TABLE IF NOT EXISTS ${t}`), `迁移 033 须建 ${t}`);
  }
  assert.ok(m33.includes('kol_nickname_snapshot') && m33.includes('brand_name_snapshot'),
    '商单须存昵称与品牌名快照：改名不追溯历史单');
  assert.ok(m33.includes('uk_kol_settle_order'), '批次明细须唯一键，防止同一张单进两次');
  assert.ok(m33.includes('default_commission_bps'), '档案须有默认分成比例');
  assert.ok(!/REFERENCES\s+model_profiles/i.test(m33), 'model_id 是软引用，不加外键');

  const m34 = read('apps/server/src/migrations/034_kol_operator_role.sql');
  assert.ok(m34.includes("'KOL_OPERATOR'"), '迁移 034 须把新角色写进 ENUM');
}

// ---- 67.6 工作台：两边权限才显示切换器，单边直接落地 ----
{
  const ws = read('apps/admin/src/utils/workspace.ts');
  assert.ok(ws.includes('export function landingOf'), '须有落地页计算');
  assert.ok(ws.includes('export function shouldShowSwitcher'), '须有切换器显隐判断');
  assert.ok(ws.includes('workspacesOf(can).length > 1'),
    '只有两边都有权限才显示切换器（用户明确要求单边账号不显示）');
  assert.ok(ws.includes("home: '/kol'"), 'KOL 工作台的落地页是 /kol');

  const routerSrc = read('apps/admin/src/router/index.ts');
  assert.ok(routerSrc.includes('workspace: WorkspaceKey'), '菜单项须带工作台归属');
  assert.ok(routerSrc.includes("{ to: '/kol', label: '商务概览'"), '须有 KOL 商务菜单');
  assert.ok(routerSrc.includes('landingOf((c) => session.can(c))'), '路由守卫须拦截串台');
  assert.ok(routerSrc.includes("path: 'kol/settlements'"), '须有结算管理路由');

  const layoutSrc = read('apps/admin/src/layouts/AdminLayout.vue');
  assert.ok(layoutSrc.includes('v-if="showSwitcher"'), '侧栏切换器须按权限显隐');
  assert.ok(layoutSrc.includes('m.workspace === currentWorkspace.value'),
    '侧栏只能渲染当前工作台的菜单，否则两个分区的入口会混在一起');

  const loginSrc67 = read('apps/admin/src/views/LoginView.vue');
  assert.ok(loginSrc67.includes('landingOf('), '登录后须按权限决定落地页（用户明确要求）');
  assert.ok(loginSrc67.includes("target === '/' ? landing : target"),
    '带 redirect 的重返优先用 redirect，其余按权限落地');

  // 五个页面都得存在，且用真金白银的金额格式（不是积分）
  for (const [file, needle] of [
    ['apps/admin/src/views/kol/KolOverviewView.vue', 'monthGrossCent'],
    ['apps/admin/src/views/kol/KolOrdersView.vue', 'preview'],
    ['apps/admin/src/views/kol/KolBrandsView.vue', 'contacts'],
    ['apps/admin/src/views/kol/KolProfilesView.vue', 'modelOptions'],
    ['apps/admin/src/views/kol/KolSettlementsView.vue', 'previewSummary'],
  ]) {
    assert.ok(read(file).includes(needle), `${file}: 页面内容缺失（${needle}）`);
  }
  const moneySrc = read('apps/admin/src/utils/money.ts');
  assert.ok(moneySrc.includes("'zh-CN'"), '金额格式须用中文千分位');
  // 先剥掉注释再查：这个文件顶部的「为什么不用 points()」说明本身就包含那几个字
  const moneyCode = moneySrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/\bpoints\s*\(/.test(moneyCode), 'KOL 金额是真金白银，绝不能复用积分格式化');
  for (const f of ['apps/admin/src/views/kol/KolOrdersView.vue', 'apps/admin/src/views/kol/KolSettlementsView.vue']) {
    assert.ok(read(f).includes("from '../../utils/money'"), `${f}: 须用 money() 显示金额`);
  }
}


/* ==================================================================
 * 第 68 组：KOL P2（概览图表 / 发布链接 / 结算凭证 / Excel 导入 / CSV 导出）
 * ================================================================== */
{
  // 68.1 纯函数：金额解析不能走浮点乘法
  assert.equal(S.parseYuanToCent('19.99'), 1999, '19.99 元应为 1999 分（浮点乘法会得到 1998.9999…）');
  assert.equal(S.parseYuanToCent('1,234.56'), 123456, '带千分位逗号也要能解析');
  assert.equal(S.parseYuanToCent('¥ 12.3'), 1230, '带 ¥ 与空格、一位小数要补齐');
  assert.equal(S.parseYuanToCent(''), null, '空串不是 0，是「没填」');
  assert.equal(S.parseYuanToCent('abc'), null, '非法输入返回 null');
  assert.equal(S.parseKolOrderType('置换'), 'EXCHANGE', '中文别名要能映射到枚举');
  assert.equal(S.parseKolOrderType('费用+产品'), 'PAID_PRODUCT');
  assert.equal(S.parseKolOrderType('不存在的类型'), null);
  // 平台是封闭枚举：人填的永远是中文，库里只存代码，认不出必须报错而不是猜一个
  assert.equal(S.parsePlatform('小红书'), 'XIAOHONGSHU', '中文平台名要能认成代码');
  assert.equal(S.parsePlatform('XHS'), 'XIAOHONGSHU', '口语缩写也要认');
  assert.equal(S.parsePlatform('douyin'), 'DOUYIN', '代码大小写不敏感');
  assert.equal(S.parsePlatform('公众号'), null, '认不出的平台必须是 null，不能落到 OTHER');
  const plat68 = S.parsePlatforms('小红书、抖音, 微信 / B站');
  assert.deepEqual(plat68.codes, ['XIAOHONGSHU', 'DOUYIN', 'BILIBILI'], '能认的都要保留且去重');
  assert.deepEqual(plat68.unknown, ['微信'], '认不出的单独返回，交给调用方报错');
  assert.deepEqual(S.parsePlatforms('小红书，小红书').codes, ['XIAOHONGSHU'], '重复平台要去重');
  const months = S.kolMonthKeysBack(6);
  assert.equal(months.length, 6, '近 6 个月应返回 6 个键');
  assert.deepEqual([...months].sort(), months, '月份键必须升序，否则折线会连错');
  assert.match(months[5], /^\d{4}-\d{2}$/, '月份键格式须为 YYYY-MM');

  // 68.2 服务端：导入、链接、凭证、导出
  const kol68 = read('apps/server/src/modules/kol.module.ts');
  for (const needle of [
    "admin.get('/orders/import/template'",
    "admin.post('/orders/import/preview'",
    "admin.post('/orders/import/commit'",
    "admin.put('/orders/:id/links'",
    "admin.put('/settlements/:id/vouchers'",
    "admin.post('/exports'",
    'IMPORT_MAX_ROWS',
    'EXPORT_MAX_ROWS',
    '\\uFEFF',
    // 概览「本月」必须按接单日归月，与趋势图同口径；按创建时间会被月底补录改掉上月数字
    'COALESCE(accept_date, DATE(created_at + INTERVAL 8 HOUR)) >= ?',
  ]) {
    assert.ok(kol68.includes(needle), `kol.module.ts 缺少 ${needle}`);
  }
  // 导入路由必须排在 /orders/:id 之前，否则 import 会被当成商单 id 匹配走
  assert.ok(
    kol68.indexOf("admin.get('/orders/import/template'") < kol68.indexOf("admin.get('/orders/:id'"),
    '导入路由必须注册在 /orders/:id 之前',
  );
  // 链接保存必须整组替换（事务内先删后插），不能逐条 upsert 留下脏行
  assert.ok(kol68.includes('DELETE FROM kol_publish_links WHERE order_id = ?'),
    '保存发布链接须先清空旧链接');
  assert.ok(kol68.includes('KOL_SETTLEMENT_VOUCHER'), '上传凭证须留审计');

  // 68.3 迁移 035
  const mig68 = read('apps/server/src/migrations/035_kol_links_and_vouchers.sql');
  assert.ok(mig68.includes('CREATE TABLE IF NOT EXISTS kol_publish_links'), '迁移须建链接表');
  assert.ok(/ALTER TABLE kol_settlements[\s\S]{0,80}?ADD COLUMN voucher_urls JSON/.test(mig68),
    '结算表须加凭证列');
  assert.ok(mig68.includes('UNIQUE KEY uk_kol_link_order_platform')
    || mig68.includes('idx_kol_link_order'), '链接表须有查询索引');

  // 68.4 契约层：导出目标与 schema
  const schemasKol68 = read('packages/shared/src/schemas/kol.ts');
  assert.ok(schemasKol68.includes("KOL_EXPORT_TARGETS = ['kol_orders', 'kol_settlements']"),
    '导出目标须限定在这两张表');
  assert.ok(schemasKol68.includes('kolOrderLinksSchema'), '缺发布链接 schema');
  assert.ok(schemasKol68.includes('kolSettlementVouchersSchema'), '缺凭证 schema');
  // URL 必须限定协议，否则 `javascript:` 会被当成链接存进去再喂给 <a href>
  assert.ok(/kolOrderLinksSchema[\s\S]{0,400}?https\?/.test(schemasKol68),
    '发布链接必须校验 http(s) 协议');

  // 68.5 后台页面
  const overview68 = read('apps/admin/src/views/kol/KolOverviewView.vue');
  assert.ok(overview68.includes("import CkChart from '../../components/cockpit/CkChart.vue'"),
    '概览须复用驾驶舱的 CkChart，不要另引一份 echarts');
  assert.ok(overview68.includes('trendOption') && overview68.includes('typeOption'),
    '概览须有趋势与类型分布两个图表');
  assert.ok(overview68.includes('hasTrend'), '无数据时须给空态而不是画一个空坐标系');

  const orders68 = read('apps/admin/src/views/kol/KolOrdersView.vue');
  for (const needle of ['openLinks', 'saveLinks', 'previewImport', 'commitImport', 'exportCsv', 'downloadTemplate']) {
    assert.ok(orders68.includes(needle), `商单页缺少 ${needle}`);
  }
  assert.ok(orders68.includes('input.value = \'\''), '选过同一个文件再选须能再次触发 change');
  // 空行要丢掉：否则运营加了行又没填，提交会被 schema 拒掉
  assert.ok(orders68.includes("r.url.trim() !== ''"), '保存链接须丢弃空行');

  const settle68 = read('apps/admin/src/views/kol/KolSettlementsView.vue');
  assert.ok(settle68.includes('saveVouchers'), '结算详情须能保存凭证');
  assert.ok(settle68.includes('ImageUploader'), '凭证上传须复用图片上传组件');
  assert.ok(settle68.includes('exportCsv'), '结算页须有导出入口');

  // 68.6 平台代码必须是真实枚举值（否则 小红书 / XHS / xiaohongshu 三种写法会并存）
  // 68.7 契约层把平台收成封闭枚举
  const kolSchema68 = read('packages/shared/src/schemas/kol.ts');
  assert.ok(kolSchema68.includes('z.enum(KOL_PLATFORMS'), '商单与链接的平台须用 z.enum(KOL_PLATFORMS) 收口');
  // 达人社交账号的 platform 允许自由字符串（模特库带入的数据不一定是这几个平台），
  // 但「发布链接」的平台必须走枚举 —— 它要参与按平台统计
  assert.ok(!kolSchema68.includes("platform: z.string().trim().min(1, '请选择平台')"),
    '发布链接的平台不得仍用自由字符串');
}

// ---- 69) 模卡与海报尺寸：四种导出尺寸 / 横竖版 / 达人照片墙 ----
{
  // 69.1 尺寸表：竖版三种共用 1080×1620 版式，横版单独一套几何
  assert.equal(S.POSTER_SIZES.length, 4, '导出尺寸应有四档（竖 2:3 / 竖 4:5 / 方 1:1 / 横 16:9）');
  assert.deepEqual(S.POSTER_SIZES.map((s) => s.key),
    ['PORTRAIT', 'PORTRAIT_4_5', 'SQUARE', 'LANDSCAPE'],
    '尺寸顺序是下拉里的展示顺序，竖版在前横版在后');
  const landSize = S.posterSizeOf('LANDSCAPE');
  assert.equal(landSize.orientation, 'landscape');
  assert.equal(landSize.width, S.POSTER_LANDSCAPE_CANVAS.width, '横版尺寸必须与横版画布同口径');
  assert.equal(landSize.height, S.POSTER_LANDSCAPE_CANVAS.height,
    '横版尺寸必须与横版画布同口径');
  assert.equal(S.POSTER_SIZES.filter((s) => s.orientation === 'portrait').length, 3);
  // 未知 key 回落竖版而不是抛错：前端传来的老数据不该把导出整条路堵死
  assert.equal(S.posterSizeOf('NOPE').key, 'PORTRAIT', '未知尺寸回落竖版 2:3');
  assert.equal(S.posterSizeOf(null).key, 'PORTRAIT');
  assert.equal(S.posterSizeOf(undefined).key, 'PORTRAIT');

  const classic = S.posterPresetOf('classic');
  const firstBlock = classic.blocks[0];

  // 69.2 等比缩放：坐标按 x/y 各自比例缩，字号与描边按较小比例缩
  const half = S.scaledLayoutOf(classic, 540, 810);
  assert.equal(half.blocks.length, classic.blocks.length, '缩放不得丢区块');
  assert.equal(half.blocks[0].x, Math.round(firstBlock.x / 2));
  assert.equal(half.blocks[0].w, Math.round(firstBlock.w / 2));
  const squished = S.scaledLayoutOf(classic, 1080, 1080);
  assert.equal(squished.blocks[0].x, firstBlock.x, '方图宽度不变，x 不该缩');
  assert.equal(squished.blocks[0].y, Math.round(firstBlock.y * (1080 / 1620)));
  if (firstBlock.fontSize != null) {
    assert.equal(squished.blocks[0].fontSize,
      Math.max(10, Math.round(firstBlock.fontSize * (2 / 3))),
      '字号按较小的缩放比缩，方图里不该跟竖图一样大');
  }
  // 旋转角度是无量纲属性，缩放后必须原样保留（缩放的是位置不是姿态）
  assert.equal(half.blocks[0].rotation, firstBlock.rotation, '缩放不得改动旋转角度');
  assert.equal(half.blocks[0].fontWeight, firstBlock.fontWeight, '缩放不得改动字重');

  // 69.3 横版：所有区块落在 1920×1080 内，且文案/显隐继承竖版
  const land = S.landscapeLayoutOf(classic);
  assert.equal(land.blocks.length, classic.blocks.length, '横版不得丢区块');
  const overflowed = land.blocks
    .filter((b) => b.x < 0 || b.y < 0 || b.x + b.w > 1920 || b.y + b.h > 1080)
    .map((b) => b.id);
  assert.deepEqual(overflowed, [], '横版区块不得超出 1920×1080 画布');
  const landTitle = land.blocks.find((b) => b.type === 'title');
  const classicTitle = classic.blocks.find((b) => b.type === 'title');
  assert.ok(landTitle && classicTitle, '两套版式都必须有标题区块');
  assert.equal(landTitle.text, classicTitle.text, '横版只换几何，必须继承竖版文案');
  assert.equal(landTitle.visible, classicTitle.visible, '横版必须继承竖版的显隐状态');
  assert.equal(landTitle.color, classicTitle.color, '横版必须继承竖版的配色覆盖');
  // 自定义文字块没有固定槽位，要落在右下预留区而不是叠到图片上
  const landText = land.blocks.filter((b) => b.type === 'text');
  assert.ok(landText.every((b) => b.x >= 1360 && b.y >= 880),
    '自定义文字块在横版里要排进右侧预留区');

  // 69.4 渲染器：尺寸从 size 推出，不能再把 1080×1620 写死
  const poster64 = read('apps/admin/src/utils/poster.ts');
  assert.ok(poster64.includes('posterSizeOf(input.size)'), '渲染器须按 size 取画布尺寸');
  assert.ok(poster64.includes('landscapeLayoutOf('), '横版须换用横向版式');
  assert.ok(poster64.includes('scaledLayoutOf('), '竖版其它尺寸须等比缩放版式');
  assert.ok(!/canvas\.width = W;/.test(poster64), '不得再写死 canvas.width = W');
  assert.ok(!/canvas\.height = H;/.test(poster64), '不得再写死 canvas.height = H');
  assert.ok(/export \{ POSTER_SIZES \};/.test(poster64), '尺寸表要经 utils/poster 透出给页面');
  const events64 = read('apps/admin/src/views/EventsView.vue');
  assert.ok(events64.includes('POSTER_SIZES'), '场次页导出弹窗须提供尺寸选择');
  assert.ok(/posterSize\.value/.test(events64), '确认导出时须把选中的尺寸传下去');

  // 69.5 模卡：三套版式，纯前端合成（不经过服务端、不写审计）
  const comp64 = read('apps/admin/src/utils/compCard.ts');
  // 三个版式常量已上移到 shared（设计器与渲染器都要用），这里只要求页面侧仍从 utils 取到
  assert.ok(comp64.includes('COMP_CARD_PRESETS'), '模卡应有三种版式');
  assert.deepEqual([...S.COMP_CARD_PRESETS], ['CLASSIC', 'MAGAZINE', 'GRID'], '三种版式的定义在 shared');
  assert.ok(comp64.includes('export async function renderCompCard('), '模卡渲染函数');
  assert.ok(comp64.includes('export async function exportCompCard('), '模卡导出函数');
  assert.ok(comp64.includes('posterSizeOf('), '模卡尺寸要与海报共用同一张尺寸表');
  assert.ok(!/fetch\(/.test(comp64), '模卡在前端合成，不该请求服务端');
  const profiles64 = read('apps/admin/src/views/kol/KolProfilesView.vue');
  assert.ok(profiles64.includes('photoList'), '达人档案要能维护多张照片');
  assert.ok(profiles64.includes(':max="6"'), '达人照片最多 6 张');
  assert.ok(profiles64.includes('openComp('), '达人列表要有模卡入口');
  assert.ok(profiles64.includes('refreshCompPreview('), '模卡弹窗要有实时预览');
  assert.ok(profiles64.includes('downloadComp('), '模卡要能下载');

  // 69.6 照片随模特库带入：库里要有列、接口要读要写、带入要整组复制
  const kolModule64 = read('apps/server/src/modules/kol.module.ts');
  assert.ok(kolModule64.includes('photo_urls'), 'kol_profiles 须存多张照片');
  assert.ok(kolModule64.includes('mp.height_cm'), '档案要能带出身高三围供模卡使用');
  assert.ok(/photoUrls: photos/.test(kolModule64), '从模特库带入时要把模特照片整组复制');
  const kolDto64 = read('apps/server/src/domain/dto.ts');
  assert.ok(kolDto64.includes('photoUrls'), 'KolProfileDto 须下发 photoUrls');
  assert.ok(kolDto64.includes('measurements'), 'KolProfileDto 须下发三围');
  const mig64 = read('apps/server/src/migrations/036_kol_profile_photos.sql');
  assert.ok(/ALTER TABLE kol_profiles[\s\S]{0,80}?ADD COLUMN photo_urls JSON/.test(mig64),
    '迁移 036 须给 kol_profiles 加 photo_urls');
}

// ---- 70) 模卡模板：左右两栏 / 横版信息在左 / 自定义模板 / 品牌弹窗 ----
{
  // 70.1 模板 schema：默认值、边界、严格模式
  assert.deepEqual([...S.COMP_CARD_PRESETS], ['CLASSIC', 'MAGAZINE', 'GRID'], '模卡应有三种版式');
  assert.deepEqual([...S.COMP_CARD_SIDES], ['AUTO', 'LEFT', 'RIGHT', 'TOP', 'BOTTOM'],
    '图片位置要有 AUTO 与四向；AUTO 才能做到「竖版在上、横版在右」');
  const tpl70 = S.compCardTemplateSchema.parse({});
  assert.equal(tpl70.preset, 'CLASSIC', '默认版式');
  assert.equal(tpl70.photoRatio, 0.55, '默认图片占比');
  assert.equal(tpl70.photoSide, 'AUTO', '默认自动');
  assert.equal(tpl70.thumbCount, 3, '经典版默认叠三张缩略图');
  assert.equal(tpl70.background, null, '默认不覆盖底色，跟随版式自带色');
  assert.equal(S.compCardTemplateSchema.safeParse({ photoRatio: 0.95 }).success, false,
    '图片占比超过 72% 会把信息栏挤没，要拦住');
  assert.equal(S.compCardTemplateSchema.safeParse({ photoRatio: 0.1 }).success, false,
    '图片占比太小图就看不清，要拦住');
  assert.equal(S.compCardTemplateSchema.safeParse({ background: 'blue' }).success, false,
    '颜色只收 #RRGGBB，不然 canvas 会静默画成黑色');
  assert.equal(S.compCardTemplateSchema.safeParse({ photoSide: 'MIDDLE' }).success, false);
  assert.equal(S.compCardTemplateSchema.safeParse({ foo: 1 }).success, false,
    'strict：多余字段直接拒绝，避免存进没人读的键');

  // 70.2 端点与客户端：全局一份模板，读写入库而不是存浏览器
  assert.ok(read('packages/shared/src/api/endpoints.ts')
    .includes("compCardTemplate: '/admin/kol/comp-card-template'"), '模卡模板端点');
  const client70 = read('packages/shared/src/api/client.ts');
  assert.ok(/compCardTemplate: \{[\s\S]{0,200}?save:/.test(client70),
    '客户端要有「读」与「存」两个方法，模板要跟着账号走而不是跟着这台电脑');

  // 70.3 服务端：读接口走读权限、存接口过 schema、脏数据回落默认
  const kol70 = read('apps/server/src/modules/kol.module.ts');
  assert.ok(kol70.includes("const COMP_CARD_TEMPLATE_KEY = 'kol_comp_card_template'"), '模板存 app_settings');
  assert.ok(kol70.includes("admin.get('/comp-card-template', read"), '读模板只要有读权限');
  assert.ok(kol70.includes("admin.put('/comp-card-template', write"), '存模板要写权限');
  assert.ok(kol70.includes('validateBody(compCardTemplateSchema)'), '存模板要过一次 schema');
  assert.ok(kol70.includes('compCardTemplateSchema.parse({})'),
    '库里存了脏 JSON 时回落默认，不能整页报错');
  assert.ok(/ON DUPLICATE KEY UPDATE/.test(kol70), 'app_settings 用 upsert，第一次存要能插进去');

  // 70.4 渲染器：横版默认信息在左、图片在右
  const comp70 = read('apps/admin/src/utils/compCard.ts');
  assert.ok(comp70.includes('function resolveSide('), '图片位置要经 resolveSide 解析');
  assert.ok(comp70.includes("if (raw === 'AUTO') return portrait ? 'TOP' : 'RIGHT';"),
    'AUTO 的语义：竖版图片在上、横版图片在右（信息栏在左，符合从左往右读）');
  assert.ok(comp70.includes('const layoutPanel = (w: number): PanelLayout'),
    '信息栏要先算高度再画，横版才能垂直居中');
  assert.ok(comp70.includes('const rectsOf = ()'), '图区/信息区按 photoSide 切');
  assert.ok(comp70.includes('export const DEFAULT_COMP_CARD_TEMPLATE'), '前端要有一份默认值');
  assert.ok(comp70.includes('const layoutPanel = (w: number): PanelLayout'), '');
  assert.ok(/photoRatio:\s*0\.55/.test(comp70) && /preset:\s*'CLASSIC'/.test(comp70)
    && /thumbCount:\s*3/.test(comp70),
  '前端默认值必须与 schema 的 .default() 一致，否则首屏预览与保存后不一样');
  assert.ok(comp70.includes('ctx.clip()'), '信息栏内容要裁进栏内，横版才不会糊到图上');

  // 70.4b 设计器形式的自定义版式
  const card70 = read('packages/shared/src/schemas/compCard.ts');
  assert.ok(card70.includes('COMP_CARD_BLOCKS'), '模卡区块类型要单独定义，不复用海报那一套');
  assert.ok(card70.includes('export function compCardLayoutPresetOf'), '每个预设都要能给出一份可编辑的版式');
  assert.ok(card70.includes('const PRESET_FONT_SIZE'), '预设必须给死字号');
  assert.ok(card70.includes('blocks: withFontSizes(base)'),
    '没写字号的区块要补默认字号：渲染器在缺 fontSize 时按块高自适应，备注块会被画成大标题');
  const cardRender70 = read('apps/admin/src/utils/compCard.ts');
  assert.ok(cardRender70.includes('export async function renderCompCardLayout'), '自定义版式要有独立渲染器');
  assert.ok(cardRender70.includes('export async function exportCompCardLayout'), '自定义版式要能直接导出');
  assert.ok(cardRender70.includes('function fitLayoutOf'), '换尺寸按设计画布等比映射');
  const designer70 = read('apps/admin/src/components/CompCardDesigner.vue');
  assert.ok(designer70.includes('@click.stop'), '区块要吞掉 click：否则画布的取消选择会立刻把刚选中的清掉');
  assert.ok(designer70.includes('if (!dragMoved)'), '只有真的移动过才压历史，单纯点一下不该占撤销名额');
  assert.ok(designer70.includes('renderCompCardLayout'), '设计器预览走真实渲染器，所见即所导');

  // 70.5 达人页：左右两栏、一屏看全、控件齐全
  const profiles70 = read('apps/admin/src/views/kol/KolProfilesView.vue');
  assert.ok(profiles70.includes('min(1180px, 96vw)'), '模卡弹窗要宽到能并排放预览与选项');
  assert.ok(profiles70.includes('flex flex-col gap-4 sm:flex-row'),
    '用 flex 而不是栅格断点：栅格在小窗会突然堆叠成上下，正是原来的问题');
  assert.ok(profiles70.includes('sm:w-[380px]'), '右栏定宽，左栏吃掉剩余宽度');
  assert.ok(profiles70.includes('sm:max-h-[70vh]'), '右栏内部滚动，弹窗本身不再加长');
  assert.ok(profiles70.includes('const compTpl = ref<CompCardTemplatePayload>'), '页面持有模板状态');
  assert.ok(profiles70.includes('saveCompTemplate'), '要能把当前设置存成默认');
  assert.ok(profiles70.includes('el-slider') && profiles70.includes('el-color-picker'),
    '图片占比用滑块、配色用取色器，才是「看得见变化」的调节方式');
  assert.ok(profiles70.includes('template: compTpl.value'),
    '预览与下载都要吃同一份模板，否则改了设置下载出来的还是老样子');

  // 70.6 品牌弹窗：从一行挤四个输入框改成卡片列表
  const brands70 = read('apps/admin/src/views/kol/KolBrandsView.vue');
  assert.ok(brands70.includes('min(720px, 96vw)'), '品牌弹窗要加宽');
  assert.ok(brands70.includes('max-h-[72vh]'), '对接人多时弹窗内部滚动');
  assert.ok(brands70.includes('还没有对接人，可点右上角「+ 添加」'),
    '没有对接人时要有空态提示，否则看不出还能加');
}

// ---------------------------------------------------------------------------
// 71. 换机迁移手册与脚本
//   换服务器 / 换域名是「一年做一次、一次不能错」的操作，靠记忆执行必然出错，
//   所以把流程与两条命令固化进仓库，并用断言锁住几个最贵的坑：
//   · 在新库上跑 init-seed.sh 会重置线上会员密码
//   · 先 deploy.sh 再 restore 会把 36 个迁移白跑一遍
//   · dump 不指定 utf8mb4 中文直接乱码、不带 GTID 关掉就没法导入
// ---------------------------------------------------------------------------
{
  const mig = read('deploy/MIGRATION.md');
  assert.ok(mig.includes('dump-data.sh') && mig.includes('restore-data.sh'),
    '迁移手册必须指明配套脚本，否则等于让人手敲 mysqldump');
  assert.ok(mig.includes('PUBLIC_ORIGIN'),
    '换域名时 PUBLIC_ORIGIN 是唯一必需改的配置，手册必须点出来');
  assert.ok(mig.includes('init-seed.sh'),
    '必须警告不要在新库跑 init-seed.sh —— 它会重置种子账号密码');
  assert.ok(mig.includes('301'),
    '旧域名要 301 到新域名，否则已打印海报上的二维码和聊天记录里的链接全废');
  assert.ok(/没有绝对 URL|相对路径/.test(mig),
    '手册要写清「不需要洗数据」的依据：库里存的是 /uploads/ 相对路径');
  assert.ok(mig.includes('host-only'),
    '换域名后所有人要重新登录一次，这是浏览器行为，必须提前说明避免被当成故障');

  const dumper = read('deploy/dump-data.sh');
  assert.ok(dumper.includes('mysqldump'), '导出脚本必须真的调 mysqldump');
  assert.ok(dumper.includes('--single-transaction'), '导出用单事务快照，不能锁表影响线上写');
  assert.ok(dumper.includes('--default-character-set=utf8mb4'),
    '不显式指定字符集，中文会按 latin1 导出成乱码');
  assert.ok(dumper.includes('--set-gtid-purged=OFF'),
    '带 GTID 的 dump 导不进未启用 GTID 的目标库');
  assert.ok(dumper.includes('Dump completed'),
    '必须校验 dump 末尾，否则拿到被截断的文件也发现不了');
  assert.ok(dumper.includes('schema_migrations'),
    '必须确认 dump 含 schema_migrations，否则恢复后 36 个迁移会全部重跑');
  assert.ok(dumper.includes('-C data uploads'),
    '上传目录要打成 uploads/… 相对路径，恢复时才不用二次挪目录');
  assert.ok(dumper.includes('manifest.txt'),
    '要写对账清单，恢复端才能逐表核数而不是「看起来对」');

  const restorer = read('deploy/restore-data.sh');
  assert.ok(restorer.includes('--force'), '覆盖非空库必须是显式开关');
  assert.ok(/目标库不是空的/.test(restorer),
    '非空库要拒绝并说明原因，静默覆盖是最难挽回的事故');
  assert.ok(restorer.includes('init-seed.sh'), '恢复脚本也要提醒不要跑 init-seed.sh');
  assert.ok(restorer.includes('manifest'), '恢复侧要与 manifest 对账');
  assert.ok(restorer.includes('<&3'),
    '用 fd 3 读清单：循环体里调 docker 会吃掉 stdin，用 fd 0 会漏行');
  assert.ok(restorer.includes('chmod 644'),
    '恢复图片后要修权限，否则 Nginx 读不到、前台全裂图');
  assert.ok(restorer.includes('ALTER USER'),
    '账号密码与数据卷不一致时要给出可执行的修法，而不是只报错');
}

// ---------------------------------------------------------------------------
// 72. KOL 工作区扩展（商单模板 / 沟通记录 / 付费推广 / 品牌回款 / 待办与日程 / 资产库 / 数据统计）
//   这七块借鉴的是 KOLFlow 的产品形态，但表结构按本项目的资金口径重做：
//   · 回款不单独建表（一张商单就是一笔应收），只加列
//   · 回款（品牌→公司）与结算（公司→达人）正交，谁都不能由商单状态反推
//   · 沟通记录只能追加，不能编辑 —— 能改就没有证明力
// ---------------------------------------------------------------------------
{
  // 72.1 契约层
  const kolTypes72 = read('packages/shared/src/types/kol.ts');
  for (const t of ['KolOrderTemplateDto', 'KolOrderCommentDto', 'KolPaidPromotionDto', 'KolReceiptDto',
    'KolTodoDto', 'KolCalendarEventDto', 'KolAssetDto', 'KolAnalyticsDto']) {
    assert.ok(kolTypes72.includes(`export interface ${t}`), `契约层缺 ${t}`);
  }
  assert.ok(kolTypes72.includes('outstandingCent'), '回款 DTO 必须给出「未收」金额，否则前端要自己减');
  assert.ok(kolTypes72.includes("kind: 'ACCEPT' | 'SUBMIT' | 'TODO'"),
    '日历要能区分接单 / 交稿 / 待办三种来源');

  const enums72 = read('packages/shared/src/enums.ts');
  assert.ok(enums72.includes("'PENDING', 'PARTIAL', 'RECEIVED', 'WAIVED'"),
    '回款状态须含部分回款与免收（真实生意里两样都常见）');
  assert.ok(enums72.includes("KOL_TODO_PRIORITIES = ['HIGH', 'MEDIUM', 'LOW']"), '待办优先级');
  assert.ok(enums72.includes("KOL_ASSET_SALE_STATUSES = ['KEEP', 'SOLD']"), '资产保留/已售');

  const labels72 = read('packages/shared/src/labels.ts');
  assert.ok(labels72.includes('kolReceiptStatusLabel') && labels72.includes('kolTodoPriorityLabel')
    && labels72.includes('kolAssetSaleLabel'), '三张上下文标签表都要有取值函数');

  // 72.2 schema 的关键约束
  const schemas72 = read('packages/shared/src/schemas/kol.ts');
  assert.ok(schemas72.includes('kolReceiptSettleSchema') && schemas72.includes('部分回款'),
    '部分回款必须给金额，否则落库后分不清是 0 还是没填');
  assert.ok(schemas72.includes('kolAssetUpdateSchema'),
    '资产局部更新要有独立 schema：partial() 对带 superRefine 的 ZodEffects 无效');
  assert.ok(!/completed: z\.coerce\.boolean\(\)/.test(schemas72),
    '待办完成筛选不能用 z.coerce.boolean()（?completed=false 会被当成 true）');
  assert.ok(/SOLD[\s\S]{0,200}?soldAmountCent/.test(schemas72), '已售必须给卖出价，否则收益算不出');

  // 72.3 迁移 037
  const mig72 = read('apps/server/src/migrations/037_kol_workspace_expansion.sql');
  for (const t of ['kol_order_templates', 'kol_order_comments', 'kol_paid_promotions', 'kol_todos', 'kol_assets']) {
    assert.ok(mig72.includes(`CREATE TABLE IF NOT EXISTS ${t}`), `迁移 037 缺表 ${t}`);
  }
  assert.ok(/ALTER TABLE kol_orders[\s\S]{0,120}?receipt_status/.test(mig72),
    '回款做成 kol_orders 的列，不单开账单表');
  assert.ok(mig72.includes('PARTIAL') && mig72.includes('WAIVED'), '回款枚举要落在 DDL 上');
  assert.ok(!mig72.includes('REFERENCES '), '沿用项目约定：不建外键，靠应用层与索引');

  // 72.4 服务端
  const extra72 = read('apps/server/src/modules/kol-extra.module.ts');
  for (const route of ['/order-templates', '/comments', '/promotions', '/receipts', '/todos', '/calendar',
    '/assets', '/analytics']) {
    assert.ok(extra72.includes(route), `KOL 扩展缺路由 ${route}`);
  }
  assert.ok(/admin\.patch\(\s*'\/receipts\/:orderId'/.test(extra72),
    '回款登记是同一张单的幂等更新，用 PATCH');
  assert.ok(!/SET[\s\S]{0,40}status = 'COMPLETED'[\s\S]{0,80}receipt/.test(extra72),
    '登记回款绝不能顺手改商单状态');
  assert.ok(extra72.includes('回款金额不能超过应收金额'), '超额回款要显式拒绝');
  assert.ok(extra72.includes('COALESCE(accept_date'),
    '统计的归月口径要与概览一致：先看接单日，没有才用创建日');

  const modIndex72 = read('apps/server/src/modules/index.ts');
  assert.ok(modIndex72.includes('mountKolExtra'), 'mountKolExtra 必须注册，否则路由整组不生效');

  // 72.6 已完成/已取消的商单内容必须锁死，只有「撤销完成」这一条回头路
  const kolMod72 = read('apps/server/src/modules/kol.module.ts');
  assert.ok(kolMod72.includes('已完成的商单内容已锁定'),
    '已完成的商单不能还能随手改金额（服务端必须拦，不能只靠前端置灰）');
  assert.ok(/if \(current\.status === 'COMPLETED'\)[\s\S]{0,200}?已完成的商单内容已锁定/.test(kolMod72),
    'COMPLETED 的编辑拦截要放在 PATCH 里，位置在 settled 判断之前');
  assert.ok(kolMod72.includes("b.action === 'REOPEN'") && kolMod72.includes('撤销完成需要管理员权限'),
    '撤销完成要走单独分支并且只给能碰钱的角色');
  assert.ok(kolMod72.includes('只有已完成的商单可以撤销完成'),
    '撤销完成只对已完成的单生效，不能拿它绕过状态机');
  assert.ok(kolMod72.includes('该商单已进入结算批次，请先在结算管理里作废批次'),
    '进了结算批次的单不能撤销完成，否则批次金额会与商单对不上');
  const actionSchema72 = read('packages/shared/src/schemas/kol.ts');
  assert.ok(actionSchema72.includes("'DELIVER', 'COMPLETE', 'CANCEL', 'REOPEN'"),
    '动作枚举要收 REOPEN，否则前端请求会被 1002 拦掉');

  // 72.5 路由与页面：模板要能在「新建商单」里选，而不是只能从模板页跳过来
  const router72 = read('apps/admin/src/router/index.ts');
  for (const p of ["path: 'kol/analytics'", "path: 'kol/templates'", "path: 'kol/receipts'",
    "path: 'kol/todos'", "path: 'kol/assets'"]) {
    assert.ok(router72.includes(p), `路由缺 ${p}`);
  }
  const orders72 = read('apps/admin/src/views/kol/KolOrdersView.vue');
  assert.ok(orders72.includes('pickTemplateId') && orders72.includes('orderTemplates.list'),
    '新建商单弹窗要能直接选模板（之前只能从模板页带 query 跳过来）');
  assert.ok(orders72.includes('onPickTemplate'), '选了模板要立刻预填');
  assert.ok(orders72.includes('openDetail') && orders72.includes('comments.add('),
    '商单详情要能追加沟通记录');
  assert.ok(orders72.includes('promotions.add('), '商单详情要能记付费推广');
  for (const f of ['KolTemplatesView.vue', 'KolReceiptsView.vue', 'KolTodosView.vue', 'KolAssetsView.vue',
    'KolAnalyticsView.vue']) {
    assert.ok(read(`apps/admin/src/views/kol/${f}`).length > 1000, `${f} 不能是空壳`);
  }
  assert.ok(read('apps/admin/src/views/kol/KolReceiptsView.vue').includes("admin:kol:settle"),
    '回款登记只给管理员，运营看得到金额但不能落账');
  assert.ok(read('apps/admin/src/views/kol/KolAnalyticsView.vue').includes('CkChart'),
    '统计图必须复用驾驶舱的图表封装，样式才一致');
  assert.ok(orders72.includes('canEditOf') && orders72.includes('editBlockedHint'),
    '已完成/已取消的编辑按钮要真的置灰并给出原因');
  assert.ok(/return o\.status === 'IN_PROGRESS' \|\| o\.status === 'DELIVERED';/.test(orders72),
    '只有进行中与已交付可以编辑');
  assert.ok(orders72.includes("act(row.raw as KolOrderDto, 'REOPEN')"),
    '已完成的单要有「撤销完成」入口，否则填错了没有回头路');
  assert.ok(orders72.includes('canSettle'), '撤销完成只给能碰钱的角色');

  // 72.7 完工后连「记一笔」推广费与发布链接也要锁：这两处直接决定这单的真实利润与交付凭证
  assert.ok(kolMod72.includes('已完成的商单不能修改发布链接'),
    '发布链接是交付凭证，完工后不能再增删（否则「发没发」可以事后改写）');
  assert.ok(extra72.includes('assertOrderMutable') && extra72.includes('已完成的商单不能'),
    '推广费的增与删都要先过同一道完工判断，不能只挡新增');
  assert.ok(extra72.includes("assertOrderMutable(req.params.id, '新增推广费')")
    && extra72.includes("assertOrderMutable(req.params.id, '删除推广费')"),
    '推广费的新增与删除两个入口都必须真的调用判断');
  assert.ok(extra72.includes("assertOrderMutable(req.params.id, '新增沟通记录')")
    && extra72.includes("assertOrderMutable(req.params.id, '删除沟通记录')"),
    '沟通记录同样要过完工判断：完工后还能补记，就分不清是当时说的还是事后补的');
  assert.ok(orders72.includes('detailLocked') && orders72.includes('linkLocked'),
    '详情与发布链接弹窗各自要有锁定状态，不能只靠隐藏按钮');
  assert.ok(orders72.includes('推广费已锁定') && orders72.includes('发布链接已锁定')
    && orders72.includes('沟通记录已锁定'),
    '锁定后要告诉人为什么点不动、以及怎么改（先撤销完成）');
}

console.log(`VERIFY_OK: 72 组断言通过（换机迁移手册与脚本/角色边界/导入/三块图区/模特独立建档/时段冲突/枚举对齐/邀请码/多名额/手机号移除/会员授予/图片上传/乱码修复/图片诊断/编辑弹窗回填/调账一步化/重置密码/3001修复/改密与强制改密/退款资金链与协议与限流/投票开放与状态回填/投票解耦与流水与报名展示/海报导出与二维码配置/网站与客服二维码/海报标题配置/前台双 Tab 与截止只读/优惠券/积分化与协议同意/注册隐藏与退款场次与权限日志/手动录入与后台易用性/后台整体优化/下拉选人与默认值与时段名额与导出/赠送积分/报名来源与退款渠道/投票图片灯箱/人工报名门槛/模特身高三围会员可见/场景库/会话延长与无操作提示/列表行内门槛与客户端票数手动刷新/投票直接关联模特与全系统去会员诱导/投票结果缩略图与名额名单弹窗/后台自助改密/场次模特照片取自模特库/海报设计器与版式持久化/双模特各自照片与服装/部署打包路径/工程化与真分页/昵称必显/幂等重放与冲突详情透传/普通用户待支付流程/近期排序与游客信息隐藏/取消后收款拦截与线下退款提示/每场人数比/海报多配色与设计器工作台/场次高度自适应与溢出修复/文字排版与效果与锁定及三栏布局/后台取消不受取消窗口限制/同场次内更换时间段/记住账号密码/已结束场次展示状态/驾驶舱代拍容量与下拉瘦身/后台列表图片可放大/KOL商务分区/KOL图表与链接与凭证与导入导出/模卡与海报尺寸与达人照片墙/模卡设计器自定义版式/KOL模板与回款与待办与资产与统计与完成态锁定；DDL ${tables.length} 表 / 种子 ${seedTables.length} 表一致；双端能力名对齐`);



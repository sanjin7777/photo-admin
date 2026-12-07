# 换服务器 / 换域名迁移手册

> 适用场景：把线上环境整体搬到新服务器，或同时更换域名。
> 目标：**业务数据、上传图片、配置与功能完全一致**，停机窗口控制在 5 分钟内。
> 配套脚本：`dump-data.sh`（旧机一键导出）、`restore-data.sh`（新机一键恢复）。

---

## 一、先看清要搬什么

| 项 | 位置 | 是否必需 |
| --- | --- | --- |
| 数据库 | Docker 卷 `photo_club_mysql_data` | 必需（业务全在里面） |
| 上传图片 | 宿主机 `deploy/data/uploads/` | 必需（bind mount，不在卷里） |
| 配置与密钥 | `deploy/.env.production` | 必需（不进 git，打包也不含） |
| 代码与前端产物 | `photo-club-deploy.tar.gz` 里的 `deploy/` | 必需（已自包含，无需连 GitHub） |
| 后端镜像（可选） | `photo-club/server:local` | 想保证依赖版本完全一致时搬 |

**不需要搬**：`node_modules`、`.git`、`deploy/backups/`、`deploy/public/` 的历史副本（包里已有构建产物）。

数据量参考：一个正常运营的摄影会站点，数据库 dump 个位数 MB，图片按活动量增长（本地演练库为 1.6 MB 库 + 若干图片）。

---

## 二、三个确定性结论（决定要不要"洗数据"）

1. **数据库里没有任何绝对 URL**。图片存的是 `/uploads/2026/12/xxx.jpg` 这种相对路径（见 `apps/server/src/modules/uploads.ts`）。所以**换域名不需要改任何业务数据**，不需要写 SQL 替换字符串。
2. **容器内的 Nginx 与域名无关**：`deploy/nginx.conf` 是 `listen 8081; server_name _;`。域名只出现在两处——`.env.production` 的 `PUBLIC_ORIGIN`（CORS / CSRF 白名单）和宝塔站点配置。
3. **Cookie 是 host-only**（`pc_access`、`pc_refresh` 都不带 `Domain`）。换域名后**所有用户需要重新登录一次**，这是浏览器行为，无法绕过。`JWT_ACCESS_SECRET` 原样保留最省事；refresh token 在库里存的是哈希（`token_hash`），会随库一起搬走。

---

## 三、换域名时必须改的四处

| 位置 | 说明 |
| --- | --- |
| `deploy/.env.production` 的 `PUBLIC_ORIGIN` | 写成新域名，含协议、不带末尾斜杠。**唯一必需的配置项** |
| `apps/web/src/views/PrivacyView.vue` | 隐私政策文案已改成不写死域名（「本网站」），换域名**不需要**改这个文件；若要在政策里写明域名，改完需重新构建前端 |
| 两个二维码图片 | 客服码 / 站点码是**上传的图片**（后台「海报二维码」「网站与客服二维码」）。若图里编码的是旧域名，需重新出图，或靠旧域名 301 兜底 |
| 宝塔站点 + SSL | 证书与域名绑定，换域名要重新申请 Let's Encrypt |

补充：`deploy/deploy.sh` 已不再把域名写死。`PUBLIC_ORIGIN` 留空时会补成 `http://<机器公网 IP>`（IP 内测模式），
并据此自动设置 `COOKIE_SECURE` 与 `NGINX_BIND` / `NGINX_PORT`：纯 IP + http → 容器 Nginx 直接监听 80；
域名 + https → 收回 `127.0.0.1:8081` 交给宝塔反代。所以换域名只需改 `PUBLIC_ORIGIN` 并重跑 `./deploy.sh`。
`scripts/verify.mjs` 断言了示例 env 必须给出 `PUBLIC_ORIGIN` 与 `COOKIE_SECURE`，改示例文件时同步改那条断言。

---

## 四、迁移三步

### 步骤 1：旧服务器导出

```bash
cd /path/to/photo-club/deploy

# 基础三件套：数据库 + 图片 + 配置（顺序无关，都会落到 backups/migrate-<时间戳>/）
./dump-data.sh

# 想连镜像一起搬（体积大，几百 MB，但依赖版本完全一致）：
./dump-data.sh --with-image

# 想输出到别处：
./dump-data.sh --out /root/migrate-20261207
```

产出目录结构：

```
backups/migrate-20261207-143000/
├── photo_club.sql          # 数据库（utf8mb4、单事务、不含 GTID）
├── uploads.tar.gz          # data/uploads 整个目录
├── env.production          # 配置（chmod 600，含真实密钥）
├── manifest.txt            # 行数、迁移版本、图片数、PUBLIC_ORIGIN —— 恢复时用来对账
└── server-image.tar.gz     # 仅 --with-image 时存在
```

把整个目录传到新服务器（任选其一）：

```bash
scp -r backups/migrate-20261207-143000 root@新机:/root/
# 或
tar -czf migrate.tgz -C backups migrate-20261207-143000 && scp migrate.tgz root@新机:/root/
```

### 步骤 2：新服务器准备

```bash
# 1) 装 Docker + Compose 插件（宝塔里也能装）
curl -fsSL https://get.docker.com | sh
docker compose version

# 2) 解压部署包
mkdir -p /www/wwwroot/photo-club && cd /www/wwwroot/photo-club
tar -xzf photo-club-deploy.tar.gz
cd photo-club/deploy

# 3) 放配置（从导出的 env.production 拷，然后改 PUBLIC_ORIGIN）
cp /root/migrate-20261207-143000/env.production .env.production
chmod 600 .env.production
vi .env.production          # 只改一行：PUBLIC_ORIGIN=https://新域名

# 4) （可选）加载旧机镜像，跳过 reinstall 依赖
gunzip -c /root/migrate-20261207-143000/server-image.tar.gz | docker load
```

### 步骤 3：恢复数据并部署

```bash
cd /www/wwwroot/photo-club/deploy

# 会：起 MySQL → 等 healthy → 安全检查（库非空则拒绝）→ 导入 dump → 恢复图片 → 对账
./restore-data.sh \
  --dump    /root/migrate-20261207-143000/photo_club.sql \
  --uploads /root/migrate-20261207-143000/uploads.tar.gz

# 起来服务（迁移会按 schema_migrations 自动跳过，已经是最新）
./deploy.sh
```

> **顺序不能反**：必须「先恢复库，再跑 `deploy.sh`」。
> 若先跑 `deploy.sh`，它会在空库上执行全部 036 个迁移，之后 dump 里的 `DROP TABLE` / `CREATE TABLE` 又把它们覆盖一遍——结果是对的但多做了 36 次建表，而且第一次的 `init` 逻辑可能留下意料之外的行。
> 也不要在跑 `deploy.sh` 之前手工建表，`restore-data.sh` 只负责把 dump 灌进去。

⛔ **绝对不要在新库上执行 `./init-seed.sh`**：它用 `ON DUPLICATE KEY UPDATE` 导入种子账号并**重置密码**，线上会员会突然登不上。`gen-invite-codes.sh` 不用管——库里已有邀请码时 `deploy.sh` 会自动跳过。

---

## 五、域名与 HTTPS（两种做法，二选一）

证书必须有一个进程来管。本项目支持两种，用 `.env.production` 的 `TLS_MODE` 切换，**不要同时开**（80/443 只有一个进程能占）。

### 方案 A：Caddy（不需要宝塔，推荐）

```bash
# .env.production
PUBLIC_ORIGIN=https://www.example.cn
TLS_MODE=caddy
ACME_EMAIL=you@example.com      # 可选，只影响证书到期提醒
./deploy.sh
```

`deploy.sh` 会从 `PUBLIC_ORIGIN` 推导 `SITE_DOMAIN`、把容器 Nginx 收回 `127.0.0.1:8081`、并启动 `caddy` 容器接管 80/443，证书由 Let's Encrypt 自动申请、到期前自动续期，不用再进面板点按钮。

前置条件缺一不可：**域名 A 记录已指向本机公网 IP、安全组放行 80/443、已完成 ICP 备案**。首次访问会自动签发，约 10–30 秒；查看过程：

```bash
docker logs -f photo-club-caddy
```

证书存在 `photo_club_caddy_data` 卷里，重建容器不会重新申请（Let's Encrypt 对同一域名有每周 5 次签发上限）。

### 方案 B：宝塔反代

1. 新建站点，绑定新域名；
2. 申请 Let's Encrypt 证书，开启「强制 HTTPS」；
3. 该站点添加**整站反向代理**，目标 `http://127.0.0.1:8081`；
4. `.env.production` 里 `TLS_MODE=external`（留空也是它），重跑 `./deploy.sh` 会顺手停掉可能残留的 caddy 容器。

无论哪种方案，防火墙 / 安全组只放行 **80 / 443**。`8081` 和 `3307` 已只绑定 `127.0.0.1`，不要对公网开放。

> 两种方案都经过同一层容器 Nginx。它已从 `X-Forwarded-For` 还原真实客户端 IP（`set_real_ip_from` 只信任回环与私有网段），所以访问审计、报名 IP、按 IP 限流拿到的都是真实来源，不会因为多一层反代就退化成同一个 IP。

在动 DNS 之前，先在本机验证：

```bash
curl -I -H 'Host: 新域名' http://127.0.0.1/
cd /www/wwwroot/photo-club/deploy && ./verify.sh && ./check-uploads.sh
```

---

## 六、切换与回滚

### 切换（目标 5 分钟内）

```bash
# 1) 旧机停写（前台会 502；可先在宝塔挂维护页）
cd /path/to/photo-club/deploy && docker stop photo-club-server

# 2) 再做一次增量导出（只有这几十分钟的新数据）
./dump-data.sh --out /root/migrate-cutover

# 3) 传到新机，覆盖恢复（--force 跳过"库非空"保护）
scp -r /root/migrate-cutover root@新机:/root/
cd /www/wwwroot/photo-club/deploy
./restore-data.sh --dump /root/migrate-cutover/photo_club.sql \
  --uploads /root/migrate-cutover/uploads.tar.gz --force

# 4) 只同步图片增量（更快、不删全量）
rsync -a --delete root@旧机:/path/to/photo-club/deploy/data/uploads/ data/uploads/
find data/uploads -type d -exec chmod 755 {} +
find data/uploads -type f -exec chmod 644 {} +

# 5) 重启后端让连接指向新数据
docker compose --env-file .env.production -f docker-compose.prod.yml restart server

# 6) 改 DNS（TTL 已提前降到 60 秒）
```

DNS 生效后访问 `https://新域名/` 与 `https://新域名/admin/`。

### 回滚

旧机**先别关**，至少保留 7 天。出问题把 DNS 切回旧 IP 即可（TTL 60 秒生效）。
代价：切换后产生的新数据会留在新机，需要再手动搬一次——所以切换务必选低峰期，且切换前先做全量备份并下载一份到本地。

---

## 七、迁移后验收清单

- [ ] `./verify.sh` 通过（容器、健康检查、Nginx、API 自检）
- [ ] `./check-uploads.sh` 通过（图片链路：库路径 → 宿主机 → 容器 → HTTP 200）
- [ ] `restore-data.sh` 的对账输出里，行数与 `manifest.txt` 一致
- [ ] 后台能登录，`/admin/` 概览数字与旧站一致
- [ ] 上传一张新图片，前台能看到（验证 `data/uploads` 权限与 Nginx 读盘）
- [ ] 导出一张海报，二维码与二维码底下的文字正常
- [ ] 前台走一单完整报名（报名 → 我的报名 → 取消或改时段）
- [ ] 财务页金额、KOL 结算批次金额正常（验证 `commission + net === gross`）
- [ ] 用手机流量（非办公室网络）访问新域名，确认 HTTPS 证书有效
- [ ] 旧域名已配 301 → 新域名，且至少保留 3–6 个月（保护已打印海报上的二维码、聊天记录里的链接）

---

## 八、常见问题

**Q：新机 build 出来的后端和旧机行为不一致？**
`deploy/Dockerfile.server` 用的是 `npm install`，且构建上下文里没有锁文件，所以会按 `package.json` 的版本区间重新解析依赖。想彻底一致就走 `--with-image` 那条路：

```bash
gunzip -c server-image.tar.gz | docker load
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --no-build server nginx
```

**Q：迁移后所有人都要重新登录？**
是。Cookie 是 host-only 的，换域名必然失效。提前在群里说一声即可。

**Q：图片显示不出来，但文件明明在服务器上？**
先跑 `./check-uploads.sh`。最常见原因是 `data/uploads` 权限不对（子目录需 755、文件需 644），或 Nginx 容器比 server 旧导致配置没重建——`deploy.sh` 会 `--force-recreate`，手工启动时也要加这个参数。

**Q：MySQL 密码要改成新的吗？**
不必。`.env.production` 里 `MYSQL_ROOT_PASSWORD` / `MYSQL_PASSWORD` 会在**数据卷首次初始化**时写入 MySQL，之后改 `.env` 不会改数据库里的账号密码。迁移时直接把旧 `.env.production` 拷过去最省事——新容器会用同一套密码初始化，和 dump 里的数据天然匹配。

**Q：迁移后定时任务 / 后台作业要重配吗？**
不需要。本项目没有任何定时任务（候补功能的扫描器已下线），只有 Express 常驻进程。

**Q：`deploy/backups/` 会被打进部署包吗？**
不会。`pack.sh` 会 `rm -rf deploy/backups`，`.gitignore` 也排除了它。导出目录默认就放这里，方便但不外泄。

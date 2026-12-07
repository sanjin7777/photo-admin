# 换机迁移包

这个包 = 完整部署包 + `migrate/` 目录。代码是新的，**数据不在包里**：
业务数据只有旧服务器上才有，必须现场导出（开发库/测试数据绝不能带上线）。

## 两段式流程

**第一段：在旧服务器上导出**

```bash
cd /www/wwwroot/photo-club/deploy
./dump-data.sh --out /www/backup/migrate-$(date +%Y%m%d)
```

产出 `db/photo-club-*.sql.gz`（全库，含表结构与数据）、`uploads/*.tar.gz`（上传的图片与文件）、
`MANIFEST.txt`（各文件 sha256 与行数）。脚本跑完会做完整性自检，`Dump completed` 与
`uploads` 条目数都会打印出来。

**第二段：在新服务器上恢复**

```bash
# 1) 解压本包到目标目录（例：/www/wwwroot），得到 photo-club/
tar -xzf photo-club-migrate.tar.gz -C /www/wwwroot

# 2) 装依赖与配置（同常规新装：见 deploy/MIGRATION.md 的「新服务器」一节）
cd /www/wwwroot/photo-club/deploy
cp .env.production.example .env.production   # 改库密码、JWT 密钥、域名
docker compose -f docker-compose.prod.yml up -d mysql

# 3) 把旧服务器导出的那个目录整个拷过来，然后恢复
./restore-data.sh --from /www/backup/migrate-20261207 --yes
```

`restore-data.sh` 只往空库里恢复：库非空会拒绝执行（`--force` 才覆盖，别对着生产库随手加）。

## 先用 IP 内测（暂时没有域名）

没有域名也能跑，而且**不需要装宝塔**，只装 Docker 就够：

1. 云厂商防火墙放行 **80**（22 保持放行）。
2. `.env.production` 里 **`PUBLIC_ORIGIN` 留空**，`deploy.sh` 会补成 `http://<机器公网 IP>`，
   同时把 `COOKIE_SECURE` 设为 `false`、`NGINX_BIND=0.0.0.0`、`NGINX_PORT=80`
   —— 容器内 Nginx 直接对公网提供 80，少一层反代，2G 内存的小机也能跑。
3. `./deploy.sh`，然后访问 `http://<IP>/` 与 `http://<IP>/admin/`。

> 为什么必须 `COOKIE_SECURE=false`：Cookie 带 Secure 时浏览器只在 HTTPS 上回传，
> http 访问会表现为「登录没报错、一刷新又回登录页」。脚本已按协议自动处理，不用手记。

## 以后换正式域名

只改 `.env.production`，再重跑 `./deploy.sh`：

```bash
PUBLIC_ORIGIN=https://新域名     # 必须与浏览器地址栏完全一致，不带末尾斜杠
TLS_MODE=caddy                   # 推荐：包里自带 Caddy，自动申请并续期证书，不用装宝塔
# TLS_MODE=external              # 或者：由宝塔建站 + SSL + 整站反代到 127.0.0.1:8081
```

`NGINX_BIND` / `NGINX_PORT` / `SITE_DOMAIN` / `COOKIE_SECURE` 都会由 `deploy.sh` 按协议和域名自动推导，不用手填。
换成 `https` 后 `COOKIE_SECURE` 自动恢复为 `true`。

用 `TLS_MODE=caddy` 时前置条件是：**DNS 已解析到本机、安全组放行 80/443、域名已备案**。
首次访问自动签发证书（约 10–30 秒），进度看 `docker logs -f photo-club-caddy`。


## 迁移完必须核对

1. `./verify.sh` —— 健康检查与静态资源都通过（返回 `ok`）。
2. 后台登录 → 场次管理里场次数、报名数与你记的对得上。
3. 首页与后台各点开一张图，确认 `/uploads` 下的图片能显示（这是最容易漏的一项）。
4. 报名一笔（可用测试场次）走通支付回调前的流程，然后撤销。

## 注意

- 旧服务器先**停写入**（或至少停止对外）再导出，导出后的事后数据不会自动同步。
- `.env.production` 不在包里（含真实密钥）；新服务器按 `.env.production.example` 重新填。
- 迁移是一次性切换，不做双写；切换完成后旧站应下线，避免两边各有一半数据。
- 详细的手工步骤、回滚与常见故障见 `migrate/MIGRATION.md`。

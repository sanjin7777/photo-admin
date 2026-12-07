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

#!/usr/bin/env bash
# ============================================================================
# 重新生成部署压缩包 photo-club-deploy.tar.gz
#
# 每次改完代码、准备上传服务器前执行本脚本，避免「忘记更新压缩包」
# 导致线上仍跑旧代码（历史上已因此出现过迁移缺失、管理员账号失效等问题）。
#
# 会同步：Docker 构建上下文源码、前后端构建产物、部署脚本与配置。
# 产物结构：photo-club/deploy/...（解压后进入 deploy/ 执行 ./deploy.sh）
#
#   ./deploy/pack.sh              常规部署/升级包
#   ./deploy/pack.sh --migrate    换机迁移包（多一个 migrate/：迁移手册 + 导出/恢复脚本）
# ============================================================================
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
STAGE="$ROOT/.pack-staging"

# --migrate：额外产出一个「换机迁移」包（内容同上，多一个 migrate/ 目录）。
# 迁移包不预置任何业务数据 —— 数据必须由旧服务器现场 dump。
MIGRATE=0
for arg in "$@"; do
  case "$arg" in
    --migrate) MIGRATE=1 ;;
    *) echo "未知参数：$arg（可用：--migrate）" >&2; exit 2 ;;
  esac
done
if [ "$MIGRATE" = 1 ]; then
  OUT="$ROOT/photo-club-migrate.tar.gz"
else
  OUT="$ROOT/photo-club-deploy.tar.gz"
fi

echo "==> 同步 Docker 构建上下文源码"
rm -rf deploy/context/apps/server/src deploy/context/packages/shared/src
cp -a apps/server/src deploy/context/apps/server/
cp -a packages/shared/src deploy/context/packages/shared/
cp -a apps/server/package.json apps/server/tsconfig.json deploy/context/apps/server/
cp -a packages/shared/package.json packages/shared/tsconfig.json deploy/context/packages/shared/
cp -a tsconfig.base.json deploy/context/

echo "==> 同步前后端构建产物"
rm -rf deploy/public/admin deploy/public/web
mkdir -p deploy/public/admin deploy/public/web
cp -a apps/admin/dist/. deploy/public/admin/
cp -a apps/web/dist/. deploy/public/web/

echo "==> 打包"
rm -rf "$STAGE"
mkdir -p "$STAGE/photo-club"
cp -a deploy "$STAGE/photo-club/"
# 生产环境文件含真实密钥，绝不入包；清库脚本产生的备份也不入包
rm -f "$STAGE/photo-club/deploy/.env.production"
rm -rf "$STAGE/photo-club/deploy/backups"

if [ "$MIGRATE" = 1 ]; then
  echo "==> 追加迁移包内容（migrate/）"
  mkdir -p "$STAGE/photo-club/migrate"
  cp -a deploy/MIGRATION.md deploy/dump-data.sh deploy/restore-data.sh "$STAGE/photo-club/migrate/"
  # README 与 pack.ps1 共用仓库里的同一份，避免两处文案漂移
  cp -a deploy/migrate-README.md "$STAGE/photo-club/migrate/README.md"
  echo "    migrate/: MIGRATION.md, dump-data.sh, restore-data.sh, README.md"
fi

tar -czf "$OUT" -C "$STAGE" photo-club
rm -rf "$STAGE"

echo "已生成 $OUT"

# 校验值随包一起生成，避免拿旧哈希核对新包（传输损坏时反而误判成「包没问题」）
if command -v sha256sum >/dev/null 2>&1; then
  ( cd "$(dirname "$OUT")" && sha256sum "$(basename "$OUT")" > "$(basename "$OUT").sha256" )
elif command -v shasum >/dev/null 2>&1; then
  ( cd "$(dirname "$OUT")" && shasum -a 256 "$(basename "$OUT")" > "$(basename "$OUT").sha256" )
fi
[ -f "$OUT.sha256" ] && echo "校验值 $(cat "$OUT.sha256")"
echo "上传服务器后解压，进入 deploy/ 执行 ./deploy.sh"

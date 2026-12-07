#!/usr/bin/env bash
# ============================================================================
# 换服务器迁移 · 旧机一键导出
#
# 用法（在旧服务器的 deploy/ 目录执行）：
#   ./dump-data.sh                          # 默认导到 backups/migrate-<时间戳>/
#   ./dump-data.sh --out /root/migrate      # 指定输出目录
#   ./dump-data.sh --with-image             # 额外导出后端镜像（依赖版本完全一致）
#
# 导出内容：
#   photo_club.sql      数据库（utf8mb4、单事务一致性快照、不含 GTID）
#   uploads.tar.gz      data/uploads 整个目录
#   env.production      配置与密钥（chmod 600）
#   manifest.txt        行数 / 迁移版本 / 图片数 / PUBLIC_ORIGIN，恢复时用来对账
#   server-image.tar.gz 仅 --with-image 时存在
#
# 设计要点：
#   · mysqldump 用 --single-transaction，不锁表、不影响线上写（InnoDB）
#   · 必须显式 --default-character-set=utf8mb4，否则中文会按 latin1 导出成乱码
#   · --set-gtid-purged=OFF：否则 dump 里带 GTID 信息，导入到非 GTID 环境会报错
#   · 导出后校验「末尾有 Dump completed」且关键表存在，避免拿到截断文件却不自知
#   · 本脚本只读线上数据，不停止、不修改任何容器与数据
# ============================================================================
set -euo pipefail
cd "$(dirname "$0")"

OUT=""
WITH_IMAGE=0
STAMP="$(date +%Y%m%d-%H%M%S)"

while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="${2:-}"; shift 2 ;;
    --with-image) WITH_IMAGE=1; shift ;;
    # 注意用 basename：开头已 cd 到脚本所在目录，$0 里的相对路径此时已失效
    -h|--help) sed -n '2,22p' "$(basename "$0")" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "未知参数：$1（--help 查看用法）"; exit 1 ;;
  esac
done

COMPOSE=(docker compose --env-file .env.production -f docker-compose.prod.yml)

echo "=============================================================="
echo " 换机迁移 · 数据导出"
echo "=============================================================="

command -v docker >/dev/null 2>&1 || { echo "ERROR: 未找到 docker"; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "ERROR: 缺少 docker compose 插件（需要 Compose v2）"; exit 1; }
[ -f docker-compose.prod.yml ] || { echo "ERROR: 当前目录不是 deploy/（缺少 docker-compose.prod.yml）"; exit 1; }
[ -f .env.production ] || { echo "ERROR: 缺少 .env.production，请在旧服务器的 deploy/ 目录执行"; exit 1; }

if [ -z "$OUT" ]; then
  OUT="backups/migrate-$STAMP"      # 默认落在 backups/：不进部署包，且已被 .gitignore 排除
fi
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
echo "  输出目录：$OUT"

# ---------------------------------------------------------------------------
# SQL 执行入口：SQL 作为参数传给容器内的 sh -c，绝不让它被二次解析
#   （把 SQL 拼进双引号字符串会被容器 shell 当成命令替换/变量展开，
#     例如表名外面套反引号就直接执行了「表名」这个命令）
# ---------------------------------------------------------------------------
mysql_exec() {
  local sql="$1" db="${2:-}"
  if [ -n "$db" ]; then
    "${COMPOSE[@]}" exec -T mysql sh -c \
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -N -B --default-character-set=utf8mb4 -e "$1" "$2"' \
      _ "$sql" "$db" 2>/dev/null
  else
    "${COMPOSE[@]}" exec -T mysql sh -c \
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -N -B --default-character-set=utf8mb4 -e "$1"' \
      _ "$sql" 2>/dev/null
  fi
}

# ---------------------------------------------------------------------------
# 0) 确认 MySQL 在跑
# ---------------------------------------------------------------------------
echo
echo "==> 检查 MySQL 容器"
mysql_cid="$("${COMPOSE[@]}" ps -q mysql 2>/dev/null || true)"
[ -n "$mysql_cid" ] || { echo "ERROR: 未发现 photo-club-mysql 容器，先执行 ./deploy.sh（或 docker compose up -d mysql）"; exit 1; }
state="$(docker inspect -f '{{.State.Health.Status}}' "$mysql_cid" 2>/dev/null || echo unknown)"
echo "  容器 $mysql_cid 健康状态：$state"
if [ "$state" != "healthy" ]; then
  echo "  WARN: MySQL 不是 healthy，导出的数据可能不完整；仍会继续，但请复核 manifest.txt"
fi

# ---------------------------------------------------------------------------
# 1) 先扫一遍表与行数（放在 dump 之前，作为对账基线）
# ---------------------------------------------------------------------------
echo
echo "==> 统计表与行数"
tables="$(mysql_exec "SELECT table_name FROM information_schema.tables WHERE table_schema='photo_club' AND table_type='BASE TABLE' ORDER BY table_name")"
if [ -z "$tables" ]; then
  echo "ERROR: 库里没有任何表，这个环境看起来是空的，先确认是否连对了服务器"
  exit 1
fi
table_count="$(echo "$tables" | grep -c . || true)"
echo "  共 ${table_count} 张表"

migrations_max="$(mysql_exec "SELECT IFNULL(MAX(version), '-') FROM schema_migrations" photo_club || true)"
echo "  最新迁移版本：${migrations_max:-未知}"

# ---------------------------------------------------------------------------
# 2) 导出数据库
# ---------------------------------------------------------------------------
echo
echo "==> 导出数据库（单事务，不锁写）"
DUMP="$OUT/photo_club.sql"
TMP="$DUMP.partial"
ERR="$OUT/.dump.err"
rm -f "$TMP" "$ERR"

run_dump() {   # $@ = mysqldump 参数
  "${COMPOSE[@]}" exec -T mysql sh -c \
    'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump -uroot "$@"' _ "$@" > "$TMP" 2> "$ERR"
}

DUMP_ARGS=(
  --default-character-set=utf8mb4
  --single-transaction
  --quick
  --routines
  --triggers
  --events
  --no-tablespaces
  --set-gtid-purged=OFF
  photo_club
)

if ! run_dump "${DUMP_ARGS[@]}"; then
  # --set-gtid-purged 只在 MySQL 8.0 支持；分支不同就去掉它再试一次
  if grep -qi 'set-gtid-purged\|Unknown variable\|unknown option' "$ERR" 2>/dev/null; then
    echo "  WARN: 当前 mysqldump 不支持 --set-gtid-purged，去掉该参数重试"
    FALLBACK_ARGS=()
    for a in "${DUMP_ARGS[@]}"; do
      [ "$a" = "--set-gtid-purged=OFF" ] && continue
      FALLBACK_ARGS+=("$a")
    done
    run_dump "${FALLBACK_ARGS[@]}" || {
      echo "ERROR: 数据库导出失败："
      sed 's/^/    /' "$ERR" 2>/dev/null | tail -20
      exit 1
    }
  else
    echo "ERROR: 数据库导出失败："
    sed 's/^/    /' "$ERR" 2>/dev/null | tail -20
    exit 1
  fi
fi
rm -f "$ERR"

# 完整性校验：mysqldump 正常结束时最后一行是「-- Dump completed on …」
dump_bytes="$(wc -c < "$TMP" | tr -d ' ')"
[ "$dump_bytes" -gt 2048 ] || { echo "ERROR: dump 只有 ${dump_bytes} 字节，明显异常"; exit 1; }
grep -q 'CREATE TABLE `registrations`' "$TMP" || { echo "ERROR: dump 里没有 registrations 表，导出不完整"; exit 1; }
grep -q 'CREATE TABLE `schema_migrations`' "$TMP" || { echo "ERROR: dump 里没有 schema_migrations 表，恢复后迁移会全部重跑"; exit 1; }
if ! tail -3 "$TMP" | grep -q 'Dump completed'; then
  echo "ERROR: dump 末尾缺少「Dump completed」，文件可能被截断（磁盘满？连接断开？）"
  exit 1
fi
mv "$TMP" "$DUMP"
echo "  ✔ $DUMP（$(du -h "$DUMP" | cut -f1)）"

# ---------------------------------------------------------------------------
# 3) 导出上传目录
# ---------------------------------------------------------------------------
echo
echo "==> 打包上传目录 data/uploads"
upload_files=0
if [ -d data/uploads ]; then
  UP="$OUT/uploads.tar.gz"
  rm -f "$UP"
  # -C data 让包内路径是 uploads/…，恢复时直接解到 deploy/data/ 即可
  tar -czf "$UP" -C data uploads
  upload_files="$(find data/uploads -type f 2>/dev/null | wc -l | tr -d ' ')"
  echo "  ✔ $UP（$(du -h "$UP" | cut -f1)，${upload_files} 个文件）"
else
  echo "  WARN: 没有 data/uploads 目录，跳过（说明这个环境还没上传过图片）"
fi

# ---------------------------------------------------------------------------
# 4) 导出配置（含真实密钥）
# ---------------------------------------------------------------------------
echo
echo "==> 复制配置与密钥"
cp .env.production "$OUT/env.production"
chmod 600 "$OUT/env.production"
echo "  ✔ $OUT/env.production（chmod 600，含数据库密码与 JWT 密钥，切勿提交到 git）"

# ---------------------------------------------------------------------------
# 5) 可选：导出后端镜像（保证新机依赖版本完全一致）
# ---------------------------------------------------------------------------
if [ "$WITH_IMAGE" = "1" ]; then
  echo
  echo "==> 导出后端镜像 photo-club/server:local"
  if docker image inspect photo-club/server:local >/dev/null 2>&1; then
    docker save photo-club/server:local | gzip > "$OUT/server-image.tar.gz"
    echo "  ✔ $OUT/server-image.tar.gz（$(du -h "$OUT/server-image.tar.gz" | cut -f1)）"
  else
    echo "  WARN: 本机没有 photo-club/server:local 镜像，跳过（新机会在 deploy.sh 里自行构建）"
  fi
fi

# ---------------------------------------------------------------------------
# 6) 写对账清单
# ---------------------------------------------------------------------------
echo
echo "==> 写对账清单 manifest.txt"
public_origin="$(grep -E '^PUBLIC_ORIGIN=' .env.production | head -n1 | cut -d= -f2- || true)"
{
  echo "stamp=$STAMP"
  echo "host=$(hostname 2>/dev/null || echo unknown)"
  echo "public_origin=${public_origin:-}"
  echo "migrations_max=${migrations_max:-}"
  echo "tables=${table_count}"
  echo "uploads.files=${upload_files}"
  echo "dump.bytes=${dump_bytes}"
  echo "# 每张表的行数（新机恢复后逐项对账）"
  for t in $tables; do
    n="$(mysql_exec "SELECT COUNT(*) FROM $t" photo_club || echo '?')"
    echo "rows.${t}=${n:-?}"
  done
} > "$OUT/manifest.txt"

sed 's/^/    /' "$OUT/manifest.txt"

# ---------------------------------------------------------------------------
# 7) 校验和与下一步
# ---------------------------------------------------------------------------
echo
echo "==> 校验和"
if command -v sha256sum >/dev/null 2>&1; then
  ( cd "$OUT" && sha256sum ./* 2>/dev/null | grep -v 'manifest.txt' ) | sed 's/^/    /'
fi

echo
echo "=============================================================="
echo " 导出完成：$OUT"
echo "=============================================================="
echo "下一步："
echo "  1) 把整个目录传到新服务器（含 env.production，别走公共网盘）"
echo "     scp -r \"$OUT\" root@新机:/root/"
echo "  2) 新机解压部署包 → 用 --env 传入配置 → 改 PUBLIC_ORIGIN"
echo "  3) 在新机 deploy/ 执行："
echo "     ./restore-data.sh --env /root/$(basename "$OUT")/env.production \\"
echo "                       --dump /root/$(basename "$OUT")/photo_club.sql \\"
echo "                       --uploads /root/$(basename "$OUT")/uploads.tar.gz"
echo "  4) 再执行 ./deploy.sh"
echo
echo "  ★ 新库上不要跑 ./init-seed.sh —— 它会重置种子账号密码。"
echo "  ★ 旧机先别关，保留 7 天用于回滚。"

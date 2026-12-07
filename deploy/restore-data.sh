#!/usr/bin/env bash
# ============================================================================
# 换服务器迁移 · 新机一键恢复
#
# 用法（在新服务器解压后的 deploy/ 目录执行）：
#   ./restore-data.sh --env  /root/migrate/env.production \
#                     --dump /root/migrate/photo_club.sql \
#                     --uploads /root/migrate/uploads.tar.gz
#
#   --env FILE      可选，把导出的 env.production 复制成 .env.production（已存在则不动）
#   --dump FILE     必填，dump-data.sh 导出的 photo_club.sql
#   --uploads FILE  可选，dump-data.sh 导出的 uploads.tar.gz
#   --force         目标库已有数据时仍然恢复（覆盖！默认会拒绝）
#
# 会按顺序做：
#   1) 起 MySQL 并等健康检查
#   2) 安全检查：目标库非空 → 中止（除非 --force）
#   3) 导入 dump（含其自带的 DROP/CREATE，等于整库还原）
#   4) 与 manifest.txt 逐表对账
#   5) 恢复 data/uploads 并修好权限
#   6) 校验应用账号密码是否与 .env.production 一致
#
# 之后必须执行 ./deploy.sh 才会起 API 与 Nginx（迁移按 schema_migrations 自动跳过）。
# ★ 绝不要在新库上跑 ./init-seed.sh —— 它会重置种子账号密码。
# ============================================================================
set -euo pipefail
cd "$(dirname "$0")"

DUMP=""
UPLOADS=""
ENVFILE=""
FORCE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --dump) DUMP="${2:-}"; shift 2 ;;
    --uploads) UPLOADS="${2:-}"; shift 2 ;;
    --env) ENVFILE="${2:-}"; shift 2 ;;
    --force) FORCE=1; shift ;;
    # 注意用 basename：开头已 cd 到脚本所在目录，$0 里的相对路径此时已失效
    -h|--help) sed -n '2,25p' "$(basename "$0")" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "未知参数：$1（--help 查看用法）"; exit 1 ;;
  esac
done

COMPOSE=(docker compose --env-file .env.production -f docker-compose.prod.yml)

echo "=============================================================="
echo " 换机迁移 · 数据恢复"
echo "=============================================================="

command -v docker >/dev/null 2>&1 || { echo "ERROR: 未找到 docker"; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "ERROR: 缺少 docker compose 插件（需要 Compose v2）"; exit 1; }
[ -f docker-compose.prod.yml ] || { echo "ERROR: 当前目录不是 deploy/（缺少 docker-compose.prod.yml）"; exit 1; }

# 配置优先：--env 先落地，后面 compose 才有值可用
if [ -n "$ENVFILE" ]; then
  [ -f "$ENVFILE" ] || { echo "ERROR: 找不到 $ENVFILE"; exit 1; }
  if [ -f .env.production ]; then
    echo "  已存在 .env.production，保持不动（要覆盖请先手动备份并删除）"
  else
    cp "$ENVFILE" .env.production
    chmod 600 .env.production
    echo "  已从 $ENVFILE 复制 .env.production"
  fi
fi

[ -f .env.production ] || {
  echo "ERROR: 缺少 .env.production"
  echo "       用 --env 传入旧机的 env.production，或手工 cp 过来后改 PUBLIC_ORIGIN"
  exit 1
}
chmod 600 .env.production

[ -n "$DUMP" ] || { echo "ERROR: 必须用 --dump 指定 photo_club.sql"; exit 1; }
[ -f "$DUMP" ] || { echo "ERROR: 找不到 $DUMP"; exit 1; }
if [ -n "$UPLOADS" ] && [ ! -f "$UPLOADS" ]; then
  echo "ERROR: 找不到上传包 $UPLOADS"; exit 1
fi

echo "  dump   ：$DUMP（$(du -h "$DUMP" | cut -f1)）"
[ -n "$UPLOADS" ] && echo "  uploads：$UPLOADS（$(du -h "$UPLOADS" | cut -f1)）"
public_origin="$(grep -E '^PUBLIC_ORIGIN=' .env.production | head -n1 | cut -d= -f2- || true)"
echo "  PUBLIC_ORIGIN：${public_origin:-（空！必须填新域名，否则带 Origin 的写请求会被拒绝）}"

# ---------------------------------------------------------------------------
# SQL 执行入口：SQL 作为参数传入，不参与容器 shell 的二次解析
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
# 1) 起 MySQL 并等 healthy
# ---------------------------------------------------------------------------
echo
echo "==> 启动 MySQL"
mkdir -p data/uploads
chmod 755 data/uploads
"${COMPOSE[@]}" up -d mysql

mysql_cid="$("${COMPOSE[@]}" ps -q mysql)"
state="starting"
for _ in $(seq 1 60); do
  state="$(docker inspect -f '{{.State.Health.Status}}' "$mysql_cid" 2>/dev/null || echo starting)"
  [ "$state" = "healthy" ] && break
  sleep 2
done
[ "$state" = "healthy" ] || { echo "ERROR: MySQL 未就绪，看 docker logs photo-club-mysql"; exit 1; }
echo "  ✔ MySQL healthy"

# ---------------------------------------------------------------------------
# 2) 安全检查：目标库非空就拒绝（防手滑覆盖）
# ---------------------------------------------------------------------------
echo
echo "==> 检查目标库是否为空"
mysql_exec "CREATE DATABASE IF NOT EXISTS photo_club CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci" >/dev/null 2>&1 || true

existing="$(mysql_exec "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='photo_club' AND table_name <> 'schema_migrations'" || echo 0)"
existing="$(echo "${existing:-0}" | tr -d '[:space:]')"
if [ "${existing:-0}" -gt 0 ]; then
  reg="$(mysql_exec "SELECT COUNT(*) FROM registrations" photo_club || echo '?')"
  reg="$(echo "${reg:-?}" | tr -d '[:space:]')"
  echo "  目标库已有 ${existing} 张业务表（报名 ${reg:-?} 条）"
  if [ "$FORCE" != "1" ]; then
    echo
    echo "ERROR: 目标库不是空的，恢复会 DROP 并重建全部表，已中止。"
    echo "       确认这台就是新机、现有数据可丢弃时，加 --force 重跑："
    echo "         ./restore-data.sh --dump \"$DUMP\"${UPLOADS:+ --uploads \"$UPLOADS\"} --force"
    exit 1
  fi
  echo "  --force 已指定，继续（现有数据将被覆盖）"
else
  echo "  ✔ 目标库为空，可以安全导入"
fi

# ---------------------------------------------------------------------------
# 3) 导入数据库
# ---------------------------------------------------------------------------
echo
echo "==> 导入数据库（可能需要几十秒到几分钟）"
set +e
"${COMPOSE[@]}" exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot --default-character-set=utf8mb4 photo_club' < "$DUMP"
import_rc=$?
set -e
if [ "$import_rc" -ne 0 ]; then
  echo "ERROR: 导入失败（退出码 $import_rc）。常见原因："
  echo "       · dump 带 GTID 语句而目标库未启用 GTID → 用 dump-data.sh 重新导出（它带 --set-gtid-purged=OFF）"
  echo "       · 磁盘空间不足 → df -h"
  echo "       · MySQL 版本低于源库 → 本项目要求 MySQL 8.0"
  exit 1
fi

# ---------------------------------------------------------------------------
# 4) 校验与逐表对账
# ---------------------------------------------------------------------------
echo
echo "==> 校验导入结果"
tables="$(mysql_exec "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='photo_club'" || echo 0)"
tables="$(echo "${tables:-0}" | tr -d '[:space:]')"
migrations_max="$(mysql_exec "SELECT IFNULL(MAX(version),'-') FROM schema_migrations" photo_club || echo '?')"
migrations_max="$(echo "${migrations_max:-?}" | tr -d '[:space:]')"
reg="$(mysql_exec "SELECT COUNT(*) FROM registrations" photo_club || echo '?')"
reg="$(echo "${reg:-?}" | tr -d '[:space:]')"
users_n="$(mysql_exec "SELECT COUNT(*) FROM users" photo_club || echo '?')"
users_n="$(echo "${users_n:-?}" | tr -d '[:space:]')"
echo "  表数 ${tables} ｜ 迁移 ${migrations_max:-?} ｜ 会员 ${users_n:-?} ｜ 报名 ${reg:-?}"

[ "${tables:-0}" -ge 10 ] || { echo "ERROR: 表数只有 ${tables}，导入明显不完整"; exit 1; }

manifest="$(dirname "$DUMP")/manifest.txt"
if [ -f "$manifest" ]; then
  echo
  echo "==> 与 manifest.txt 对账"
  mismatch=0
  # 用独立的 fd 3 读清单：循环体里会调 docker/mysql，
  # 万一将来某个命令吃了 stdin，用 fd 0 的 while read 会漏行
  while IFS='=' read -r key want <&3; do
    case "$key" in
      rows.*)
        t="${key#rows.}"
        [ -n "$want" ] || continue
        [ "$want" = "?" ] && continue
        got="$(mysql_exec "SELECT COUNT(*) FROM $t" photo_club || echo '?')"
        got="$(echo "${got:-?}" | tr -d '[:space:]')"
        if [ "$got" = "$want" ]; then
          printf '    ✔ %-26s %s\n' "$t" "$got"
        else
          printf '    ✘ %-26s 期望 %s，实际 %s\n' "$t" "$want" "$got"
          mismatch=$((mismatch + 1))
        fi
        ;;
      public_origin)
        echo "    源站 PUBLIC_ORIGIN：${want}（新站应为新域名）"
        ;;
      migrations_max)
        [ "$want" = "$migrations_max" ] || echo "    WARN: 迁移版本不一致（源 $want / 本机 $migrations_max）"
        ;;
    esac
  done 3< "$manifest"
  if [ "$mismatch" -gt 0 ]; then
    echo "  WARN: 有 ${mismatch} 张表行数不一致。源库若在导出后仍有写入，少量差异正常；"
    echo "        差距很大则重新导出再恢复一次。"
  fi
else
  echo "  （dump 同目录没有 manifest.txt，跳过逐项对账）"
fi

# ---------------------------------------------------------------------------
# 5) 恢复上传目录
# ---------------------------------------------------------------------------
echo
echo "==> 恢复上传目录"
if [ -n "$UPLOADS" ]; then
  tar -xzf "$UPLOADS" -C data
  find data/uploads -type d -exec chmod 755 {} + 2>/dev/null || true
  find data/uploads -type f -exec chmod 644 {} + 2>/dev/null || true
  files="$(find data/uploads -type f 2>/dev/null | wc -l | tr -d ' ')"
  echo "  ✔ data/uploads 现有 ${files} 个文件"
  if [ -f "$manifest" ]; then
    want_files="$(grep -E '^uploads\.files=' "$manifest" | cut -d= -f2- || true)"
    if [ -n "${want_files:-}" ] && [ "$want_files" != "$files" ]; then
      echo "  WARN: 源站有 ${want_files} 个文件，本机 ${files} 个（可能缺增量，可再 rsync 一次）"
    fi
  fi
else
  echo "  未提供 --uploads，跳过。若旧站有图片，前台会裂图——请补同步 data/uploads"
fi

# ---------------------------------------------------------------------------
# 6) 校验应用数据库账号（.env 与数据卷初始化密码是否一致）
# ---------------------------------------------------------------------------
echo
echo "==> 校验应用数据库账号"
if "${COMPOSE[@]}" exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_PASSWORD" exec mysql -uphoto -N -B photo_club -e "SELECT 1"' >/dev/null 2>&1; then
  echo "  ✔ photo 账号可登录，密码与 .env.production 一致"
else
  echo "  ✘ photo 账号登录失败：数据卷是用另一套密码初始化的，而 .env.production 是后来才拷来的。"
  # 提示用 heredoc 原样打印：里面既有单引号又有 $，用 echo 转义极易写错，
  # 而这段是给人「照抄粘贴」的，抄错比不提示更糟。
  cat <<'EOS'
    修法 a（保留数据，推荐）：把库内账号密码改成 .env 里的值，进容器执行这一行：
      docker compose --env-file .env.production -f docker-compose.prod.yml exec mysql \
        sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -e "ALTER USER photo@\"%\" IDENTIFIED BY \"$MYSQL_PASSWORD\""'
      （root 密码与应用密码都取自容器环境，粘贴即可，无需手填）
    修法 b（推倒重来，会清空数据）：确认 .env.production 已就位后
      docker compose --env-file .env.production -f docker-compose.prod.yml down
      docker volume rm photo-club-prod_photo_club_mysql_data
      再重新执行本脚本（数据卷会按新密码重新初始化，之后照常恢复数据）
EOS
fi

# ---------------------------------------------------------------------------
echo
echo "=============================================================="
echo " 数据恢复完成"
echo "=============================================================="
echo "下一步："
echo "  ./deploy.sh            # 构建/复用镜像 → 跑迁移（已最新则跳过）→ 起 API 与 Nginx → 自检"
echo "  ./verify.sh            # 容器与接口自检"
echo "  ./check-uploads.sh     # 图片链路诊断"
echo
echo "  ★ 不要执行 ./init-seed.sh —— 它会重置种子账号密码。"
echo "  ★ 域名与 HTTPS 在宝塔完成：站点 + Let's Encrypt + 反代 http://127.0.0.1:8081"
echo "  ★ 旧机先别关，保留 7 天用于回滚。"

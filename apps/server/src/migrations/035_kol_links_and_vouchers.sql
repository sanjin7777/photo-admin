-- 035：商单发布链接 + 结算转账凭证
--
-- 为什么发布链接单独一张表，而不是在 kol_orders 上存一个 url 字段：
--   一张商单经常是「抖音一条 + 小红书一条 + B站一条」，单字段存不下；
--   塞 JSON 数组也行，但那样就没法按平台筛选、也没法给单条链接写备注，
--   而运营复盘时要问的恰恰是「这条单在抖音上的数据怎么样」。
--
-- 为什么凭证存 kol_settlements.voucher_urls（JSON），不建凭证表：
--   凭证是纯附加证据（转账截图），没有独立生命周期，不需要按图查询；
--   最多 6 张，与场景/模特照片一样用 JSON 数组最省事。
--   作废批次不清空凭证：事后追查「当时到底转没转」全靠它。

CREATE TABLE IF NOT EXISTS kol_publish_links (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id BIGINT UNSIGNED NOT NULL,
  platform VARCHAR(32) NOT NULL,
  url VARCHAR(512) NOT NULL,
  note VARCHAR(200) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_kol_link_order (order_id),
  KEY idx_kol_link_platform (platform)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 商单删除时链接随之级联；不加外键的原因是本项目既有表都不建外键
-- （迁移顺序与软删语义会变复杂），这里靠应用层在同一事务里删。
ALTER TABLE kol_settlements
  ADD COLUMN voucher_urls JSON NULL AFTER paid_ref;

-- 回滚（按依赖顺序）：
--   ALTER TABLE kol_settlements DROP COLUMN voucher_urls;
--   DROP TABLE IF EXISTS kol_publish_links;

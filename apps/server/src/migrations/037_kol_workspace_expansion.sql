-- 037 KOL 商务扩展：商单模板 / 沟通记录 / 付费推广 / 待办日程 / 资产库 / 品牌回款
--
-- 这一批是照着同类型开源工具（KOLFlow）的功能面补的，但**表结构不照抄**，差异如下：
--
-- 1. 回款不建「账单」表。一张商单就是一笔应收，回款状态直接落在 kol_orders 上
--    （receipt_status / received_amount_cent / received_at / received_method / receipt_note）。
--    单开一张表会多一次 join，还会引入「一张单两条回款」这种必须再校验的脏数据；
--    保留 received_amount_cent 已经够表达部分回款。
-- 2. 回款（品牌付给公司）与结算（公司付给达人）是两件正交的事，各自落库。
--    不能用商单状态反推任何一方 —— 已完成的单可能一分钱没收到，未完成的单也可能先收了预付款。
-- 3. 沟通记录只增删不编辑。能改就等于能事后美化，真出纠纷时这份记录就没有证明力。
-- 4. 付费推广单独成表：推广费既不是收入也不是抽成基数，而且一单可能在多个平台各投一笔。
-- 5. 商单模板不存达人/品牌/状态/日期：模板复用「投放方式」，人和品牌每次都不同；
--    若能带状态，一键创建就会生成一张「已完成」的单。
-- 6. 资产库记录置换/E 卡商单拿到的实物，saleStatus + 实际卖出价用来算置换单的真实收益
--    ——只看标价是自欺欺人。
--
-- 所有时间列与既有表一致用 DATETIME(3)。外键一律不建（沿用本项目「迁移不建外键」的约定），
-- 引用列只加普通索引。

/* ---------------- 1. 商单模板 ---------------- */

CREATE TABLE IF NOT EXISTS kol_order_templates (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(40) NOT NULL,
  title VARCHAR(80) NOT NULL,
  type ENUM('PAID', 'PAID_PRODUCT', 'EXCHANGE', 'DIRECT', 'ECARD') NOT NULL DEFAULT 'PAID',
  platforms JSON NULL,
  gross_amount_cent BIGINT NOT NULL DEFAULT 0,
  -- NULL = 建单时用所选达人的默认比例；0 是合法值（不抽成），所以不能用 0 表示「未设置」
  commission_bps INT UNSIGNED NULL,
  deliverable VARCHAR(1000) NULL,
  product_name VARCHAR(80) NULL,
  product_value_cent BIGINT NULL,
  note VARCHAR(1000) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uk_kol_tpl_name (name),
  KEY idx_kol_tpl_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

/* ---------------- 2. 沟通记录 ---------------- */

CREATE TABLE IF NOT EXISTS kol_order_comments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id BIGINT UNSIGNED NOT NULL,
  content VARCHAR(1000) NOT NULL,
  -- 作者快照：后台账号改名或停用后，历史记录仍要能显示当时是谁写的
  author_id BIGINT UNSIGNED NULL,
  author_name VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_kol_comment_order (order_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

/* ---------------- 3. 付费推广 ---------------- */

CREATE TABLE IF NOT EXISTS kol_paid_promotions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id BIGINT UNSIGNED NOT NULL,
  platform VARCHAR(16) NOT NULL,
  amount_cent BIGINT NOT NULL DEFAULT 0,
  note VARCHAR(200) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_kol_promo_order (order_id),
  KEY idx_kol_promo_platform (platform)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

/* ---------------- 4. 待办与日程 ---------------- */

CREATE TABLE IF NOT EXISTS kol_todos (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  content VARCHAR(200) NOT NULL,
  priority ENUM('HIGH', 'MEDIUM', 'LOW') NOT NULL DEFAULT 'MEDIUM',
  -- 自由分类（商务/拍摄/交付/催款…），运营自己习惯怎么分就怎么分，不做枚举
  category VARCHAR(20) NOT NULL DEFAULT '其他',
  due_date DATE NOT NULL,
  completed TINYINT(1) NOT NULL DEFAULT 0,
  completed_at DATETIME(3) NULL,
  order_id BIGINT UNSIGNED NULL,
  brand_id BIGINT UNSIGNED NULL,
  note VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_kol_todo_due (due_date, completed),
  KEY idx_kol_todo_order (order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

/* ---------------- 5. 资产库 ---------------- */

CREATE TABLE IF NOT EXISTS kol_assets (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_name VARCHAR(80) NOT NULL,
  -- 品牌报价（标价），不等于真实收益：真实收益看 sold_amount_cent
  product_value_cent BIGINT NOT NULL DEFAULT 0,
  image_urls JSON NULL,
  order_id BIGINT UNSIGNED NULL,
  kol_id BIGINT UNSIGNED NULL,
  brand_id BIGINT UNSIGNED NULL,
  -- 快照：商单改名或达人/品牌被软删后，资产列表仍要能显示来源
  order_no_snapshot VARCHAR(32) NULL,
  brand_name_snapshot VARCHAR(80) NULL,
  kol_nickname_snapshot VARCHAR(64) NULL,
  sale_status ENUM('KEEP', 'SOLD') NOT NULL DEFAULT 'KEEP',
  sold_amount_cent BIGINT NULL,
  sold_date DATE NULL,
  note VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_kol_asset_status (sale_status),
  KEY idx_kol_asset_order (order_id),
  KEY idx_kol_asset_brand (brand_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

/* ---------------- 6. 商单回款列 ---------------- */

ALTER TABLE kol_orders
  ADD COLUMN receipt_status ENUM('PENDING', 'PARTIAL', 'RECEIVED', 'WAIVED') NOT NULL DEFAULT 'PENDING' AFTER net_amount_cent,
  ADD COLUMN received_amount_cent BIGINT NOT NULL DEFAULT 0 AFTER receipt_status,
  ADD COLUMN received_at VARCHAR(32) NULL AFTER received_amount_cent,
  ADD COLUMN received_method VARCHAR(32) NULL AFTER received_at,
  ADD COLUMN receipt_note VARCHAR(200) NULL AFTER received_method,
  ADD KEY idx_kol_order_receipt (receipt_status, accept_date);

-- 历史单不回填：已有 16 张演示/测试单，默认 PENDING（未回款）是唯一诚实的默认值。
-- 若线上已有真实完成的单并确认已收款，由运营在「品牌回款」页逐笔登记，不要在这里猜。

-- 回滚（按依赖顺序）：
--   ALTER TABLE kol_orders DROP KEY idx_kol_order_receipt,
--     DROP COLUMN receipt_note, DROP COLUMN received_method, DROP COLUMN received_at,
--     DROP COLUMN received_amount_cent, DROP COLUMN receipt_status;
--   DROP TABLE IF EXISTS kol_assets;
--   DROP TABLE IF EXISTS kol_todos;
--   DROP TABLE IF EXISTS kol_paid_promotions;
--   DROP TABLE IF EXISTS kol_order_comments;
--   DROP TABLE IF EXISTS kol_order_templates;

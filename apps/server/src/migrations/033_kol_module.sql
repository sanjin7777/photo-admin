-- ============================================================================
-- 033 KOL 商务（独立业务分区）
--
-- 背景：摄影会之外还有一条 KOL 商务业务——品牌付钱找达人做投放，公司按比例
--   抽成后把净额付给达人。这条业务与摄影会报名系统是两码事，因此：
--
--   1. **不共账本**：这里是真金白银（列名 `*_cent` 就是分），
--      绝不复用 domain/ledger.ts 那套「积分账本」。积分账本是全站对账口径
--      （available_cent 存的是积分），商单结算混进去口径必乱。
--   2. **不共用户**：达人不是本站会员。kol_profiles.user_id 现在为空，
--      将来做达人自助端时才填。
--   3. **金额全部快照**：商单落库时把「品牌名 / 达人昵称 / 抽成比例 / 抽成额 / 净额」
--      全部固化，之后改品牌名或改档案不追溯历史单——与场次保存场地快照同理。
--
-- 表结构共 5 张，全部 kol_ 前缀，与既有表零外键耦合（唯一软引用是 model_id）。
--
-- ---------------------------------------------------------------------------
-- 分成算法（三列如何保持一致）
--
--   commission_amount_cent = ROUND(gross_amount_cent * commission_bps / 10000)
--   net_amount_cent        = gross_amount_cent - commission_amount_cent
--
-- 三条不变量，改代码时必须守住：
--   ① 净额用**减法**得出，不是再乘一次 (1 - 比例)。两边各自取整会差 1 分，
--      commission + net === gross 这条恒等式必须永远成立，否则对账永远差一分。
--   ② 批次汇总是**逐单求和**，不是对总额重新按比例算。不同单的比例可能不同
--      （品牌返点不一样），对总额算一次比例必然错。
--   ③ 比例存**万分比整数**（0..10000），不存 0..1 浮点。这个数要参与真实金额乘法，
--      浮点落库会出现 0.30000000000000004 这类值（海报旋转角存整数也是这个理由）。
--
-- ---------------------------------------------------------------------------
-- 为什么结算要「批次 + 明细」两张表，而不是在商单上挂一个 settlement_id
--
--   结算单是财务凭证。一旦生成，就必须保留「当时包含哪几张单、每张多少钱」，
--   即使这个批次后来被作废。单列方案一作废就丢了这段历史，事后再也说不清
--   「上个月那笔 8000 到底是哪三张单凑的」。明细表还能存进入批次时的净额快照，
--   商单事后被改也不影响已确认的金额。
--
-- ---------------------------------------------------------------------------
-- 回滚思路：本迁移只新增表，不修改任何既有表，摄影会业务完全不受影响。
--   回滚按依赖顺序删表即可（先明细后主表）：
--     DROP TABLE IF EXISTS kol_settlement_orders;
--     DROP TABLE IF EXISTS kol_settlements;
--     DROP TABLE IF EXISTS kol_orders;
--     DROP TABLE IF EXISTS kol_profiles;
--     DROP TABLE IF EXISTS kol_brands;
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 品牌
-- ---------------------------------------------------------------------------
-- 刻意**不存** total_orders / total_income 这类统计列：参考实现（KOLFlow）在
-- Brand 上存了这两个值，是最容易漂移的设计——改一张单要记得回写品牌表，
-- 漏一次就永久对不上。这里全部改为查询时现算。
CREATE TABLE IF NOT EXISTS kol_brands (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name       VARCHAR(120) NOT NULL COMMENT '品牌名（唯一，防止同一品牌录成两条）',
  industry   VARCHAR(60) DEFAULT NULL COMMENT '所属行业',
  contacts   JSON DEFAULT NULL COMMENT '对接人数组 [{name,phone,note}]，换过人全部留着',
  note       VARCHAR(500) DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  -- 软删：品牌停用后，历史商单仍要能显示它的名字
  deleted_at DATETIME(3) DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_kol_brand_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='KOL 商务：合作品牌档案';

-- ---------------------------------------------------------------------------
-- 达人档案
-- ---------------------------------------------------------------------------
-- 为什么不直接在 model_profiles 上加字段：模特是摄影会侧的身份，KOL 是商务侧的
-- 身份，两边会各自演进（模特要加三围/肖像授权，KOL 要加银行卡/税率）。
-- 共用一张表，最后会变成两边都不敢改。建档时从模特库**一次性带入**即可。
CREATE TABLE IF NOT EXISTS kol_profiles (
  id                     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  -- 软引用模特库，仅作溯源；**刻意不加外键**：模特被删不该挡住历史达人档案
  model_id               BIGINT UNSIGNED DEFAULT NULL COMMENT '从模特库带入的来源 id（仅溯源，不实时同步）',
  nickname               VARCHAR(64) NOT NULL COMMENT '达人称谓（对外展示用，建单时快照到商单）',
  real_name              VARCHAR(64) DEFAULT NULL,
  phone                  VARCHAR(32) DEFAULT NULL,
  avatar_url             VARCHAR(512) DEFAULT NULL,
  socials                JSON DEFAULT NULL COMMENT '社交账号 [{platform,account,url}]',
  -- NULL = 未设置（建单时必须显式填）；0 = 不抽成，是合法配置。两者不能混为一谈
  default_commission_bps INT UNSIGNED DEFAULT NULL COMMENT '默认分成比例（万分比）；NULL=未设置，0=不抽成',
  settle_mode            ENUM('PERSONAL','COMPANY') NOT NULL DEFAULT 'PERSONAL' COMMENT '收款主体：个人劳务 / 公司对公',
  bank_info              VARCHAR(300) DEFAULT NULL COMMENT '收款信息（敏感：仅 admin:kol:sensitive 可读）',
  tax_note               VARCHAR(300) DEFAULT NULL COMMENT '税务备注（敏感）',
  status                 ENUM('ACTIVE','PAUSED') NOT NULL DEFAULT 'ACTIVE' COMMENT 'PAUSED 仅暂停新合作，历史单照常可查',
  note                   VARCHAR(500) DEFAULT NULL,
  -- 将来的达人自助端用；现在留空，不做任何登录逻辑
  user_id                BIGINT UNSIGNED DEFAULT NULL COMMENT '达人自助登录用（当前阶段恒为 NULL）',
  created_at             DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at             DATETIME(3) DEFAULT NULL,
  PRIMARY KEY (id),
  -- 一个模特只能带入一次，避免同一人建出两份档案（NULL 不参与唯一约束，所以未带入的互不冲突）
  UNIQUE KEY uk_kol_profile_model (model_id),
  UNIQUE KEY uk_kol_profile_user (user_id),
  KEY idx_kol_profile_status (status),
  KEY idx_kol_profile_nickname (nickname)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='KOL 商务：达人档案（与模特库一次性带入、之后各自独立）';

-- ---------------------------------------------------------------------------
-- 商单
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS kol_orders (
  id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_no              VARCHAR(32) NOT NULL COMMENT '单号 KOL-YYYY-0001',
  kol_id                BIGINT UNSIGNED NOT NULL,
  brand_id              BIGINT UNSIGNED NOT NULL,
  -- 快照列：改档案昵称 / 改品牌名都不追溯历史单
  kol_nickname_snapshot VARCHAR(64) NOT NULL COMMENT '建单时的达人昵称快照',
  brand_name_snapshot   VARCHAR(120) NOT NULL COMMENT '建单时的品牌名快照',
  title                 VARCHAR(200) NOT NULL COMMENT '商单标题 / 内容简述',
  type                  ENUM('PAID','PAID_PRODUCT','EXCHANGE','DIRECT','ECARD') NOT NULL DEFAULT 'PAID'
                        COMMENT 'PAID 付费 / PAID_PRODUCT 费用+产品 / EXCHANGE 置换 / DIRECT 直发 / ECARD 电子卡',
  status                ENUM('IN_PROGRESS','DELIVERED','COMPLETED','CANCELLED') NOT NULL DEFAULT 'IN_PROGRESS'
                        COMMENT '比参考实现多一个 DELIVERED：区分「达人没交」与「品牌没付」',
  platforms             JSON DEFAULT NULL COMMENT '投放平台数组',
  deliverable           TEXT COMMENT '交付要求 / 交付物说明',
  gross_amount_cent     BIGINT NOT NULL DEFAULT 0 COMMENT '品牌支付总额（分）',
  commission_bps        INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '分成比例（万分比），建单时固化',
  commission_amount_cent BIGINT NOT NULL DEFAULT 0 COMMENT '抽成额（分）= ROUND(gross * bps / 10000)',
  -- 用减法得出，保证 commission + net === gross 恒成立
  net_amount_cent       BIGINT NOT NULL DEFAULT 0 COMMENT '应付达人净额（分）= gross - commission',
  accept_date           DATE DEFAULT NULL COMMENT '接单日',
  submit_date           DATE DEFAULT NULL COMMENT '交付日',
  product_name          VARCHAR(200) DEFAULT NULL COMMENT '置换 / 费用+产品 的产品名',
  product_value_cent    BIGINT DEFAULT NULL COMMENT '产品成本（分），仅记录，不参与分成',
  note                  VARCHAR(1000) DEFAULT NULL,
  created_at            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uk_kol_order_no (order_no),
  KEY idx_kol_order_kol (kol_id, status),
  KEY idx_kol_order_brand (brand_id),
  -- 结算捞单的主查询：某达人某状态下按接单日排序
  KEY idx_kol_order_settle (kol_id, status, accept_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='KOL 商务：商单';

-- ---------------------------------------------------------------------------
-- 结算批次
-- ---------------------------------------------------------------------------
-- 按「达人 + 期间」成批，不是一张单结一次：真实流程是月底给某达人打一笔款。
CREATE TABLE IF NOT EXISTS kol_settlements (
  id                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  settle_no             VARCHAR(32) NOT NULL COMMENT '结算单号 JS-YYYY-MM-K001',
  kol_id                BIGINT UNSIGNED NOT NULL,
  kol_nickname_snapshot VARCHAR(64) NOT NULL COMMENT '生成批次时的达人昵称快照',
  period_start          DATE NOT NULL COMMENT '结算期间起（含）',
  period_end            DATE NOT NULL COMMENT '结算期间止（含）',
  gross_amount_cent     BIGINT NOT NULL DEFAULT 0 COMMENT '期间总额（分），逐单求和',
  commission_amount_cent BIGINT NOT NULL DEFAULT 0 COMMENT '抽成合计（分），逐单求和',
  net_amount_cent       BIGINT NOT NULL DEFAULT 0 COMMENT '应付合计（分），逐单求和',
  order_count           INT UNSIGNED NOT NULL DEFAULT 0,
  status                ENUM('DRAFT','CONFIRMED','PAID','VOID') NOT NULL DEFAULT 'DRAFT'
                        COMMENT 'DRAFT 待确认 / CONFIRMED 已确认 / PAID 已打款 / VOID 已作废',
  paid_at               DATETIME(3) DEFAULT NULL,
  paid_by               BIGINT UNSIGNED DEFAULT NULL COMMENT '打款登记人',
  paid_method           VARCHAR(32) DEFAULT NULL COMMENT '银行卡 / 支付宝 / 微信等',
  paid_ref              VARCHAR(128) DEFAULT NULL COMMENT '转账流水号',
  remark                VARCHAR(500) DEFAULT NULL,
  created_at            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uk_kol_settle_no (settle_no),
  KEY idx_kol_settle_kol (kol_id, status),
  KEY idx_kol_settle_period (period_start, period_end)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='KOL 商务：结算批次';

-- ---------------------------------------------------------------------------
-- 结算明细（批次 ↔ 商单）
-- ---------------------------------------------------------------------------
-- net_amount_cent 是**进入批次时**的净额快照：商单事后被改，已确认的批次金额不动。
CREATE TABLE IF NOT EXISTS kol_settlement_orders (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  settlement_id    BIGINT UNSIGNED NOT NULL,
  order_id         BIGINT UNSIGNED NOT NULL,
  net_amount_cent  BIGINT NOT NULL DEFAULT 0 COMMENT '进入批次时的净额快照（分）',
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  -- 同一张单在同一批次里只能出现一次（重复捞单直接由唯一键挡住）
  UNIQUE KEY uk_kol_settle_order (settlement_id, order_id),
  KEY idx_kol_settle_order_order (order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='KOL 商务：结算批次明细（含金额快照）';

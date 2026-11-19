-- ============================================================================
-- 032 同场次内更换时间段（改期留痕）
--
-- 背景：用户报了 A 场次的「第1时段」，临时有事想挪到「第2时段」。此前唯一
--   出路是「取消 → 等退款 → 重新报名」，对非会员意味着两笔线下收退款、对会员
--   意味着一次退款审核，运营与用户都嫌麻烦。
--
-- 关键事实（决定了这件事能做得很轻）：event_prices 的唯一键是
--   uk_event_level(event_id, level) —— **价格按场次定，不按时间段定**。
--   所以同场次内换时段，金额必然不变：不动账本、不生成退款单、不用退券重发。
--   实现就是一条 UPDATE registrations SET session_id = ? 加两次容量条件更新。
--
-- 变更：registrations 增加三列，全部只用于留痕与限次，不参与资金/状态语义。
--   · session_switch_count  INT UNSIGNED NOT NULL DEFAULT 0
--       累计改期次数。自助改期上限 MAX_SESSION_SWITCH_SELF=3（防反复占位挤人），
--       后台代改也累加但不受限。存量默认 0。
--   · prev_session_id       BIGINT UNSIGNED NULL
--       改期前所在的时段。只留最近一次——回答「他从哪挪来的」够用了；
--       要完整轨迹去 audit_logs 查 REGISTRATION_SESSION_SWITCH，那里逐次留痕。
--       **刻意不加外键**：时段可能被运营删掉（无报名时允许删），
--       加外键会让「删时段」被历史改期记录挡住。
--   · session_switched_at   DATETIME(3) NULL
--       最近一次改期时间。从未改过为 NULL，前台据此决定要不要显示「已改期」标记。
--
-- 为什么不用一张 registration_session_switches 流水表：改期不涉及钱，
--   审计表已经逐次记录了 before/after 的 sessionId 与操作人，再建一张表
--   等于把同一份事实存两处，日后必然对不上。
--
-- 并发与一致性：改期在事务内按 events → event_sessions → registrations
--   顺序加锁，先占新位（条件 UPDATE capacity_used + 1 WHERE capacity_used < capacity）
--   再放旧位，绝不反过来——反过来会出现「旧位已放、新位没抢到」的空窗，白丢一个名额。
--
-- 回滚思路：三列均为纯留痕列，无资金 / 状态语义，直接删除即可，无需平账：
--   ALTER TABLE registrations
--     DROP COLUMN session_switch_count,
--     DROP COLUMN prev_session_id,
--     DROP COLUMN session_switched_at;
--   （删除后改期功能需同时下线，否则服务端写这三列会报错。）
-- ============================================================================

ALTER TABLE registrations
  ADD COLUMN session_switch_count INT UNSIGNED NOT NULL DEFAULT 0
    COMMENT '累计更换时间段次数（自助上限 3 次，后台代改不限）' AFTER cancel_reason,
  ADD COLUMN prev_session_id BIGINT UNSIGNED NULL
    COMMENT '改期前所在时段 id（只留最近一次，完整轨迹见 audit_logs）' AFTER session_switch_count,
  ADD COLUMN session_switched_at DATETIME(3) NULL
    COMMENT '最近一次改期时间；从未改期为 NULL' AFTER prev_session_id;
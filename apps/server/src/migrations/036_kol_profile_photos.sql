-- 达人档案：照片墙
--
-- 原来只有 avatar_url 一个字段，模卡导出只能用一张图。
-- 改为 photo_urls JSON 数组（最多 6 张），avatar_url 保留作封面（= photo_urls[0]）：
-- · 列表、商单、审计里到处在用 avatarUrl，一次性全改接口面太大；
-- · 老数据 AVATAR 有值而 photo_urls 为空时，读取侧按单张兜底。
--
-- 不加外键、不建关联表：照片是档案的属性，没有独立生命周期，
-- 也不需要按照片反查档案。

ALTER TABLE kol_profiles
  ADD COLUMN photo_urls JSON NULL AFTER avatar_url;

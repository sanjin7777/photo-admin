-- 034: 新增 KOL运营（KOL_OPERATOR）后台身份
--
-- 为什么加这个角色：
--   有了「摄影会」与「KOL 商务」两个独立工作台之后，会出现只管 KOL 的同事。
--   用 OPERATOR 顶替不行 —— 那会顺带给出场次、报名、投票权限，等于把摄影会那半边也打开了；
--   用 ADMIN 更不行 —— 那是全场最高权限。
--   所以单独一个只含 admin:kol:read / admin:kol:write 的身份，
--   登录后落在 KOL 工作台且不显示切换器，边界最清楚。
--
-- 为什么要单独一个迁移改 ENUM：
--   MySQL 的 ENUM 加值必须 ALTER TABLE，006_admin_role_enum.sql 已有先例；
--   直接把新值写进 001 对已上线的库不生效。
--
-- 回滚：先 DELETE FROM admin_roles WHERE role = 'KOL_OPERATOR';
--       再 ALTER TABLE admin_roles MODIFY COLUMN role ENUM('MODEL','OPERATOR','FINANCE','ADMIN','SUPER_ADMIN') NOT NULL;

ALTER TABLE admin_roles
  MODIFY COLUMN role ENUM('MODEL','OPERATOR','FINANCE','KOL_OPERATOR','ADMIN','SUPER_ADMIN') NOT NULL
  COMMENT '后台身份；KOL_OPERATOR 仅覆盖 KOL 商务分区';

-- ENUM 变更在严格模式下若出现空值会被写成 ''；这里清掉任何历史脏数据（与 006 同样的收尾）
DELETE FROM admin_roles WHERE role = '';

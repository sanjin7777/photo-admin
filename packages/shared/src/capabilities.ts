/**
 * 能力（capability）常量与「等级/后台身份 → 能力」的唯一映射。
 *
 * 安全边界：
 * 1. 后端接口按 capability 判定，禁止散落 `if (level === 'VIP')`；
 * 2. 前端复用同一份能力清单，但**只用于渲染**，不构成安全边界；
 * 3. 等级由服务端按有效期实时计算后传入，不信任 token 中的角色声明。
 */
import { BACKEND_ROLES, type BackendRole, type MemberLevel } from './roles';

export const CAPABILITIES = [
  'event:public:view',
  'event:vip:view',
  'event:svip:view',
  'model:public:view',
  'registration:create',
  'registration:special:create',
  'registration:cancel:self',
  'refund:request:self',
  'balance:read:self',
  'vote:result:read',
  'vote:cast',
  /**
   * 查看「登记中的场次」都有谁登记了（仅昵称，不含微信号）。
   * 属于社交向权益，只给 SVIP；不含任何可联系到本人的标识。
   */
  'event:participants:view',
  'model:self:write',
  'admin:event:write',
  'admin:model:write',
  /** 场景库：拍摄场地档案的增删改（点4） */
  'admin:scene:write',
  'admin:registration:write',
  'admin:refund:review',
  'admin:balance:adjust:request',
  /** 重置用户密码：仅管理员与运维账号可用 */
  'admin:user:reset-password',
  'admin:membership:grant',
  'admin:membership:revoke',
  'admin:vote:write',
  'admin:vote:publish',
  /** 后台上传图片（场次海报、当日服装、投票方案图） */
  'admin:media:upload',
  /** 注册邀请码：查看列表 / 批量生成与作废 */
  'admin:invite:read',
  'admin:invite:write',
  'admin:audit:read',
  /** 权限变更日志（授予/撤销会员、角色调整）——比审计更敏感，单独一个能力 */
  'admin:permission:log:read',
  'admin:export',
  'admin:system:config',
  /**
   * KOL 商务（独立业务分区，与摄影会数据完全隔离）。
   * read / write 给 ADMIN + OPERATOR；settle 与 sensitive 初期只给 ADMIN——
   * 沿用「运营不碰钱」的既有分工：运营负责谈单录单，打款确认与银行卡信息不给。
   */
  'admin:kol:read',
  'admin:kol:write',
  'admin:kol:settle',
  'admin:kol:sensitive',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** 游客：仅公开内容 */
const GUEST: readonly Capability[] = ['event:public:view', 'model:public:view'];

/** 注册用户（level=NONE 但已登录） */
const REGISTERED: readonly Capability[] = [
  ...GUEST,
  'registration:create',
  'registration:cancel:self',
  'refund:request:self',
  'balance:read:self',
];

/** 各有效等级的**完整**能力集（已含继承），避免运行时合并出错 */
export const LEVEL_CAPABILITIES: Readonly<Record<MemberLevel, readonly Capability[]>> = {
  NONE: REGISTERED,
  VIP: [...REGISTERED, 'event:vip:view', 'registration:special:create'],
  SVIP: [
    ...REGISTERED,
    'event:vip:view',
    'registration:special:create',
    'event:svip:view',
    'vote:cast',
    'vote:result:read',
    'event:participants:view',
  ],
};

/**
 * 后台身份能力集；与等级正交，取并集。
 *
 * 权限边界：
 * - ADMIN 是**日常业务最高权限**：场次/模特/报名/投票/会员/财务全权，
 *   但**不碰系统区**（审计日志、权限日志、脱敏导出、系统配置一律没有）；
 * - SUPER_ADMIN 面向运维：独占系统区四项能力，账号不出现在用户列表、也不能在后台创建；
 * - OPERATOR 不碰钱与会员；FINANCE 只管钱；MODEL 只维护自己的资料。
 */
export const BACKEND_ROLE_CAPABILITIES: Readonly<Record<BackendRole, readonly Capability[]>> = {
  MODEL: ['model:self:write'],
  OPERATOR: [
    'admin:event:write',
    'admin:model:write',
    'admin:scene:write',
    'admin:registration:write',
    'admin:vote:write',
    'admin:vote:publish',
    'admin:media:upload',
    /** KOL 商务：运营负责谈单录单，但没有结算确认与敏感信息权限 */
    'admin:kol:read',
    'admin:kol:write',
  ],
  FINANCE: [
    'admin:refund:review',
    'admin:balance:adjust:request',
  ],
  /**
   * KOL运营：只做 KOL 商务这一个分区。
   * 刻意不给任何摄影会能力点 —— 登录后直接落在 KOL 工作台，顶部不出现切换器。
   */
  KOL_OPERATOR: [
    'admin:kol:read',
    'admin:kol:write',
  ],
  ADMIN: [
    'admin:event:write',
    'admin:model:write',
    'admin:scene:write',
    'admin:registration:write',
    'admin:refund:review',
    'admin:balance:adjust:request',
    'admin:user:reset-password',
    'admin:membership:grant',
    'admin:membership:revoke',
    'admin:vote:write',
    'admin:vote:publish',
    'admin:media:upload',
    'admin:invite:read',
    'admin:invite:write',
    'admin:kol:read',
    'admin:kol:write',
    'admin:kol:settle',
    'admin:kol:sensitive',
  ],
  SUPER_ADMIN: [
    'admin:event:write',
    'admin:model:write',
    'admin:scene:write',
    'admin:registration:write',
    'admin:refund:review',
    'admin:balance:adjust:request',
    'admin:user:reset-password',
    'admin:membership:grant',
    'admin:membership:revoke',
    'admin:vote:write',
    'admin:vote:publish',
    'admin:media:upload',
    'admin:invite:read',
    'admin:invite:write',
    'admin:kol:read',
    'admin:kol:write',
    'admin:kol:settle',
    'admin:kol:sensitive',
    'admin:audit:read',
    'admin:permission:log:read',
    'admin:export',
    'admin:system:config',
  ],
};

/** 只有运维级超级管理员才有的能力（系统区四项，管理员一律没有） */
export const SUPER_ADMIN_ONLY_CAPABILITIES: readonly Capability[] = [
  'admin:audit:read',
  'admin:permission:log:read',
  'admin:export',
  'admin:system:config',
];

/** 供服务端 /me/capabilities 使用的入参；level 必须是「按 now 计算后的有效等级」 */
export interface CapabilityContext {
  authenticated: boolean;
  level: MemberLevel;
  backendRoles: readonly BackendRole[];
}

export function capabilitiesFor(ctx: CapabilityContext): ReadonlySet<Capability> {
  const result = new Set<Capability>();
  const base: readonly Capability[] = ctx.authenticated
    ? LEVEL_CAPABILITIES[ctx.level]
    : GUEST;
  base.forEach((c) => result.add(c));
  if (ctx.authenticated) {
    for (const role of ctx.backendRoles) {
      if (!(BACKEND_ROLES as readonly string[]).includes(role)) continue;
      BACKEND_ROLE_CAPABILITIES[role].forEach((c) => result.add(c));
    }
  }
  return result;
}

export function can(capabilities: ReadonlySet<string>, required: Capability): boolean {
  return capabilities.has(required);
}

export function canAll(capabilities: ReadonlySet<string>, required: readonly Capability[]): boolean {
  return required.every((c) => capabilities.has(c));
}

/** 任一能力即可（OR 语义）：用于「多岗位共用一个读接口」的场景，如选人下拉 */
export function canAny(capabilities: ReadonlySet<string>, required: readonly Capability[]): boolean {
  return required.some((c) => capabilities.has(c));
}

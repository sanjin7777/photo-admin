import type { Capability } from '@photo/shared';

/**
 * 后台的「工作台」划分。
 *
 * 为什么要在路由之上再加一层工作台：
 *   摄影会与 KOL 商务是两条互不相干的业务线（客户不同、钱不同、人不同），
 *   把它们的菜单平铺在同一个侧边栏里，运营每天要在一堆无关项里找入口，
 *   而且 KOL 的单据和摄影会的报名长得完全不一样，混在一个列表心智里容易点错。
 *
 * 规则（用户定的）：
 *   - 两个分区各有自己的菜单；
 *   - 账号同时具备两边能力 → 顶部出现切换器，可来回切；
 *   - 只有一边 → 登录后直接落到那一边，不显示切换器（少一个永远用不到的按钮）。
 */
export type WorkspaceKey = 'photo' | 'kol';

export interface WorkspaceDef {
  key: WorkspaceKey;
  label: string;
  /** 只有这个分区的账号登录后的落地页 */
  home: string;
  /**
   * 命中其中任意一个能力点即视为「拥有该分区」。
   * 用「任意」而不是「全部」：运营只有写权限没有审计权限，也照样属于这个分区。
   */
  anyOf: readonly Capability[];
  /** 侧边栏顶部的一句话说明，让切换后的归属一眼可见 */
  hint: string;
}

/**
 * 顺序即切换器的显示顺序：摄影会在前，因为它是主业务，KOL 是后加的。
 */
export const WORKSPACES: readonly WorkspaceDef[] = [
  {
    key: 'photo',
    label: '摄影会',
    home: '/',
    hint: '场次 · 报名 · 会员 · 财务',
    anyOf: [
      'admin:event:write',
      'admin:model:write',
      'admin:scene:write',
      'admin:registration:write',
      'admin:vote:write',
      'admin:vote:publish',
      'admin:membership:grant',
      'admin:invite:read',
      'admin:refund:review',
      'admin:balance:adjust:request',
      'admin:audit:read',
      'admin:export',
    ],
  },
  {
    key: 'kol',
    label: 'KOL 商务',
    home: '/kol',
    hint: '品牌 · 达人 · 商单 · 结算',
    anyOf: ['admin:kol:read', 'admin:kol:write', 'admin:kol:settle', 'admin:kol:sensitive'],
  },
];

/** 该账号拥有的工作台（保持 WORKSPACES 里的顺序） */
export function workspacesOf(can: (c: Capability) => boolean): WorkspaceDef[] {
  return WORKSPACES.filter((w) => w.anyOf.some((c) => can(c)));
}

/** 路径属于哪个工作台；KOL 的全部挂在 /kol 下，其余都算摄影会 */
export function workspaceOfPath(path: string): WorkspaceKey {
  return path === '/kol' || path.startsWith('/kol/') ? 'kol' : 'photo';
}

/**
 * 登录后的落地页。
 *
 * 只有一个分区就直接进那个分区；两边都有则回到统一入口 '/'（概览），
 * 让用户从「今天要处理什么」开始，而不是被随机丢进某条业务线。
 */
export function landingOf(can: (c: Capability) => boolean): string {
  const list = workspacesOf(can);
  if (list.length === 1) return list[0]!.home;
  return '/';
}

/** 仅此一个可切换的工作台时才显示切换器（用户要求：单边账号不显示） */
export function shouldShowSwitcher(can: (c: Capability) => boolean): boolean {
  return workspacesOf(can).length > 1;
}

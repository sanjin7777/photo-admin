import { createRouter, createWebHistory } from 'vue-router';
import type { Capability } from '@photo/shared';
import { useSessionStore } from '../stores/session';
import { tokens } from '../api';
import AdminLayout from '../layouts/AdminLayout.vue';
import { landingOf, workspaceOfPath, type WorkspaceKey } from '../utils/workspace';

/**
 * 菜单与路由同一份 meta.capabilities，避免「菜单能看、接口 403」。
 *
 * 权限边界（详见 @photo/shared/capabilities）：
 *   MODE         —— 无后台菜单
 *   OPERATOR     —— 场次、报名、投票、KOL
 *   KOL_OPERATOR —— 只有 KOL 商务
 *   FINANCE      —— 财务与退款
 *   ADMIN        —— 场次、报名、财务、投票、会员、邀请码、KOL（日常最高权限）
 *   运维账号      —— 独占「权限与治理」，不在界面体现
 *
 * workspace 字段决定这条菜单归哪个工作台：侧边栏只渲染当前工作台的项，
 * 两边都有权限的账号靠顶部切换器换台（见 utils/workspace.ts）。
 */
export interface AdminMenu {
  to: string;
  label: string;
  group: string;
  capabilities: Capability[];
  workspace: WorkspaceKey;
}

export const adminMenus: AdminMenu[] = [
  { to: '/', label: '概览', group: '总览', capabilities: [] as Capability[], workspace: 'photo' },
  { to: '/cockpit', label: '驾驶舱', group: '总览', capabilities: [] as Capability[], workspace: 'photo' },
  { to: '/events', label: '场次管理', group: '运营', capabilities: ['admin:event:write'] as Capability[], workspace: 'photo' },
  { to: '/models', label: '模特管理', group: '运营', capabilities: ['admin:model:write'] as Capability[], workspace: 'photo' },
  { to: '/scenes', label: '场景管理', group: '运营', capabilities: ['admin:scene:write'] as Capability[], workspace: 'photo' },
  { to: '/registrations', label: '报名管理', group: '运营', capabilities: ['admin:registration:write'] as Capability[], workspace: 'photo' },
  { to: '/votes', label: '服装投票', group: '运营', capabilities: ['admin:vote:write'] as Capability[], workspace: 'photo' },
  { to: '/members', label: '用户管理', group: '运营', capabilities: ['admin:membership:grant'] as Capability[], workspace: 'photo' },
  { to: '/invite-codes', label: '邀请码', group: '运营', capabilities: ['admin:invite:read'] as Capability[], workspace: 'photo' },
  { to: '/coupons', label: '优惠券', group: '运营', capabilities: ['admin:membership:grant'] as Capability[], workspace: 'photo' },
  { to: '/finance', label: '财务与退款', group: '财务', capabilities: ['admin:refund:review'] as Capability[], workspace: 'photo' },
  { to: '/governance', label: '权限与治理', group: '系统', capabilities: ['admin:audit:read'] as Capability[], workspace: 'photo' },

  /* ---------------- KOL 商务 ---------------- */
  { to: '/kol', label: '商务概览', group: '总览', capabilities: ['admin:kol:read'] as Capability[], workspace: 'kol' },
  { to: '/kol/analytics', label: '数据统计', group: '总览', capabilities: ['admin:kol:read'] as Capability[], workspace: 'kol' },
  { to: '/kol/orders', label: '商单管理', group: '业务', capabilities: ['admin:kol:read'] as Capability[], workspace: 'kol' },
  { to: '/kol/templates', label: '商单模板', group: '业务', capabilities: ['admin:kol:read'] as Capability[], workspace: 'kol' },
  { to: '/kol/brands', label: '品牌管理', group: '业务', capabilities: ['admin:kol:read'] as Capability[], workspace: 'kol' },
  { to: '/kol/kols', label: '达人档案', group: '业务', capabilities: ['admin:kol:read'] as Capability[], workspace: 'kol' },
  { to: '/kol/receipts', label: '品牌回款', group: '结算', capabilities: ['admin:kol:read'] as Capability[], workspace: 'kol' },
  { to: '/kol/settlements', label: '结算管理', group: '结算', capabilities: ['admin:kol:read'] as Capability[], workspace: 'kol' },
  { to: '/kol/todos', label: '待办与日程', group: '日程', capabilities: ['admin:kol:read'] as Capability[], workspace: 'kol' },
  { to: '/kol/assets', label: '资产库', group: '日程', capabilities: ['admin:kol:read'] as Capability[], workspace: 'kol' },
];

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/login', component: () => import('../views/LoginView.vue'), meta: { public: true, title: '登录' } },
    { path: '/403', component: () => import('../views/ForbiddenView.vue'), meta: { public: true, title: '无权限' } },
    {
      path: '/', component: AdminLayout,
      children: [
        { path: '', component: () => import('../views/DashboardView.vue'), meta: { title: '概览', workspace: 'photo' } },
        { path: 'cockpit', component: () => import('../views/CockpitView.vue'), meta: { title: '驾驶舱', workspace: 'photo' } },
        { path: 'events', component: () => import('../views/EventsView.vue'), meta: { title: '场次管理', capabilities: ['admin:event:write'], workspace: 'photo' } },
        { path: 'models', component: () => import('../views/ModelsView.vue'), meta: { title: '模特管理', capabilities: ['admin:model:write'], workspace: 'photo' } },
        { path: 'scenes', component: () => import('../views/ScenesView.vue'), meta: { title: '场景管理', capabilities: ['admin:scene:write'], workspace: 'photo' } },
        { path: 'registrations', component: () => import('../views/RegistrationsView.vue'), meta: { title: '报名管理', capabilities: ['admin:registration:write'], workspace: 'photo' } },
        { path: 'votes', component: () => import('../views/VotesView.vue'), meta: { title: '服装投票', capabilities: ['admin:vote:write'], workspace: 'photo' } },
        { path: 'members', component: () => import('../views/MembersView.vue'), meta: { title: '用户管理', capabilities: ['admin:membership:grant'], workspace: 'photo' } },
        { path: 'invite-codes', component: () => import('../views/InviteCodesView.vue'), meta: { title: '邀请码', capabilities: ['admin:invite:read'], workspace: 'photo' } },
        { path: 'coupons', component: () => import('../views/CouponsView.vue'), meta: { title: '优惠券', capabilities: ['admin:membership:grant'], workspace: 'photo' } },
        { path: 'finance', component: () => import('../views/FinanceView.vue'), meta: { title: '财务与退款', capabilities: ['admin:refund:review'], workspace: 'photo' } },
        { path: 'governance', component: () => import('../views/GovernanceView.vue'), meta: { title: '权限与治理', capabilities: ['admin:audit:read'], workspace: 'photo' } },

        /* ---------------- KOL 商务 ---------------- */
        { path: 'kol', component: () => import('../views/kol/KolOverviewView.vue'), meta: { title: '商务概览', capabilities: ['admin:kol:read'], workspace: 'kol' } },
        { path: 'kol/analytics', component: () => import('../views/kol/KolAnalyticsView.vue'), meta: { title: '数据统计', capabilities: ['admin:kol:read'], workspace: 'kol' } },
        { path: 'kol/orders', component: () => import('../views/kol/KolOrdersView.vue'), meta: { title: '商单管理', capabilities: ['admin:kol:read'], workspace: 'kol' } },
        { path: 'kol/templates', component: () => import('../views/kol/KolTemplatesView.vue'), meta: { title: '商单模板', capabilities: ['admin:kol:read'], workspace: 'kol' } },
        { path: 'kol/brands', component: () => import('../views/kol/KolBrandsView.vue'), meta: { title: '品牌管理', capabilities: ['admin:kol:read'], workspace: 'kol' } },
        { path: 'kol/kols', component: () => import('../views/kol/KolProfilesView.vue'), meta: { title: '达人档案', capabilities: ['admin:kol:read'], workspace: 'kol' } },
        { path: 'kol/receipts', component: () => import('../views/kol/KolReceiptsView.vue'), meta: { title: '品牌回款', capabilities: ['admin:kol:read'], workspace: 'kol' } },
        { path: 'kol/settlements', component: () => import('../views/kol/KolSettlementsView.vue'), meta: { title: '结算管理', capabilities: ['admin:kol:read'], workspace: 'kol' } },
        { path: 'kol/todos', component: () => import('../views/kol/KolTodosView.vue'), meta: { title: '待办与日程', capabilities: ['admin:kol:read'], workspace: 'kol' } },
        { path: 'kol/assets', component: () => import('../views/kol/KolAssetsView.vue'), meta: { title: '资产库', capabilities: ['admin:kol:read'], workspace: 'kol' } },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  /** 切页回到顶部：后台列表动辄几十行，翻页后停留在上一页的滚动位置会让人以为没加载 */
  scrollBehavior(_to, _from, savedPosition) {
    return savedPosition ?? { top: 0 };
  },
});

router.beforeEach(async (to) => {
  document.title = `${String(to.meta.title ?? '管理后台')} · 猫爪社摄影会`;
  const session = useSessionStore();
  if (!session.loaded && tokens.read()) await session.hydrate();
  if (to.meta.public) return true;
  await session.hydrate();
  if (!session.user) return { path: '/login', query: { redirect: to.fullPath } };
  if (!session.isBackend) return '/403';

  /**
   * 单边权限的账号不许串台。
   * 典型场景：KOL运营手输 /events —— 菜单里看不到但地址能敲。
   * 直接送回自己的落地页，比丢到 403 更友好，也不会让人以为系统坏了。
   * 两边都有（landingOf 返回 '/'）时不拦，切换器本来就允许自由来去。
   *
   * 这一步刻意放在能力点校验之前：分区对这类账号根本不存在，
   * 先报「没有 admin:event:read」会让人以为是权限没配好，而不是走错了地方。
   */
  const landing = landingOf((c) => session.can(c));
  if (landing !== '/') {
    const homeWorkspace: WorkspaceKey = workspaceOfPath(landing);
    const target = to.meta.workspace as WorkspaceKey | undefined;
    if (target && target !== homeWorkspace) return landing;
  }

  const required = to.meta.capabilities as Capability[] | undefined;
  if (required && !required.every((c) => session.can(c))) return '/403';
  return true;
});

export default router;

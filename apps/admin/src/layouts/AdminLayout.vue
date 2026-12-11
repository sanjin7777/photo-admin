<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { changePasswordSchema, highestRoleLabel } from '@photo/shared';
import { useBreakpoint } from '../composables/useBreakpoint';
import { useUiStore } from '../stores/ui';
import { useSessionStore } from '../stores/session';
import { THEMES, useAppearance } from '../stores/appearance';
import { adminMenus } from '../router';
import {
  WORKSPACES,
  shouldShowSwitcher,
  workspaceOfPath,
  workspacesOf,
  type WorkspaceDef,
} from '../utils/workspace';
import { api } from '../api';
import PageErrorBoundary from '../components/PageErrorBoundary.vue';
import Icon from '../components/ui/Icon.vue';

const { isDesktop } = useBreakpoint();
const ui = useUiStore();
const session = useSessionStore();
const appearance = useAppearance();
const route = useRoute();
const router = useRouter();
/** 后台挂在 /admin/ 子路径下，静态资源必须带 BASE_URL，且用绑定避免被 Vite 当模块解析 */
const logoUrl = `${import.meta.env.BASE_URL}logo.jpg`;

/** 当前所处的工作台由路由反推，不额外存状态 —— 刷新、分享链接、浏览器前进后退都能自洽 */
const currentWorkspace = computed(() => workspaceOfPath(route.path));
/** 这个账号实际拥有的工作台（决定切换器是否出现、出现几个） */
const myWorkspaces = computed<WorkspaceDef[]>(() => workspacesOf((c) => session.can(c)));
const showSwitcher = computed(() => shouldShowSwitcher((c) => session.can(c)));
const workspaceMeta = computed<WorkspaceDef>(
  () => WORKSPACES.find((w) => w.key === currentWorkspace.value) ?? WORKSPACES[0]!,
);
/** 顶部展示用的品牌名：换台时跟着变，避免「进了 KOL 还以为自己在摄影会」 */
const brandTitle = computed(() =>
  currentWorkspace.value === 'kol' ? 'KOL 商务' : '猫爪社摄影会',
);
const brandSub = computed(() =>
  currentWorkspace.value === 'kol' ? '达人商单管理' : '管理后台',
);

/**
 * 菜单图标按路由静态映射：菜单项是数据驱动的，
 * 把图标放进 router 会污染路由层的关注点，放这里既集中又不影响权限逻辑。
 */
const MENU_ICONS: Record<string, string> = {
  '/': 'grid',
  '/cockpit': 'gauge',
  '/events': 'calendar',
  '/models': 'user',
  '/scenes': 'image',
  '/registrations': 'ticket',
  '/votes': 'vote',
  '/members': 'users',
  '/invite-codes': 'key',
  '/coupons': 'percent',
  '/finance': 'wallet',
  '/governance': 'shield',
  '/kol': 'briefcase',
  '/kol/analytics': 'chart',
  '/kol/orders': 'file',
  '/kol/templates': 'template',
  '/kol/brands': 'building',
  '/kol/kols': 'star',
  '/kol/receipts': 'banknote',
  '/kol/settlements': 'handshake',
  '/kol/todos': 'list',
  '/kol/assets': 'folder',
};
const iconOf = (to: string): string => MENU_ICONS[to] ?? 'dot';

const visibleMenus = computed(() =>
  adminMenus.filter(
    (m) =>
      m.workspace === currentWorkspace.value &&
      (m.capabilities.length === 0 || m.capabilities.every((c) => session.can(c))),
  ),
);

/** 按分组渲染：运营 / 财务 / 系统，避免菜单越加越长时找不到东西 */
const groups = computed(() => {
  const order: string[] = [];
  const map = new Map<string, typeof visibleMenus.value>();
  for (const m of visibleMenus.value) {
    if (!map.has(m.group)) { map.set(m.group, []); order.push(m.group); }
    map.get(m.group)!.push(m);
  }
  return order.map((name) => ({ name, items: map.get(name)! }));
});

const roleText = computed(() => highestRoleLabel(session.roles) || '后台账号');
/** 账号头像用昵称首字，省一张头像图，也比纯文字行更容易扫到 */
const initial = computed(() => (session.user?.nickname ?? '猫').trim().slice(0, 1) || '猫');

async function logout(): Promise<void> {
  try {
    await api.auth.logout();
  } catch {
    // 服务端登出失败时 Cookie 仍有效，直接跳登录页会被「返回」恢复会话
    ui.notify('退出失败，请检查网络后重试', 'warning');
    return;
  }
  session.logout();
  await router.push('/login');
}

/* ---------------- 本人修改密码 ---------------- */
const pwdOpen = ref(false);
const pwdBusy = ref(false);
const pwdForm = reactive({ oldPassword: '', newPassword: '', confirmPassword: '' });

function openPassword(): void {
  pwdForm.oldPassword = '';
  pwdForm.newPassword = '';
  pwdForm.confirmPassword = '';
  ui.drawerOpen = false;
  pwdOpen.value = true;
}

async function submitPassword(): Promise<void> {
  if (pwdBusy.value) return;
  const parsed = changePasswordSchema.safeParse({
    oldPassword: pwdForm.oldPassword,
    newPassword: pwdForm.newPassword,
  });
  if (!parsed.success) {
    ui.notify(parsed.error.issues[0]?.message ?? '参数不合法', 'warning');
    return;
  }
  if (pwdForm.newPassword !== pwdForm.confirmPassword) {
    ui.notify('两次输入的新密码不一致', 'warning');
    return;
  }
  pwdBusy.value = true;
  try {
    await api.auth.changePassword(parsed.data);
    // 服务端已换发新 Cookie；重置内存态后重新装载，避免继续携带旧能力视图
    session.resetState();
    await session.hydrate();
    ui.notify('密码已修改，其它设备已退出登录', 'success');
    pwdOpen.value = false;
  } catch {
    // 业务错误已由 http.onError 统一提示
  } finally {
    pwdBusy.value = false;
  }
}
</script>

<template>
  <div class="min-h-dvh bg-paper">
    <!-- lg 以上：常驻侧边栏 232px（比原来的 240 略收，给表格多留 8px） -->
    <aside
      v-if="isDesktop"
      class="fixed inset-y-0 left-0 z-30 flex w-[232px] flex-col border-r border-line bg-[var(--surface)]"
    >
      <!-- 品牌区：logo 与工作台名，副行用小字距大写 -->
      <div class="flex items-center gap-2.5 px-4 pb-3.5 pt-5">
        <img
          :src="logoUrl"
          alt="猫爪社摄影会"
          class="h-9 w-9 rounded-[10px] object-cover ring-1 ring-line"
        />
        <div class="min-w-0 leading-tight">
          <p class="truncate text-[13px] font-semibold tracking-[-0.01em] text-ink">{{ brandTitle }}</p>
          <p class="mt-1 text-[10px] uppercase tracking-[0.14em] text-slate-400">{{ brandSub }}</p>
        </div>
      </div>

      <!--
        工作台切换器：只在账号同时具备两边能力时出现。
        用户要求「只有一边的账号登录后直接进入」，所以单边账号这里什么都不显示，
        不需要用一个永远切不动的按钮占位置。
      -->
      <div v-if="showSwitcher" class="mx-3 mb-2.5 rounded-[10px] border border-line bg-slate-50 p-[3px]">
        <div class="grid grid-cols-2 gap-[3px]">
          <button
            v-for="w in myWorkspaces"
            :key="w.key"
            type="button"
            class="h-[26px] rounded-[7px] text-[11.5px] font-medium transition-colors"
            :class="
              w.key === currentWorkspace
                ? 'bg-[var(--surface)] text-ink shadow-[0_1px_2px_rgba(26,24,21,0.10)]'
                : 'text-slate-500 hover:text-ink'
            "
            :title="w.hint"
            :aria-pressed="w.key === currentWorkspace"
            @click="router.push(w.home)"
          >
            {{ w.label }}
          </button>
        </div>
      </div>

      <nav class="flex-1 overflow-y-auto px-2 pb-3">
        <div v-for="g in groups" :key="g.name" class="mb-3">
          <p class="mb-1 px-2.5 text-[10px] font-medium uppercase tracking-[0.14em] text-slate-400">
            {{ g.name }}
          </p>
          <RouterLink
            v-for="m in g.items"
            :key="m.to"
            :to="m.to"
            class="group relative mb-[2px] flex h-9 items-center gap-2.5 rounded-[9px] pl-2.5 pr-2 text-[13px] transition-colors"
            :class="
              route.path === m.to
                ? 'bg-brand-50 font-medium text-brand-soft'
                : 'text-slate-600 hover:bg-[var(--surface-3)] hover:text-ink'
            "
            :aria-current="route.path === m.to ? 'page' : undefined"
          >
            <Icon :name="iconOf(m.to)" :size="15" :stroke-width="1.6" class="opacity-80" />
            <span class="truncate">{{ m.label }}</span>
            <!-- 当前项左侧 2px 玫瑰竖条：色块之外多一层不靠颜色的定位线索 -->
            <span
              v-if="route.path === m.to"
              class="absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-r-full bg-brand"
            />
          </RouterLink>
        </div>
      </nav>

      <!-- 外观：主题 + 明暗。放在账号卡上方，属于「这台机器的个人偏好」，不占主导 -->
      <div class="border-t border-line px-2.5 pb-1 pt-2">
        <div class="mb-1.5 flex items-center gap-1.5 px-1">
          <Icon name="palette" :size="12" class="text-slate-400" />
          <span class="text-[9.5px] font-medium uppercase tracking-[0.14em] text-slate-400">外观</span>
          <span class="ml-auto text-[10px] text-slate-400">{{ appearance.resolvedMode === 'dark' ? '夜间' : '日间' }}</span>
        </div>
        <div class="flex items-center gap-1.5">
          <div class="flex flex-1 rounded-[7px] border border-line p-[2px]">
            <button
              v-for="t in THEMES"
              :key="t.value"
              type="button"
              class="flex-1 rounded-[5px] py-[3px] text-[10.5px] transition-colors"
              :class="
                appearance.theme === t.value
                  ? 'bg-ink text-[var(--solid-fg)]'
                  : 'text-slate-500 hover:text-ink'
              "
              :aria-pressed="appearance.theme === t.value"
              :title="t.hint"
              @click="appearance.setTheme(t.value)"
            >
              {{ t.short }}
            </button>
          </div>
          <button
            type="button"
            class="icon-btn h-7 w-7"
            :aria-label="appearance.resolvedMode === 'dark' ? '切换到日间' : '切换到夜间'"
            :title="appearance.resolvedMode === 'dark' ? '切换到日间' : '切换到夜间'"
            @click="appearance.toggleMode()"
          >
            <Icon :name="appearance.resolvedMode === 'dark' ? 'sun' : 'moon'" :size="14" />
          </button>
          <button
            type="button"
            class="icon-btn h-7 w-7"
            :aria-label="'跟随系统（当前' + (appearance.mode === 'system' ? '已开启' : '关闭') + '）'"
            :title="appearance.mode === 'system' ? '已跟随系统，点击改为手动日间' : '跟随系统明暗'"
            :class="appearance.mode === 'system' ? 'text-brand-soft' : ''"
            @click="appearance.setMode(appearance.mode === 'system' ? 'light' : 'system')"
          >
            <Icon name="monitor" :size="14" />
          </button>
        </div>
      </div>

      <!-- 账号区：头像 + 昵称/角色 + 两个图标动作 -->
      <div class="border-t border-line px-2.5 py-2.5">
        <div class="flex items-center gap-2.5 rounded-[10px] px-1.5 py-1.5">
          <span
            class="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-slate-100 text-[12px] font-semibold text-slate-600 ring-1 ring-line"
          >
            {{ initial }}
          </span>
          <div class="min-w-0 flex-1 leading-tight">
            <p class="truncate text-[12.5px] font-medium text-ink">
              {{ session.user?.nickname || session.user?.wechatId || '—' }}
            </p>
            <p class="mt-0.5 truncate text-[10.5px] text-slate-400">{{ roleText }}</p>
          </div>
          <button type="button" class="icon-btn" aria-label="修改密码" title="修改密码" @click="openPassword">
            <Icon name="key" :size="15" />
          </button>
          <button type="button" class="icon-btn" aria-label="退出登录" title="退出登录" @click="logout">
            <Icon name="logout" :size="15" />
          </button>
        </div>
      </div>
    </aside>

    <!-- lg 以下：汉堡 + 抽屉 -->
    <header
      v-if="!isDesktop"
      class="sticky top-0 z-30 flex items-center gap-2 border-b border-line bg-[var(--surface)]/95 px-3 py-2.5 backdrop-blur"
    >
      <button type="button" class="icon-btn h-9 w-9" aria-label="打开菜单" @click="ui.drawerOpen = true">
        <Icon name="menu" :size="18" />
      </button>
      <img :src="logoUrl" alt="猫爪社摄影会" class="h-7 w-7 rounded-[8px] object-cover ring-1 ring-line" />
      <span class="text-[13px] font-semibold text-ink">{{ brandTitle }}</span>
      <span class="text-[10px] uppercase tracking-[0.14em] text-slate-400">{{ brandSub }}</span>
      <!-- 手机上切换器塞进头部：只有两个分区，一个胶囊切换即可 -->
      <button
        v-if="showSwitcher"
        type="button"
        class="ml-1 flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[11px] text-slate-600"
        :title="workspaceMeta.hint"
        @click="router.push(myWorkspaces.find((w) => w.key !== currentWorkspace)?.home ?? '/')"
      >
        <Icon name="refresh" :size="12" />
        {{ myWorkspaces.find((w) => w.key !== currentWorkspace)?.label }}
      </button>
      <span class="ml-auto rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] text-slate-600">{{ roleText }}</span>
    </header>

    <div v-if="!isDesktop && ui.drawerOpen" class="fixed inset-0 z-50 flex">
      <div class="flex h-full w-[264px] flex-col bg-[var(--surface)] p-3 shadow-float">
        <div class="mb-2 flex items-center justify-between px-1">
          <p class="text-[13px] font-semibold text-ink">导航</p>
          <button type="button" class="icon-btn" aria-label="关闭菜单" @click="ui.drawerOpen = false">
            <Icon name="x" :size="16" />
          </button>
        </div>
        <div v-for="g in groups" :key="g.name" class="mb-3 overflow-y-auto">
          <p class="mb-1 px-2 text-[10px] uppercase tracking-[0.14em] text-slate-400">{{ g.name }}</p>
          <RouterLink
            v-for="m in g.items"
            :key="m.to"
            :to="m.to"
            class="mb-[2px] flex h-9 items-center gap-2.5 rounded-[9px] px-2.5 text-[13px]"
            :class="
              route.path === m.to
                ? 'bg-brand-50 font-medium text-brand-soft'
                : 'text-slate-700 hover:bg-slate-100'
            "
            @click="ui.drawerOpen = false"
          >
            <Icon :name="iconOf(m.to)" :size="15" class="opacity-80" />
            {{ m.label }}
          </RouterLink>
        </div>
        <div class="mt-auto space-y-0.5 border-t border-line pt-2">
          <button
            type="button"
            class="flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left text-[13px] text-slate-700"
            @click="openPassword"
          >
            <Icon name="key" :size="15" class="opacity-80" /> 修改密码
          </button>
          <button
            type="button"
            class="flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left text-[13px] text-slate-500"
            @click="logout"
          >
            <Icon name="logout" :size="15" class="opacity-80" /> 退出登录
          </button>
        </div>
      </div>
      <div class="flex-1 bg-ink/40" @click="ui.drawerOpen = false" />
    </div>

    <main :class="isDesktop ? 'pl-[232px]' : ''">
      <div class="mx-auto w-full max-w-[1440px] px-4 py-4 lg:px-7 lg:py-6">
        <PageErrorBoundary>
          <RouterView />
        </PageErrorBoundary>
      </div>
    </main>

    <!-- 本人修改密码：复用前台同一接口，改完当前设备保持登录、其它设备下线 -->
    <el-dialog v-model="pwdOpen" title="修改密码" width="min(420px, 92vw)" top="10vh">
      <div class="space-y-3.5">
        <p class="rounded-lg bg-slate-50 px-3 py-2 text-[11.5px] text-slate-500">
          当前账号
          <span class="font-medium text-ink">{{ session.user?.wechatId ?? '—' }}</span>
        </p>
        <label class="block">
          <span class="mb-1.5 block text-[12px] text-slate-500">当前密码</span>
          <el-input v-model="pwdForm.oldPassword" type="password" show-password placeholder="请输入当前密码" autocomplete="current-password" />
        </label>
        <label class="block">
          <span class="mb-1.5 block text-[12px] text-slate-500">新密码</span>
          <el-input v-model="pwdForm.newPassword" type="password" show-password placeholder="至少 8 位，含字母与数字" autocomplete="new-password" />
        </label>
        <label class="block">
          <span class="mb-1.5 block text-[12px] text-slate-500">确认新密码</span>
          <el-input v-model="pwdForm.confirmPassword" type="password" show-password placeholder="再次输入新密码" autocomplete="new-password" @keyup.enter="submitPassword" />
        </label>
        <p class="text-[11.5px] leading-5 text-slate-400">
          修改成功后，其它设备上的登录会立即失效；当前设备保持登录。
        </p>
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <el-button @click="pwdOpen = false">取消</el-button>
          <el-button type="primary" :loading="pwdBusy" @click="submitPassword">确认修改</el-button>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

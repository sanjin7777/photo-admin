<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { changePasswordSchema, highestRoleLabel } from '@photo/shared';
import { useBreakpoint } from '../composables/useBreakpoint';
import { useUiStore } from '../stores/ui';
import { useSessionStore } from '../stores/session';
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

const { isDesktop } = useBreakpoint();
const ui = useUiStore();
const session = useSessionStore();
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
  <div class="min-h-dvh bg-slate-50">
    <!-- lg 以上：常驻侧边栏 240px -->
    <aside v-if="isDesktop" class="fixed inset-y-0 left-0 flex w-60 flex-col border-r border-slate-200 bg-white px-3 py-4">
      <div class="mb-3 flex items-center gap-2 px-2">
        <img :src="logoUrl" alt="猫爪社摄影会" class="h-9 w-9 rounded-xl object-cover ring-1 ring-slate-200" />
        <div class="min-w-0">
          <p class="truncate text-sm font-semibold text-slate-900">{{ brandTitle }}</p>
          <p class="text-xs text-slate-500">{{ brandSub }}</p>
        </div>
      </div>

      <!--
        工作台切换器：只在账号同时具备两边能力时出现。
        用户要求「只有一边的账号登录后直接进入」，所以单边账号这里什么都不显示，
        不需要用一个永远切不动的按钮占位置。
      -->
      <div v-if="showSwitcher" class="mb-3 rounded-xl bg-slate-100 p-1">
        <div class="flex gap-1">
          <button v-for="w in myWorkspaces" :key="w.key" type="button"
            class="flex-1 rounded-lg px-2 py-1.5 text-xs font-medium transition"
            :class="w.key === currentWorkspace
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-500 hover:text-slate-800'"
            :title="w.hint"
            @click="router.push(w.home)">
            {{ w.label }}
          </button>
        </div>
      </div>

      <nav class="flex-1 space-y-4 overflow-y-auto">
        <div v-for="g in groups" :key="g.name">
          <p class="mb-1 px-3 text-xs font-medium tracking-wide text-slate-500">{{ g.name }}</p>
          <RouterLink v-for="m in g.items" :key="m.to" :to="m.to"
            class="mb-0.5 flex items-center rounded-lg px-3 py-2 text-sm transition"
            :class="route.path === m.to
              ? 'bg-blue-50 font-medium text-blue-700'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'">
            {{ m.label }}
          </RouterLink>
        </div>
      </nav>

      <div class="mt-4 border-t border-slate-100 px-2 pt-3 text-xs text-slate-500">
        <p class="truncate">{{ session.user?.nickname }} · {{ roleText }}</p>
        <div class="mt-1.5 flex items-center gap-3">
          <button class="text-blue-600 hover:underline" @click="openPassword">修改密码</button>
          <button class="text-slate-500 hover:text-slate-700 hover:underline" @click="logout">退出登录</button>
        </div>
      </div>
    </aside>

    <!-- lg 以下：汉堡 + 抽屉 -->
    <header v-if="!isDesktop" class="flex items-center gap-2 border-b border-slate-200 bg-white px-3 py-3">
      <button class="text-xl" aria-label="打开菜单" @click="ui.drawerOpen = true">☰</button>
      <img :src="logoUrl" alt="猫爪社摄影会" class="h-7 w-7 rounded-lg object-cover" />
      <span class="font-semibold text-slate-900">{{ brandTitle }}</span>
      <span class="text-xs text-slate-500">{{ currentWorkspace === 'kol' ? 'KOL' : '后台' }}</span>
      <!-- 手机上切换器塞进头部：只有两个分区，直接一个胶囊切换即可 -->
      <button v-if="showSwitcher" type="button"
        class="ml-1 rounded-full border border-slate-200 px-2 py-0.5 text-xs text-slate-600"
        :title="workspaceMeta.hint"
        @click="router.push(myWorkspaces.find((w) => w.key !== currentWorkspace)?.home ?? '/')">
        ⇄ {{ myWorkspaces.find((w) => w.key !== currentWorkspace)?.label }}
      </button>
      <span class="ml-auto rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{{ roleText }}</span>
    </header>
    <div v-if="!isDesktop && ui.drawerOpen" class="fixed inset-0 z-50 flex">
      <div class="flex h-full w-64 flex-col bg-white p-4 shadow-xl">
        <p class="mb-3 font-semibold text-slate-900">导航</p>
        <div v-for="g in groups" :key="g.name" class="mb-3">
          <p class="mb-1 text-xs text-slate-500">{{ g.name }}</p>
          <RouterLink v-for="m in g.items" :key="m.to" :to="m.to"
            class="block rounded-lg px-3 py-2 text-sm"
            :class="route.path === m.to ? 'bg-blue-50 font-medium text-blue-700' : 'text-slate-700'"
            @click="ui.drawerOpen = false">{{ m.label }}</RouterLink>
        </div>
        <div class="mt-auto space-y-1 border-t border-slate-100 pt-3">
          <button class="block w-full text-left text-sm text-blue-600" @click="openPassword">修改密码</button>
          <button class="block w-full text-left text-sm text-slate-500" @click="logout">退出登录</button>
        </div>
      </div>
      <div class="flex-1 bg-slate-900/40" @click="ui.drawerOpen = false" />
    </div>

    <main :class="isDesktop ? 'ml-60' : ''" class="p-3 lg:p-6">
      <PageErrorBoundary>
        <RouterView />
      </PageErrorBoundary>
    </main>

    <!-- 本人修改密码：复用前台同一接口，改完当前设备保持登录、其它设备下线 -->
    <el-dialog v-model="pwdOpen" title="修改密码" width="min(420px, 92vw)" top="8vh">
      <div class="space-y-3">
        <p class="text-xs text-slate-500">
          当前账号 <span class="font-medium text-slate-800">{{ session.user?.wechatId ?? '—' }}</span>
        </p>
        <label class="block">
          <span class="mb-1 block text-xs text-slate-500">当前密码</span>
          <el-input v-model="pwdForm.oldPassword" type="password" show-password placeholder="请输入当前密码" autocomplete="current-password" />
        </label>
        <label class="block">
          <span class="mb-1 block text-xs text-slate-500">新密码</span>
          <el-input v-model="pwdForm.newPassword" type="password" show-password placeholder="至少 8 位，含字母与数字" autocomplete="new-password" />
        </label>
        <label class="block">
          <span class="mb-1 block text-xs text-slate-500">确认新密码</span>
          <el-input v-model="pwdForm.confirmPassword" type="password" show-password placeholder="再次输入新密码" autocomplete="new-password" @keyup.enter="submitPassword" />
        </label>
        <p class="text-xs leading-relaxed text-slate-500">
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

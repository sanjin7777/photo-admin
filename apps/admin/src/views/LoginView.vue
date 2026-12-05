<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { loginSchema } from '@photo/shared';
import {
  browserRememberStore,
  clearRememberedLogin,
  readRememberedLogin,
  saveRememberedLogin,
} from '@photo/shared/session';
import { api, tokens } from '../api';
import { useSessionStore } from '../stores/session';
import { useUiStore } from '../stores/ui';
import { landingOf } from '../utils/workspace';

const account = ref(''); const password = ref('');
const errorText = ref('');
const logoUrl = `${import.meta.env.BASE_URL}logo.jpg`;
const router = useRouter(); const route = useRoute();
const session = useSessionStore(); const ui = useUiStore();

/**
 * 「记住账号密码」：勾选后账号与密码存本机，下次进登录页自动预填。
 *
 * 后台账号权限比前台大得多，所以默认不勾、文案写明「仅限私人设备」；
 * 会话本身与它无关——凭证仍走 HttpOnly Cookie，这个开关只管表单预填。
 */
const remember = ref(false);
const rememberSupported = ref(true);

onMounted(() => {
  const store = browserRememberStore();
  if (!store) { rememberSupported.value = false; return; }
  const saved = readRememberedLogin({ store });
  if (!saved) return;
  account.value = saved.wechatId;
  password.value = saved.password;
  remember.value = true;
});

/** 勾选即写、取消即抹：不留「关了勾选密码还在」的中间态 */
function onRememberChange(checked: boolean): void {
  remember.value = checked;
  const store = browserRememberStore();
  if (!store) return;
  if (!checked) { clearRememberedLogin(store); return; }
  if (account.value.trim()) {
    saveRememberedLogin({ wechatId: account.value.trim(), password: password.value }, { store });
  }
}

/** 登录成功时按当前勾选补落一次（密码可能是勾选之后才输的） */
function persistRemembered(): void {
  const store = browserRememberStore();
  if (!store) return;
  if (!remember.value) { clearRememberedLogin(store); return; }
  saveRememberedLogin({ wechatId: account.value.trim(), password: password.value }, { store });
}

/** 只接受站内绝对路径，挡掉 //evil.com、/\evil.com 这类开放重定向 */
function safeRedirect(raw: unknown): string {
  const value = typeof raw === 'string' ? raw : '';
  return value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\') ? value : '/';
}

/**
 * 注意：字段名必须与 @photo/shared 的 loginSchema 一致（wechatId）。
 * 该 schema 是 .strict() 的，字段名不符会在 safeParse 阶段直接失败——
 * 表现为「点了登录但没有任何请求发出」，所以这里同时做内联错误提示便于定位。
 */
async function submit(): Promise<void> {
  errorText.value = '';
  const parsed = loginSchema.safeParse({ wechatId: account.value, password: password.value });
  if (!parsed.success) {
    const msg = parsed.error.issues[0]?.message ?? '参数不合法';
    errorText.value = msg;
    ui.notify(msg, 'warning');
    return;
  }
  try {
    // 凭证由服务端 Set-Cookie 下发，前端不接触 token
    await api.auth.login(parsed.data);
    tokens.save();
    session.resetState();
    const caps = await api.auth.capabilities();
    if (!caps.backendRoles.length) {
      session.logout();
      errorText.value = '该账号不是后台角色';
      ui.notify('该账号不是后台角色', 'warning');
      return;
    }
    // 过了角色校验才记住：非后台账号记住了也进不来，留着只会在下次填错一次
    persistRemembered();
    /**
     * 落地页按权限算：只有摄影会权限直接进摄影会，只有 KOL 权限直接进 KOL，
     * 两边都有才回统一概览（那时顶部会出现切换器）。
     * 带 redirect 的（被踢下线后重返）优先用 redirect，但同样过一遍 safeRedirect。
     */
    const landing = landingOf((c) => caps.capabilities.includes(c));
    const target = safeRedirect(route.query.redirect);
    await router.push(target === '/' ? landing : target);
  } catch {
    // 业务错误已由 http.onError 统一弹 ElMessage
  }
}
</script>

<template>
  <section class="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5">
    <div class="mb-6 flex items-center gap-3">
      <img :src="logoUrl" alt="猫爪社摄影会" class="h-12 w-12 rounded-2xl object-cover ring-1 ring-slate-200" />
      <div>
        <h1 class="text-2xl font-semibold text-slate-900">猫爪社摄影会</h1>
        <p class="text-sm text-slate-500">管理后台 · 管理员 / 运营 / KOL运营 / 财务登录</p>
      </div>
    </div>
    <div class="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <el-form @submit.prevent>
        <el-form-item>
          <el-input v-model="account" size="large" placeholder="微信号" autocomplete="username"
            clearable @keyup.enter="submit" />
        </el-form-item>
        <el-form-item>
          <el-input v-model="password" type="password" size="large" placeholder="密码"
            autocomplete="current-password" show-password @keyup.enter="submit" />
        </el-form-item>
        <el-form-item class="!mb-3">
          <el-checkbox :model-value="remember" :disabled="!rememberSupported"
            @change="onRememberChange($event as boolean)">
            记住账号密码
            <span class="ml-1 text-xs text-slate-500">
              {{ rememberSupported ? '（下次进入自动填写，仅限私人设备）' : '（此浏览器禁用了本地存储，无法记住）' }}
            </span>
          </el-checkbox>
        </el-form-item>
        <el-alert v-if="errorText" :title="errorText" type="error" :closable="false" show-icon class="!mb-3" />
        <el-button type="primary" native-type="button" size="large" class="w-full" @click="submit">登录</el-button>
      </el-form>
      <p class="text-xs leading-relaxed text-slate-500">
        只有具备后台角色的账号可进入；登录后按权限落在「摄影会」或「KOL 商务」，两边都有则显示切换器。
      </p>
    </div>
    <p class="mt-4 text-center text-xs text-slate-500">
      账号为<b>微信号</b>；忘记密码请联系系统维护人员重置。
    </p>
  </section>
</template>

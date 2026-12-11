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

const submitting = ref(false);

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
  if (store) {
    const saved = readRememberedLogin({ store });
    if (saved) {
      account.value = saved.wechatId;
      password.value = saved.password;
      remember.value = true;
    }
  } else {
    rememberSupported.value = false;
  }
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
  if (submitting.value) return;
  errorText.value = '';
  const parsed = loginSchema.safeParse({ wechatId: account.value, password: password.value });
  if (!parsed.success) {
    const msg = parsed.error.issues[0]?.message ?? '参数不合法';
    errorText.value = msg;
    ui.notify(msg, 'warning');
    return;
  }
  submitting.value = true;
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
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <section class="grid min-h-dvh bg-paper lg:grid-cols-[1.05fr_1fr]">
    <!-- 左：影棚门厅。窄屏隐藏，把首屏留给表单 -->
    <div class="linen relative hidden flex-col justify-between overflow-hidden border-r border-line bg-[var(--surface-3)] px-12 py-12 lg:flex">
      <div class="flex items-center gap-3">
        <img :src="logoUrl" alt="猫爪社摄影会" class="h-10 w-10 rounded-xl object-cover ring-1 ring-[var(--line-strong)]" />
        <div>
          <p class="text-[13px] font-medium text-ink">猫爪社摄影会</p>
          <p class="text-[11.5px] text-[var(--fg-4)]">管理后台</p>
        </div>
      </div>

      <div class="max-w-[420px]">
        <p class="kicker">Studio / Since 2025</p>
        <h1 class="mt-3 font-serif text-[34px] leading-[1.35] text-ink">
          把每一场拍摄，<br />记得清清楚楚。
        </h1>
      </div>

      <div class="flex items-center justify-between text-[11px] text-[var(--fg-4)]">
        <span>管理员 · 运营 · KOL 商务 · 财务</span>
        <span class="w-10 border-t border-[var(--line-strong)]"></span>
      </div>
    </div>

    <!-- 右：登录表单 -->
    <div class="flex items-center justify-center px-5 py-14">
      <div class="w-full max-w-[372px]">
        <div class="mb-6 flex items-center gap-3 lg:hidden">
          <img :src="logoUrl" alt="猫爪社摄影会" class="h-10 w-10 rounded-xl object-cover ring-1 ring-[var(--line-strong)]" />
          <div>
            <p class="text-[13px] font-medium text-ink">猫爪社摄影会</p>
            <p class="text-[11.5px] text-[var(--fg-4)]">管理后台</p>
          </div>
        </div>

        <p class="kicker">Admin Access</p>
        <h2 class="mt-2 font-serif text-[26px] text-ink">登录后台</h2>
        <p class="mt-1.5 text-[12px] text-[var(--fg-4)]">账号为微信号；只有具备后台角色的账号可进入。</p>

        <el-form class="mt-6 space-y-4" :aria-busy="submitting" @submit.prevent>
          <div>
            <p class="kicker mb-1.5">微信号</p>
            <el-input v-model="account" size="large" placeholder="例如 admin_catpaw" autocomplete="username"
              clearable class="login-input" @keyup.enter="submit" />
          </div>
          <div>
            <p class="kicker mb-1.5">密码</p>
            <el-input v-model="password" type="password" size="large" placeholder="输入密码"
              autocomplete="current-password" show-password class="login-input" @keyup.enter="submit" />
          </div>

          <el-checkbox :model-value="remember" :disabled="!rememberSupported" class="login-check !h-auto !items-start"
            @change="onRememberChange($event as boolean)">
            <span class="text-[12px] text-ink-2">在这台设备上记住账号密码</span>
            <span class="ml-1 block text-[11px] text-[var(--fg-4)]">
              {{ rememberSupported ? '下次进入自动填写，仅限私人设备' : '此浏览器禁用了本地存储，无法记住' }}
            </span>
          </el-checkbox>

          <div>
            <el-alert v-if="errorText" :title="errorText" type="error" :closable="false" show-icon class="!mb-0" />
          </div>

          <div class="login-cta-wrap">
            <el-button type="primary" native-type="button" size="large" class="login-cta" :loading="submitting"
              @click="submit">
              {{ submitting ? '正在进入' : '登录' }}
            </el-button>
          </div>
        </el-form>

        <div class="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line pt-3 text-[11px] text-[var(--fg-4)]">
          <span>忘记密码请联系系统维护人员重置</span>
          <span class="lg:hidden">登录后按权限落在「摄影会」或「KOL 商务」</span>
        </div>
      </div>
    </div>
  </section>
</template>

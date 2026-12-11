<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { loginSchema, registerSchema } from '@photo/shared';
import {
  browserRememberStore,
  clearRememberedLogin,
  readRememberedLogin,
  saveRememberedLogin,
} from '@photo/shared/session';
import { api, tokens } from '../api';
import { useSessionStore } from '../stores/session';
import { useUiStore } from '../stores/ui';
import { motion } from 'motion-v';
import { motionOn } from '../motion';

/**
 * 登录页的入场：整体做一次「错峰升起」，卡片、字段依次落位。
 * motion=off（弱网/关闭动效）时直接跳过初始态，页面即刻可用。
 */
const intro = motionOn();
const stack = {
  hidden: {},
  show: { transition: { staggerChildren: 0.06, delayChildren: 0.08 } },
};
const rise = {
  hidden: { opacity: 0, y: 16 },
  show: { opacity: 1, y: 0, transition: { duration: 0.6, ease: [0.22, 1, 0.36, 1] } },
};
const pop = {
  hidden: { opacity: 0, scale: 0.84, rotate: -7 },
  show: { opacity: 1, scale: 1, rotate: 0, transition: { type: 'spring', stiffness: 320, damping: 21 } },
};
const card = {
  hidden: { opacity: 0, y: 22, scale: 0.985 },
  show: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.66, ease: [0.22, 1, 0.36, 1] } },
};

/**
 * 注册入口暂时隐藏（2026-11-11）：账号由管理员开通，前端只保留登录。
 * 恢复时把 SHOW_REGISTER 改为 true；服务端注册接口与邀请码机制保持不变。
 */
const SHOW_REGISTER = false;
const mode = ref<'login' | 'register'>('login');
const wechatId = ref(''); const nickname = ref(''); const password = ref('');
const inviteCode = ref('');
const agreed = ref(false);

/**
 * 「记住账号密码」：勾选后把账号与密码存在本机 localStorage，下次进登录页自动预填。
 *
 * 默认不勾：这是公共设备最需要的那条默认值，多勾一次的麻烦远小于
 * 在别人的电脑上留下自己的密码。
 * 会话本身不依赖它——登录凭证一直走 HttpOnly Cookie（access 8 小时 / refresh 30 天），
 * 这个开关只影响「表单会不会帮你填好」，取消勾选不会让人掉线。
 */
const remember = ref(false);
/** 隐私模式下 localStorage 不可用：开关置灰并说明原因，别让用户以为勾了个寂寞 */
const rememberSupported = ref(true);

onMounted(() => {
  const store = browserRememberStore();
  if (!store) { rememberSupported.value = false; return; }
  const saved = readRememberedLogin({ store });
  if (!saved) return;
  wechatId.value = saved.wechatId;
  password.value = saved.password;
  remember.value = true;
});

/**
 * 勾选状态就是唯一真源：勾着就同步写，一取消立刻抹掉。
 * 不在「登录成功后再写」是因为用户可能勾了却登录失败（密码错、不是后台角色），
 * 那种情况下他下次仍然希望账号被填好。
 */
function onRememberChange(checked: boolean): void {
  remember.value = checked;
  const store = browserRememberStore();
  if (!store) return;
  if (!checked) { clearRememberedLogin(store); return; }
  if (wechatId.value.trim()) {
    saveRememberedLogin({ wechatId: wechatId.value.trim(), password: password.value }, { store });
  }
}

/** 登录成功时按当前勾选状态落一次，确保「勾选后才输入的密码」也被记住 */
function persistRemembered(): void {
  const store = browserRememberStore();
  if (!store) return;
  if (!remember.value) { clearRememberedLogin(store); return; }
  saveRememberedLogin({ wechatId: wechatId.value.trim(), password: password.value }, { store });
}

/**
 * 空表单时按钮直接置灰，配合 submit 里的必填提示：
 * 用户不会点了按钮才看到报错，也避免把「表单校验未通过」这种系统文案暴露出来。
 */
const canSubmit = computed(() =>
  mode.value === 'login'
    ? Boolean(wechatId.value.trim() && password.value)
    : Boolean(wechatId.value.trim() && password.value && nickname.value.trim() && inviteCode.value.trim() && agreed.value),
);
const router = useRouter(); const route = useRoute();
const session = useSessionStore(); const ui = useUiStore();

/** 只接受站内绝对路径，挡掉 //evil.com、/\evil.com 这类开放重定向 */
function safeRedirect(raw: unknown): string {
  const value = typeof raw === 'string' ? raw : '';
  return value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\') ? value : '/';
}

async function submit(): Promise<void> {
  if (mode.value === 'register') {
    const parsed = registerSchema.safeParse({
      wechatId: wechatId.value, password: password.value, nickname: nickname.value,
      inviteCode: inviteCode.value.trim().toUpperCase(),
      agreed: agreed.value,
    });
    if (!parsed.success) { ui.notify(parsed.error.issues[0]?.message ?? '参数不合法', 'fail'); return; }
    try {
      await api.auth.register(parsed.data);
      ui.notify('注册成功，请登录', 'success');
      mode.value = 'login';
    } catch {
      // 业务错误已由 http.onError 统一提示
    }
    return;
  }

  /**
   * 空输入不要直接抛服务端校验错误。
   *
   * 先做一次「必填」提示：文案比 Zod 的 issues[0].message 更贴近用户当前动作，
   * 也避免用户看到 1002「表单校验未通过」这种系统级措辞。
   */
  if (!wechatId.value.trim()) { ui.notify('请输入微信号', 'fail'); return; }
  if (!password.value) { ui.notify('请输入密码', 'fail'); return; }

  const parsed = loginSchema.safeParse({ wechatId: wechatId.value, password: password.value });
  if (!parsed.success) { ui.notify(parsed.error.issues[0]?.message ?? '参数不合法', 'fail'); return; }
  try {
    await api.auth.login(parsed.data);
    tokens.save();
    session.resetState();
    // 登录成功后才落一次：把「勾了记住、但密码是勾选之后才输的」这种情况补上
    persistRemembered();
    await router.push(safeRedirect(route.query.redirect));
  } catch {
    // 业务错误已由 http.onError 统一提示
  }
}
</script>

<template>
  <section class="safe-bottom relative mx-auto flex min-h-dvh max-w-md flex-col justify-center overflow-hidden px-5 pb-10">
    <!-- 背景：一大一小两枚爪印，像压过印泥又淡下去，负责第一眼的「这站有点东西」 -->
    <div class="pointer-events-none absolute inset-0" aria-hidden="true">
      <motion.div
        class="login-paw login-paw--big"
        :initial="intro ? { opacity: 0, scale: 0.82, rotate: -18 } : false"
        :animate="{ opacity: 0.5, scale: 1, rotate: -12 }"
        :transition="{ duration: 1.4, delay: 0.05, ease: [0.22, 1, 0.36, 1] }"
      >
        <svg viewBox="0 0 64 64" fill="currentColor" aria-hidden="true">
          <ellipse cx="16" cy="20" rx="7" ry="9" />
          <ellipse cx="32" cy="12" rx="7.5" ry="10" />
          <ellipse cx="48" cy="20" rx="7" ry="9" />
          <path d="M32 28c9 0 17 6.5 17 15 0 7-5.5 11-11 11-3 0-4-1-6-1s-3 1-6 1c-5.5 0-11-4-11-11 0-8.5 8-15 17-15Z" />
        </svg>
      </motion.div>
      <motion.div
        class="login-paw login-paw--small"
        :initial="intro ? { opacity: 0, y: 24 } : false"
        :animate="{ opacity: 0.32, y: 0 }"
        :transition="{ duration: 1.2, delay: 0.28, ease: [0.22, 1, 0.36, 1] }"
      >
        <svg viewBox="0 0 64 64" fill="currentColor" aria-hidden="true">
          <ellipse cx="16" cy="20" rx="7" ry="9" />
          <ellipse cx="32" cy="12" rx="7.5" ry="10" />
          <ellipse cx="48" cy="20" rx="7" ry="9" />
          <path d="M32 28c9 0 17 6.5 17 15 0 7-5.5 11-11 11-3 0-4-1-6-1s-3 1-6 1c-5.5 0-11-4-11-11 0-8.5 8-15 17-15Z" />
        </svg>
      </motion.div>
    </div>

    <motion.div
      class="relative"
      :initial="intro ? 'hidden' : false"
      animate="show"
      :variants="stack"
    >
      <motion.img
        src="/logo.jpg"
        alt="猫爪社摄影会"
        class="h-14 w-14 rounded-2xl object-cover ring-1 ring-brand/15"
        :variants="pop"
      />
      <motion.p class="mt-3 text-xs tracking-[0.35em] text-brand" :variants="rise">猫爪社摄影会</motion.p>
      <motion.h1 class="mt-2 text-3xl font-semibold tracking-tight text-slate-900" :variants="rise">摄影会登记</motion.h1>
      <motion.p class="mt-2 text-sm text-slate-500" :variants="rise">用微信号登录，活动登记与会员权益都在这里</motion.p>

      <motion.div
        class="mt-7 space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-card"
        :variants="card"
      >
        <div v-if="SHOW_REGISTER" class="flex gap-1 rounded-xl bg-slate-100 p-1 text-sm">
          <button class="flex-1 rounded-lg py-2 transition"
            :class="mode === 'login' ? 'bg-white font-semibold text-slate-900 shadow-sm' : 'text-slate-500'"
            @click="mode = 'login'">登录</button>
          <button class="flex-1 rounded-lg py-2 transition"
            :class="mode === 'register' ? 'bg-white font-semibold text-slate-900 shadow-sm' : 'text-slate-500'"
            @click="mode = 'register'">注册</button>
        </div>

        <motion.label class="block" :variants="rise">
          <span class="mb-1 block text-xs text-slate-500">微信号</span>
          <input v-model="wechatId" class="field" placeholder="字母开头，6–20 位，如 catpaw_user" autocomplete="username"
            @keyup.enter="submit" />
        </motion.label>
        <template v-if="mode === 'register'">
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">昵称</span>
            <input v-model="nickname" class="field" placeholder="2–24 个字符" />
          </label>
          <label class="block">
            <span class="mb-1 block text-xs text-slate-500">邀请码</span>
            <input v-model="inviteCode" class="field uppercase tracking-widest" placeholder="请向管理员获取" autocomplete="off" />
            <span class="mt-1 block text-xs text-slate-500">注册需要邀请码，一个邀请码仅可使用一次</span>
          </label>
        </template>
        <motion.label class="block" :variants="rise">
          <span class="mb-1 block text-xs text-slate-500">密码</span>
          <input v-model="password" type="password" class="field" placeholder="至少 8 位，含字母与数字" autocomplete="current-password"
            @keyup.enter="submit" />
        </motion.label>

        <!-- 只放在登录模式：注册时填的是新密码，记住了反而下次会拿它去登录 -->
        <motion.label v-if="mode === 'login'" class="flex items-start gap-2 text-xs leading-relaxed"
          :variants="rise"
          :class="rememberSupported ? 'text-slate-600' : 'text-slate-500'">
          <input type="checkbox" class="mt-0.5 h-3.5 w-3.5 shrink-0 accent-brand" :checked="remember"
            :disabled="!rememberSupported" @change="onRememberChange(($event.target as HTMLInputElement).checked)" />
          <span>
            记住账号密码
            <span class="text-slate-500">
              {{ rememberSupported ? '（下次进入自动填写，仅限私人设备）' : '（此浏览器禁用了本地存储，无法记住）' }}
            </span>
          </span>
        </motion.label>

        <motion.button
          class="btn-primary w-full"
          :variants="rise"
          :while-hover="canSubmit ? { scale: 1.015 } : undefined"
          :while-tap="canSubmit ? { scale: 0.985 } : undefined"
          :transition="{ type: 'spring', stiffness: 420, damping: 26 }"
          :disabled="!canSubmit"
          @click="submit"
        >
          {{ mode === 'login' ? '登录' : '注册' }}
        </motion.button>

        <label v-if="mode === 'register'" class="flex items-start gap-2 text-xs leading-relaxed text-slate-500">
          <input v-model="agreed" type="checkbox" class="mt-0.5 h-3.5 w-3.5 shrink-0 accent-brand" />
          <span>
            我已阅读并同意
            <a href="/terms" target="_blank" rel="noopener" class="text-brand hover:underline">《用户协议》</a>
            与
            <a href="/privacy" target="_blank" rel="noopener" class="text-brand hover:underline">《隐私政策》</a>
          </span>
        </label>

        <p class="text-xs leading-relaxed text-slate-500">
          微信号是唯一登录标识。账号由管理员开通，如需参加活动请先联系客服。
          积分仅 VIP / SVIP 会员具备，用于登记时结算活动权益。
        </p>
      </motion.div>

      <motion.div :variants="rise">
        <RouterLink to="/" class="mt-6 block text-center text-xs text-slate-500 hover:text-slate-900">先随便看看场次 →</RouterLink>
      </motion.div>

      <motion.footer class="mt-8 text-center text-xs leading-relaxed text-slate-500" :variants="rise">
        <p>本站为猫爪社摄影会会员内部活动管理系统，仅限受邀会员使用。</p>
        <p class="mt-1">
          <a href="/terms" target="_blank" rel="noopener" class="hover:text-slate-700">用户协议</a>
          <span class="mx-1">·</span>
          <a href="/privacy" target="_blank" rel="noopener" class="hover:text-slate-700">隐私政策</a>
          <span class="mx-1">·</span>
          <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener" class="hover:text-slate-700">湘ICP备2026012181号-2</a>
        </p>
      </motion.footer>
    </motion.div>
  </section>
</template>

<script setup lang="ts">
/**
 * 403 要区分两种完全不同的情况，否则用户会误以为「登录失败」：
 *   - 没登录             → 引导去登录
 *   - 登录了但没有后台角色 → 说明账号本身正常，缺的是权限（最常见：账号建好了但角色没给）
 *   - 有角色但缺该模块权限 → 提示联系管理员调整
 */
import { computed, onMounted } from 'vue';
import { useSessionStore } from '../stores/session';
import { tokens } from '../api';

const session = useSessionStore();

onMounted(() => {
  // 未装载过能力时补一次，否则刷新 403 页会误判成"未登录"；
  // 没有 token 就不要发请求，免得弹出无关的"请先登录"提示
  if (!session.loaded && tokens.read()) void session.hydrate();
});

const reason = computed(() => {
  if (!session.user) {
    return {
      title: '需要先登录',
      detail: '你还没有登录，或者登录状态已过期。',
      action: '/login',
      actionText: '去登录',
    };
  }
  if (session.roles.length === 0) {
    return {
      title: '账号正常，但没有后台权限',
      detail: '这个微信号可以登录前台，但还没被授予运营 / 财务 / 管理员角色。请联系管理员在「用户管理」里给它加上对应角色。',
      action: '/login',
      actionText: '换个账号登录',
    };
  }
  return {
    title: '当前角色无权访问该模块',
    detail: `你当前的身份是：${session.roles.join('、')}。部分模块（如权限与治理）需要更高角色。`,
    action: '/',
    actionText: '返回概览',
  };
});
</script>

<template>
  <section class="flex min-h-dvh items-center justify-center bg-paper px-5">
    <div class="w-full max-w-[420px] text-center">
      <p class="font-serif text-[64px] leading-none text-[var(--line-strong)]">403</p>
      <p class="kicker mt-2">No Access</p>
      <h1 class="mt-2 font-serif text-[22px] leading-snug text-ink">{{ reason.title }}</h1>
      <p class="mx-auto mt-3 max-w-[360px] text-[12.5px] leading-relaxed text-[var(--fg-3)]">{{ reason.detail }}</p>

      <p v-if="session.user" class="mt-4 inline-flex items-center gap-2 rounded-md border border-line bg-[var(--surface)] px-3 py-1.5 text-[11.5px] text-[var(--fg-4)]">
        当前账号
        <span class="text-ink-2">{{ session.user.nickname || session.user.wechatId }}</span>
        <span class="text-[var(--fg-5)]">·</span>
        <span>{{ session.user.wechatId }}</span>
      </p>

      <div class="mt-6 flex items-center justify-center gap-2">
        <RouterLink :to="reason.action"
          class="rounded-md bg-[var(--solid)] px-4 py-2 text-[12.5px] text-[var(--solid-fg)] transition hover:bg-[var(--solid-hover)]">
          {{ reason.actionText }}
        </RouterLink>
        <RouterLink v-if="session.user" to="/login"
          class="rounded-md border border-[var(--line-strong)] bg-[var(--surface)] px-4 py-2 text-[12.5px] text-ink-2 transition hover:border-ink">
          换个账号
        </RouterLink>
      </div>

      <p class="mt-8 text-[11px] text-[var(--fg-5)]">猫爪社 · 摄影会后台</p>
    </div>
  </section>
</template>

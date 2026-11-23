/**
 * 登录页「记住账号密码」的本地记忆（前端专用、框架无关）。
 *
 * 为什么单独放在 shared/session 而不是各 app 里各写一份：
 * 两端登录页要的是同一套规则（存什么、存多久、什么时候清），
 * 分开写必然出现「前台记得、后台不记得」或「一边存了密码一边忘了清」这种不一致。
 *
 * 安全边界（重要，别随手改）：
 * - 存的是**用户自己的**登录凭据，只放在本机 localStorage，绝不上报、不随请求发出；
 * - 会话凭证（pc_access / pc_refresh）仍然只走 HttpOnly Cookie，本模块完全不碰；
 * - 用户取消勾选或退出登录时立刻抹掉，不留「关掉勾选但密码还在」的中间态。
 *
 * 为什么密码是明文存在 localStorage 而不是加密：
 * 浏览器端没有可信密钥存放位置（密钥同样得放在本地，等于把钥匙和锁放在一起），
 * 「加密后存本地」只会给人一种安全错觉，反而让用户以为可以放心在公共电脑上勾选。
 * 真正起作用的是这句：勾选框默认不勾，并且文案明确写清「仅限私人设备」。
 */
import { z } from 'zod';

/** localStorage 键名带版本号：将来格式变了，旧数据自然失效而不是炸在读端 */
export const REMEMBERED_LOGIN_KEY = 'photo_remembered_login_v1';

/** 记住多久自动失效。半年：足够长到「下次进入不用重新输入」，又不至于永久留痕 */
export const REMEMBERED_LOGIN_TTL_DAYS = 180;

/**
 * 只存账号 + 密码两个字段。
 * 用 zod 校验而不是裸 JSON.parse：localStorage 是用户可编辑的，
 * 手改坏了要当「没记住」处理，不能让登录页白屏。
 */
export const rememberedLoginSchema = z.object({
  wechatId: z.string().min(1).max(64),
  /** 允许空串：勾了「记住账号」但不想存密码时（部分用户只想要账号预填） */
  password: z.string().max(128),
  /** 写入时间戳（毫秒）。过期判断用它，不用「最后一次登录时间」 */
  savedAt: z.number().int().nonnegative(),
});

export type RememberedLogin = z.infer<typeof rememberedLoginSchema>;

/**
 * 存储后端抽象成最小接口，不直接引用 window.localStorage。
 * 好处：verify 里直接传一个内存 Map 就能测过期、损坏数据、写失败三条分支，
 * 不用 mock 全局对象；SSR/测试环境没有 localStorage 时也不会在 import 阶段就崩。
 */
export interface RememberStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface RememberOptions {
  store: RememberStore;
  /** 可注入时钟，便于确定性测试过期 */
  now?: () => number;
  /** 每次读取都用的键名；默认 REMEMBERED_LOGIN_KEY */
  key?: string;
  /** 有效期（毫秒）；默认 REMEMBERED_LOGIN_TTL_DAYS 天 */
  ttlMs?: number;
}

function defaultNow(): number {
  return Date.now();
}

/**
 * 读回上次记住的登录信息。
 *
 * 四种情况一律返回 null 而不是抛错：
 *   - 没存过；
 *   - JSON 坏了 / 字段不合规（用户手改或旧版本遗留）；
 *   - 已过期（顺手删掉，避免每次进登录页都读一遍无效数据）；
 *   - 存储被禁用（隐私模式里 localStorage 抛 SecurityError）。
 * 登录页不该因为「记不住」而进不去。
 */
export function readRememberedLogin(options: RememberOptions): RememberedLogin | null {
  const { store } = options;
  const now = options.now ?? defaultNow;
  const key = options.key ?? REMEMBERED_LOGIN_KEY;
  const ttlMs = options.ttlMs ?? REMEMBERED_LOGIN_TTL_DAYS * 24 * 3600 * 1000;

  let raw: string | null;
  try {
    raw = store.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    safeRemove(store, key);
    return null;
  }

  const result = rememberedLoginSchema.safeParse(parsed);
  if (!result.success) {
    safeRemove(store, key);
    return null;
  }

  // 时钟回拨（用户改系统时间）时 savedAt 可能在未来，
  // 这种数据不可信，按过期处理，免得「有效期」被无限拉长。
  const age = now() - result.data.savedAt;
  if (age < 0 || age > ttlMs) {
    safeRemove(store, key);
    return null;
  }
  return result.data;
}

/**
 * 写入记住的登录信息。
 *
 * 写失败（配额满 / 隐私模式禁用）时静默吞掉：用户点了「登录」，
 * 不能因为存不了密码就阻断登录本身。返回值只用于测试与将来可能的提示。
 */
export function saveRememberedLogin(
  login: { wechatId: string; password: string },
  options: RememberOptions,
): boolean {
  const store = options.store;
  const now = options.now ?? defaultNow;
  const key = options.key ?? REMEMBERED_LOGIN_KEY;
  try {
    store.setItem(key, JSON.stringify({ ...login, savedAt: now() }));
    return true;
  } catch {
    return false;
  }
}

/** 清掉记住的登录信息（取消勾选、退出登录、改密后都要调） */
export function clearRememberedLogin(store: RememberStore, key = REMEMBERED_LOGIN_KEY): void {
  safeRemove(store, key);
}

function safeRemove(store: RememberStore, key: string): void {
  try {
    store.removeItem(key);
  } catch {
    // 存储不可用时没什么可做的；下次读取本来也会失败并返回 null
  }
}

/** 供调用方拼「仅限私人设备」一类的说明文案时判断能力，避免各处写 try/catch */
export function localStorageAvailable(): boolean {
  try {
    const probe = '__photo_probe__';
    globalThis.localStorage.setItem(probe, '1');
    globalThis.localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * 浏览器环境的存储适配；隐私模式 / 禁用存储时返回 null。
 *
 * 调用方拿到 null 就当「这台设备记不住」处理：登录流程照常走，
 * 不能因为存不下密码就让人登不进来。
 */
export function browserRememberStore(): RememberStore | null {
  return localStorageAvailable() ? globalThis.localStorage : null;
}


/**
 * 跨路由「共享元素」交接：
 * 详情页点「查看票根」时把海报的位置与图记下来，票根页挂载后把同一张图从原位置飞到票根卡片上。
 * 走 sessionStorage + 时间戳，避免刷新/回退时误飞；超过 4s 的记录自动作废。
 */
export type SharedPoster = {
  src: string;
  x: number;
  y: number;
  w: number;
  h: number;
  at: number;
};

const KEY = 'photo.sharedPoster';

/** 记录一次海报交接；没图或没量到尺寸就不记（退回普通转场） */
export function rememberPoster(src: string | undefined, rect: DOMRect | null): void {
  if (!src || !rect || !rect.width || !rect.height) return;
  const payload: SharedPoster = {
    src,
    x: rect.x,
    y: rect.y,
    w: rect.width,
    h: rect.height,
    at: Date.now(),
  };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(payload));
  } catch {
    /* 隐私模式下忽略 */
  }
}

/** 取出并清空交接记录 */
export function takePoster(maxAgeMs = 4000): SharedPoster | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    const data = JSON.parse(raw) as SharedPoster;
    if (!data?.src || Date.now() - data.at > maxAgeMs) return null;
    return data;
  } catch {
    return null;
  }
}

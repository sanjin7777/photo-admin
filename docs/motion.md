# 前台动效层（Motion for Vue）

前台 `apps/web` 的动效分两层，互不替代，可以共存在同一页面上：

| 层 | 依赖 | 负责 | 入口 |
|---|---|---|---|
| Motion 层 | `motion-v@2.14.0` | 页面转场、入场编排、悬停手感、数字滚动、共享元素、投票条弹性 | `src/motion/mv.ts` + `src/components/motion/*` |
| GSAP 层（旧） | `gsap@3.13` | 出票时间线、盖章、封面飞行、概览/骑行条等既有 `m-*` 动画 | `src/motion/index.ts` + `style.css` 里的 `m-*` 类 |

> 原则：新交互优先用 Motion；已经调好手感的 GSAP 时间线不重写（性能不设预算，优先观感）。

## 组件

| 组件 | 用途 | 关键 props |
|---|---|---|
| `MTilt` | 卡片 3D 倾斜 + 柔光跟随 | `max`（默认 6°）、`scale`、`glow` |
| `MReveal` | 滚动进入 | `delay`、`y` |
| `MStagger` / `MStaggerItem` | 列表错峰入场 | `delay`、`stagger` |
| `MNumber` | 数字滚动 | `value`、`duration`、`format` |
| `MMagnetic` | 磁吸按钮 | `strength`、`max` |

只在鼠标设备启用倾斜（`usePointerPair` 内部判断 `matchMedia('(hover: hover)')`），触屏直接跳过。

## 弹簧预设

`mv.ts` 导出的 `SPRING` 预设，全部可直接传给 `:transition`：

- `soft` — 位移/入场，最常用
- `snappy` — 悬停反馈、按钮
- `glide` — 尺寸/进度条，低回弹
- `gooey` — 需要"黏"一下的小元素
- `counter` — 数字滚动

页面转场统一用 `pageTransition`（淡出 + 上移 6px，0.22s 出、0.32s 入），位于 `WebLayout.vue` 的 `<AnimatePresence mode="wait">`。

## 降级开关

- 用户在设置里关掉动效 → `html[data-motion="off"]`，`motionActive` 为 `false`，所有 Motion 组件 `:initial="false" :animate="false"`，页面直接呈现终态。
- 系统层"减少动态效果" → `App.vue` 的 `<MotionConfig :reduced-motion="'always'">`，Motion 自己接管。
- GSAP 侧继续读 `motionOn()`，行为不变。

## 共享元素（海报 → 票根）

`src/motion/shared.ts` 用 `sessionStorage` 在两条路由之间交接一次海报信息：

```ts
rememberPoster(src, rect)   // 详情页点「查看票根」时调用
takePoster(maxAge = 4000)   // 票根页挂载后调用，取出即清空
```

票根页 `playPosterToTicket()` 用一个 `fixed` 浮层从原矩形补间到票根卡片矩形（位置、尺寸、圆角、末段淡出），结束后销毁浮层，再进入原有的猫爪盖章时间线。超过 4 秒未消费的记录自动作废，刷新/回退不会误飞。

## 图片与列表手感

| 组件 | 用途 | 关键 props |
|---|---|---|
| `MImage` | 图片骨架微光 → 淡入 + 轻微缩放；`backdrop` 用自身模糊铺底 | `src`、`alt`、`fit`、`backdrop`、`eager`、`imgClass`、`shimmer`、`failedText` |
| `PosterCarousel` | 海报轮播：pointer 拖拽跟手、越界橡皮筋、松手吸附、每张图反向视差、指示点 `layoutId` 滑行、页码翻转 | `images`、`alt`、`ratioClass`、`dots` |

`PosterCarousel` 的位移用 `ref + CSS transition` 驱动（拖拽时 `transition: none`，松手恢复 `cubic-bezier(.22,1,.36,1) .55s`），不把 MotionValue 直接塞进 `style`，避免和 pointer 手势抢同一根 transform。事件 `@zoom(index)` 交给父级开灯箱。

小尺寸缩略图（服装图、投票行缩略）传 `:shimmer="false" failed-text=""`，只保留淡入。

`EventCard` 的悬停是 CSS 三件套：卡片上浮 4px + 阴影加深、封面 `scale(1.045)`、斜向扫光 `.ev-card__sheen` 与 CTA 箭头位移；由 `MTilt` 叠加 3D 倾斜。

## 示例页

`/lab/motion`（`MotionLabView.vue`，路由 `public: true`，不挂在导航上）：磁吸、3D 倾斜、错峰、弹簧开关、拖拽惯性、数字滚动、弹性增删、滚动进度、深色卡。

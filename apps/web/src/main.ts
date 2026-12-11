import { createApp } from 'vue';
import { createPinia } from 'pinia';
import Vant from 'vant';
import 'vant/lib/index.css';
import './style.css';
import App from './App.vue';
import { applyMotionMode } from './motion';
import router from './router';

// 动效模式在这里定一次：html[data-motion] 决定 CSS 是否播放动画
applyMotionMode();

createApp(App).use(createPinia()).use(router).use(Vant).mount('#app');

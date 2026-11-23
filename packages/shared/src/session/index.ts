/**
 * 前端专用子路径 `@photo/shared/session`：
 * 会话保活 / 无操作到期状态机，以及登录页「记住账号密码」的本地记忆。
 * 框架无关、时钟可注入，后端无需引入。
 */
export * from './idle';
export * from './credential';

# 狼人杀（SPA 完整修复包）

此版本 **移除对 /ui.js 的依赖**，将工具函数内联到 `public/app.js`，避免静态文件缺失或 MIME 类型错误导致的白屏。其他逻辑与事件映射保持不变。

## 本地运行
```bash
npm install   # 首次本地安装（生成 package-lock.json）
npm start
# 打开 http://localhost:3000
```

## Render 部署
- Build Command：`npm ci`（若已提交 lock），或先用 `npm install`
- Start Command：`node server.js`
- 变更静态资源后：**Manual Deploy → Clear build cache & deploy**

# 登录态与真实路由（V3 新增，实测修正）

> 来源：示例会展项目 CDP 执行踩坑。v2 多账号文档假定 token 在 localStorage，实测不符导致大量误判。

## 一、token 存哪里

本类系统（若依/RuoYi 框架）登录态 token 存于**浏览器 Cookie(Admin-Token)**，
**不是** `localStorage.Admin-Token`。

错误做法（v2 及实测踩坑）：
```javascript
await page.evaluate(t => localStorage.setItem('Admin-Token', t), token); // 页面仍跳登录页
```

正确做法（CDP 切换账号）：
```javascript
await context.clearCookies();
await context.addCookies([{ name:'Admin-Token', value:token, domain:'example.test', path:'/' }]);
await page.goto(BASE + '/workspace/index', { waitUntil:'domcontentloaded' });
```

API 调用核验：`Authorization: Bearer {token}`；判定有效性用 `GET /prod-api/getInfo` 返回 `code=200`。
`getInfo` 用文件里的 token 有效、但浏览器仍跳登录页时，通常是浏览器 Cookie 与文件 token 不同步——
从浏览器 Cookie 提取 token 写回文件，或从文件 token 注入 Cookie。

## 二、真实路由从 getRouters 获取

**不要用原型菜单的路径**，可能与真实前端路由不一致：
- 原型 `/supply/materials`（复数）→ 真实 `/supply/material`（单数）；
- `/workspace` 是 404，**首页正确路由是 `/workspace/index`**。

```python
# 取真实路由
GET /prod-api/getRouters
# 递归遍历 data[].path + children[].path，component 非空即为可访问页面
```

## 三、Vue 路由切换的两个坑

1. **注入 token 后要等守卫跳转**：`goto(BASE+'/')` 后注入 token，等约 2 秒让页面自然跳到
   `/workspace/index`，再操作；否则路由守卫未就绪会踢到 `/noRedirect` 404。
2. **`history.pushState` 不触发 Vue 路由渲染**：它只改 URL 不改视图，页面内容仍是上一个模块。
   会话已建立后改用 `page.goto(BASE+route)` 才真正切换视图（此时不会再被守卫踢走）。

## 四、CDP 连接要点

- 用 `http://localhost:9222`，**不要用 `127.0.0.1`**（Chrome 157+ host 校验会拒绝）。
- 启动浏览器须 `exec` 前台 + 后台任务托管；用 `&` 结尾会随 shell 退出被回收。
- 装 `playwright-core` 即可（`connectOverCDP` 附加本机 Chrome），无需下载浏览器。
- Git Bash 坑：以 `/` 开头的参数（路由）会被 MSYS 转成 Windows 路径；环境变量同理。
  解决办法：路由写死在 JS 内，或从 JSON 文件读取，不经 shell 传 `/` 开头字符串。

## 五、验证码登录配合

先跑 `captcha_login_closedloop.js` 建立浏览器登录态，再执行用例；不要在用例执行器里注入 token
（会破坏 UI 登录建立的完整会话）。若必须 API 方式，用 account_switcher.py 的 `--cookie-js` 输出注入片段。

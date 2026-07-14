# 登录与会话管理（auth）

## 命令

### 检测登录状态

```bash
NODE_OPTIONS="" node index.js auth check
```

输出示例（已登录）：
```json
{
  "logged_in": true,
  "account": "default",
  "username": "用户名",
  "url": "https://baijiahao.baidu.com/builder/rc/dashboard"
}
```

输出示例（未登录）：
```json
{
  "logged_in": false,
  "account": "default",
  "message": "未登录，请执行 auth login 扫码登录"
}
```

### 扫码登录

```bash
NODE_OPTIONS="" node index.js auth login
```

流程：
1. 自动打开浏览器，跳转到百度登录页
2. 切换到二维码登录方式
3. 输出二维码截图路径
4. 等待用户使用百度 APP 扫码（最长 5 分钟，二维码每 50 秒自动刷新）
5. 登录成功后自动保存会话，关闭浏览器

### 退出登录

```bash
NODE_OPTIONS="" node index.js auth logout
```

清除指定账号的浏览器缓存和会话数据。

### 列出所有账号

```bash
NODE_OPTIONS="" node index.js auth list
```

## 会话持久化

- 每个账号的浏览器会话独立保存在 `~/.baijiahao-ops/accounts/<name>/browser-data/`
- 登录后下次操作无需重新登录（除非会话过期）
- 账号元信息保存在 `~/.baijiahao-ops/accounts/<name>/meta.json`

## 多账号

```bash
# 登录第二个账号
NODE_OPTIONS="" node index.js --account work auth login

# 用指定账号发布文章
NODE_OPTIONS="" node index.js --account work publish article --title "..."

# 列出所有账号
NODE_OPTIONS="" node index.js auth list
```

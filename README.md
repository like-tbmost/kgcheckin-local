# 酷狗概念 VIP 自动签到 · 常驻运行版

基于 [develop202/kgcheckin](https://github.com/develop202/kgcheckin) 改造：**去掉 GitHub Actions / Fork / PAT / Secret / Release 二维码中转**，改为进程内直接调用酷狗 API，可长期部署在青龙面板、飞牛 NAS 或任意有 Node.js 18+ 的机器上。

## 相比原版改了什么

| 原版痛点 | 本版做法 |
|---|---|
| 每次运行 spawn 整套 Express 服务，回环 HTTP 调接口，最后强杀进程组 | 进程内直接调用精简后的 9 个 API 模块，无端口、无子进程 |
| 二维码上传公开 Release，多账号串行等待导致后面的码过期 | 终端字符画 + 本地 PNG/HTML；多账号**并行**轮询，无需公开链接 |
| Token 只在周日刷新且依赖 PAT 写回 Secret | **每次签到前静默刷新**并原子保存到本地凭据文件 |
| 多账号串行领取 8 次，容易超时 | 可配置并发池（默认 3 账号并行），单账号失败不影响其他账号 |
| GitHub cron 高负载延迟数小时、60 天不活动被停用 | 由青龙/NAS 本地定时触发，不受 GitHub 调度影响 |
| 通知渠道仅钉钉校验业务码、Markdown/Bark/SMTP 有缺陷 | 10 个渠道统一校验业务返回码，Bark 改 POST，重写 SMTP 会话 |

---

## 一、推荐部署方式：用 AI 一键部署（WorkBuddy）

> 新手直接用这种方式，把下面提示词整段发给 WorkBuddy，它会自动完成目录放置、依赖安装、登录、测试、定时任务和通知配置。不需要手动改代码。

### 1. 准备工作

- 本机已安装 WorkBuddy（Work 模式，可读写文件与执行命令）。
- 目标环境二选一：
  - **青龙面板**：已能登录，知道面板地址、账号密码，或已经把本机 SSH 密钥加到青龙容器。
  - **飞牛 NAS / 本机**：Node.js ≥ 18（飞牛可在「Docker / 应用中心」安装 Node 环境，或直接用本机跑）。
- 想收通知的话，提前准备好机器人 key（企业微信 / 钉钉 / 飞书 / Bark / Telegram 等任选一个）。

### 2. 直接复制这段提示词

```text
帮我把当前工作区里的 kgcheckin-local 项目部署到我的青龙面板（地址 xxx，账号 xxx，密码 xxx；如果你无法访问面板，就先部署到本机并告诉我需要我手动补哪一步）：

1. 把整个 kgcheckin-local 目录复制到青龙脚本目录 /ql/data/scripts/kgcheckin（若部署到本机则放在当前工作区），安装依赖 npm install。
2. 导入并设置定时任务（定时由青龙负责，脚本本身不含内置定时器）：
   - 把 qinglong-checkin.js 复制到青龙脚本目录 /ql/data/scripts/kgcheckin-checkin.js，使其在「脚本管理」中可见。
   - 在青龙「定时任务」中新建任务：名称「酷狗概念VIP签到」，命令 `node /ql/data/scripts/kgcheckin-checkin.js`，定时表达式 `15 9 * * *`（北京时间每天 09:15）。
   - 先用 `date` 确认青龙容器时区为 +0800（Asia/Shanghai）；创建后在任务列表中确认状态为「启用」。
   - 已有同名或同命令任务时直接修改其定时表达式并启用，不要重复创建，避免同一天重复签到触发频控。
3. 引导我完成酷狗扫码登录：运行 node src/cli.js qr，把终端二维码或 data/qr/login.html 展示给我，等我扫码确认后验证凭据是否写入 data/credentials.json（多账号请提示我用 --count=N 一次生成多个）。
4. 运行 node src/cli.js status 和 node src/cli.js checkin 各验证一次，把签到结果摘要发给我，注意日志中不要打印 token、userid 完整值或手机号。
5. 如需通知，询问我要用哪个渠道，把对应 key 写入 config.json 的 notify 字段并运行 npm run notify-test 验证。
6. 最后给我一份「部署完成清单」：脚本路径、定时任务表达式、凭据文件路径、常用命令、以后重新扫码登录的方法。

注意事项：
- 不要 Fork 仓库、不要创建 GitHub PAT、不要往 GitHub 上传任何凭据或二维码。
- data/credentials.json 权限设为 600，不要公开日志或把该文件发给别人。
- 若登录态失效，只需重新执行 node src/cli.js qr，不要删除其他配置。
- 全部使用中文输出，每一步给出实际命令与执行结果。
```

### 3. 步骤演示（实际交互效果）

**第 1 步｜发送提示词后，AI 会自动执行并回传类似输出：**

```text
[KG] 部署检查
[OK] 目标目录：/ql/data/scripts/kgcheckin
[OK] Node.js v22.23.4，依赖安装完成（axios、qrcode）
[OK] 已导入青龙脚本：kgcheckin-checkin，定时任务：15 9 * * *（北京时间 09:15）
[INFO] 现在开始扫码登录，请把下面的二维码用「酷狗音乐 APP」扫描...
```

**第 2 步｜AI 展示二维码（终端字符画，或打开 `data/qr/login.html` 用手机扫）：**

```text
[KG] 账号 1/1 二维码（请用酷狗 APP 扫码）
█████████████████████████████
██ ▄▄▄▄▄ ██▀ ▄▀▄▀ ██ ▄▄▄▄▄ ██
...
[INFO] 并行等待 1 个账号扫码，最长 180 秒...
[OK] 账号 1/1 扫码登录成功（userid 123***456）
[OK] 已保存 1 个账号到 /ql/data/scripts/kgcheckin/data/credentials.json
```

> 需要同时登录多个账号时，告诉 AI「我要登录 3 个账号」，它会执行 `node src/cli.js qr --count=3`，**一次性生成 3 个二维码并同时等待扫码**，不会出现后面的码过期。

**第 3 步｜AI 自动试跑签到并汇报：**

```text
[INFO] 静默刷新 1 个账号的 token...
[OK] 123***456 token 已刷新并保存
[INFO] 开始签到，共 1 个账号，并发度 3
[KG] 张三**** 开始签到
[OK] 张三**** 听歌领取成功
[OK] 张三**** 第 1 次领取成功
...
[KG] 酷狗签到成功 2026-12-25：1/1 成功，0 异常
📅 日期: 2026-12-25
📊 账号数: 1
✅ 成功: 1  ❌ 异常: 0
  🎵 听歌领取: 成功
  🎁 VIP领取: 8/8 次
  ⏰ VIP到期: 2026-12-27
```

**第 4 步｜配置通知（可选）并收尾：** AI 会询问通知渠道、写入配置、发送测试消息，最后给出部署完成清单。

### 4. AI 部署注意事项

- **凭据只存本地**：`data/credentials.json` 里是酷狗 token，等同账号登录态。不要上传到 GitHub、网盘或公开聊天；日志已默认脱敏（昵称、userid、手机号、token 均打码）。
- **青龙容器路径**：如果青龙装在 Docker 里，`/ql/data/scripts/kgcheckin` 是容器路径，AI 需要通过青龙的文件管理或 `docker cp` 放入，并设置脚本运行目录；不确定时可让 AI 先执行 `docker exec 青龙容器名 ls /ql/data/scripts` 确认。
- **不要复用上游 Secret 流程**：本版不需要 PAT、不需要 Fork、不需要 `USERINFO` Secret；如果是从原版迁移，把原 Secret `USERINFO` 的 JSON 数组内容交给 AI 写入 `data/credentials.json` 即可（格式见下文）。
- **多账号/多设备**：`CONCURRENCY` 控制同时签到的账号数；领取间隔默认 30 秒，不建议调太短，容易触发酷狗频控。
- **重新登录**：token 彻底失效时只要重新执行 `node src/cli.js qr`，原有配置、通知、定时任务都不用动。

---

## 二、手动部署（备选）

### 青龙面板

1. 把 `kgcheckin-local` 整个目录放到 `/ql/data/scripts/kgcheckin`。
2. 在该目录执行 `npm install`（或把 `axios`、`qrcode` 加入青龙依赖管理）。
3. 导入 `qinglong-checkin.js` 为 JS 脚本（若目录不在默认位置，设置环境变量 `KGCHECKIN_DIR`）。
4. 新建定时任务：`15 9 * * *`（北京时间每天 09:15），命令为 `node /ql/data/scripts/kgcheckin-checkin.js`。
5. 首次登录：进入目录执行 `node src/cli.js qr`，扫码保存凭据。

### 飞牛 NAS / 本机 Linux / Windows

```bash
cd kgcheckin-local
npm install
cp config.example.json config.json   # 按需填写通知渠道
node src/cli.js qr                    # 扫码登录（支持 --count=N）
node src/cli.js checkin               # 立即签到一次
```

定时执行（Linux/NAS crontab，北京时间每天 09:15）：

```cron
15 9 * * * cd /path/to/kgcheckin-local && /usr/bin/node src/cli.js checkin >> data/cron.log 2>&1
```

Windows 可用「任务计划程序」调用 `node C:\path\to\kgcheckin-local\src\cli.js checkin`。

---

## 三、配置说明

### 凭据文件 `data/credentials.json`

扫码/手机号登录后自动生成，也可从原版 `USERINFO` Secret 迁移：

```json
{
  "users": [
    { "userid": "123456789", "token": "你的酷狗token" },
    { "userid": "987654321", "token": "另一个账号的token" }
  ]
}
```

程序会在刷新 token 后原子写回此文件（带文件锁，并发安全）。

### `config.json`

| 字段 | 默认值 | 说明 |
|---|---|---|
| `concurrency` | 3 | 同时签到的账号数 |
| `claimIntervalMs` | 30000 | 同一账号相邻两次 VIP 领取的间隔（毫秒） |
| `requestTimeoutMs` | 12000 | 单次请求超时（毫秒） |
| `refreshOnEveryRun` | true | 每次签到前静默刷新 token（建议保持开启） |
| `credentialsFile` | data/credentials.json | 凭据路径 |
| `proxy` | 空 | 可选 HTTP 代理，如 `http://127.0.0.1:7890` |
| `notify` | 全空 | 通知渠道密钥，键名与环境变量一致 |

所有配置项都可用同名环境变量覆盖：`CONCURRENCY`、`CLAIM_INTERVAL_MS`、`REQUEST_TIMEOUT_MS`、`REFRESH_ON_EVERY_RUN`、`CREDENTIALS_FILE`、`KUGOU_API_PROXY`、`KG_CONFIG`、`KG_DATA_DIR`、`KGCHECKIN_DIR`，以及下表中的通知密钥。

### 通知渠道（全部可选，可同时配置多个）

| 渠道 | 配置键 / 环境变量 |
|---|---|
| 企业微信机器人 | `WECOM_BOT_KEY` |
| 钉钉机器人 | `DINGTALK_BOT_KEY`、`DINGTALK_SECRET`（加签可选） |
| 飞书机器人 | `FEISHU_BOT_KEY` |
| 云湖机器人 | `YUNHU_BOT_KEY` |
| Server酱 | `SERVERCHAN_SENDKEY` |
| PushPlus | `PUSHPLUS_TOKEN`、`PUSHPLUS_TOPIC`（可选） |
| Telegram | `TG_BOT_TOKEN`、`TG_CHAT_ID` |
| Bark | `BARK_KEY`、`BARK_GROUP`（可选） |
| Discord | `DISCORD_WEBHOOK` |
| 邮箱 SMTP | `MAIL_HOST`、`MAIL_PORT`、`MAIL_USER`、`MAIL_PASS`、`MAIL_TO` |

配置任意一项后，运行 `npm run notify-test` 可验证是否送达。

### 常用命令

```bash
node src/cli.js checkin                    # 签到（刷新 token + 并发签到 + 发通知）
node src/cli.js qr                         # 扫码登录（生成 + 并行等待）
node src/cli.js qr gen --count=3            # 仅生成 3 个二维码（PNG/HTML/终端）
node src/cli.js qr wait --timeout=180       # 仅等待已生成的二维码
node src/cli.js qr --replace                # 登录后替换已有账号（默认追加/更新）
node src/cli.js sms send 138****1234        # 发送短信验证码
node src/cli.js sms login 138****1234 123456 # 手机号登录
node src/cli.js status                     # 查看账号与配置状态
node src/cli.js notify-test                # 发送测试通知
node src/cli.js test                       # 自检（模块/配置/登录态）
```

---

## 免责声明

本项目仅供技术学习与个人使用，请尊重版权、支持正版，勿用于商业或非法用途；因使用本项目产生的任何后果由使用者自行承担。API 调用逻辑源自 [MakcRe/KuGouMusicApi](https://github.com/MakcRe/KuGouMusicApi)，改造基础来自 [develop202/kgcheckin](https://github.com/develop202/kgcheckin)。

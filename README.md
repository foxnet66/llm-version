# 模型雷达

面向 OpenAI 版本发布的小型监测台，首个追踪目标是 GPT-6.3 Astra。运行环境为 Node.js 22 或更新版本，截图功能需要 Chrome 或 Chromium。项目无 npm 运行依赖，监测记录、通知队列和截图保存到本地目录。

## 启动

```sh
npm start
```

访问 [本机监测台](http://127.0.0.1:4173)。服务按来源的到期时间核验。可以手动提前扫描，也可以添加要监测的 OpenAI 模型 ID。桌面通知需要浏览器授权并保持监测页打开。关掉网页后，配置了 HTTPS Webhook 的 Node 进程可以继续投递。

静态预览可浏览资料快照。添加关注、立即扫描和截图取证需要连接 Node 后台。预览页添加失败时，可打开弹窗里的本地监测台链接继续填写。

## Vercel 网页监测

Vercel 使用 `npm run build` 构建网页，由 `api/live.mjs` 读取公开来源。使用项目根目录及仓库里的 `vercel.json`。每个来源按独立周期使用 CDN 缓存，初次打开和点击扫描均可核验数据。保持页面打开可继续监测、生成文案和接收浏览器通知。关注列表和最近 100 条变化保存在当前浏览器。

网页打开时，OpenAI 目录旗舰变化或关注模型被收录、移除，会自动生成一张可下载的 PNG 核验快照。图片按检测当时的目录数据绘制，记录模型 ID、来源、核验时间和响应 SHA-256。每个浏览器保留最近 20 张，清除网站数据会清除证据，重要证据可先下载。Vercel 网页模式无需数据库、云浏览器、额外定时任务或付费模型。

关页后继续扫描、投递 Webhook 和自动截取原网页依赖常驻 Node 服务。

| 环境变量 | 默认值与用途 |
| --- | --- |
| `PORT` | `4173` |
| `RADAR_INTERVAL_SECONDS` | OpenAI 官方目录，`60` 秒 |
| `RADAR_FORECAST_INTERVAL_SECONDS` | LLM Countdown，`1800` 秒 |
| `RADAR_MARKET_INTERVAL_SECONDS` | Polymarket，`300` 秒 |
| `RADAR_MAX_CHANGE_SCREENSHOTS` | `100` 张变动截图，设为 0 可关闭变动截图 |
| `RADAR_DATA_DIR` | 项目下的 `data/` |
| `CHROME_PATH` | 自动寻找常见 Chrome/Chromium 路径，可配置绝对路径 |
| `RADAR_WEBHOOK_URL` | 自有的 HTTPS 接收端，留空时仅记录站内通知 |
| `RADAR_HOST` | `127.0.0.1`，用于配置监听地址 |
| `RADAR_PUBLIC_ORIGIN` | 使用反向代理时设置浏览器访问的完整源，例如 `https://radar.example.com` |

Webhook 接收 JSON，包含 `text` 草稿和 `event` 详情。接收端可使用 `Idempotency-Key` 去重。首次建立市场基线时不会推送，之后的推送失败会退避重试，最多 5 次。监测台的通知记录显示投递状态。

## 成本控制

默认每分钟检查官方目录，每 5 分钟检查市场，每 30 分钟检查第三方预测。连续运行一天约发出 1,776 次后台来源轮询，比每分钟查询全部三个来源少约 59%。手动扫描和截图访问另计。每个扫描间隔支持配置为 30–86400 秒。手动点击会复用近期核验结果，每个来源默认至少间隔 60 秒。

默认最多保留 100 张变动截图及每个来源的首次截图，每张新增截图上限 2 MiB，PNG 的默认预算上限约 206 MiB。截图用满后仍会记录变化、生成草稿并发通知。既有证据由使用者保留，可调高上限继续保存。草稿使用模板，不运行付费模型。服务可在本机运行，使用自选的托管或通知渠道时，其费用由服务商计费。

## 发布信号与证据

- OpenAI 公开模型目录以精确模型 ID 匹配。目录收录、移除或旗舰位变动会产生通知。目录记录只能说明公开文档里出现了该 ID，账户能否调用取决于实际权限。 [OpenAI 目录](https://developers.openai.com/api/docs/models/all)
- LLM Countdown 的参考日或日期窗口变化会产生通知。 [预测与依据](https://llmcountdown.com/models/openai)
- Polymarket 保留最靠前的三条开放合约报价。领先合约变化、相对上次提醒的报价波动达到 15¢，或开放合约全部结束时会产生通知。合约涵盖 Astra 6.3 及后续版本。 [市场规则](https://polymarket.com/event/gpt-astra-6pt3-released-on-20261208)
- Reddit 帖子是首版手工整理的线索，可从信号列表打开原帖。
- 服务首次核验每个来源及记录变化时会保存 PNG。OpenAI 与 LLM Countdown 使用重新打开后的来源页面截图。Polymarket 使用当次公开 API 报价生成取证截图，包含核验时间和响应的 SHA-256。截图另记捕获时间。
- 草稿由实际观测值和来源链接按模板生成，可复制编辑。渠道发送由 Webhook 接收方控制。

## 常驻运行与升级

在小型主机上用现有进程管理器（macOS 的 launchd 或 Linux 的 systemd）运行 `node server.mjs`，工作目录设为项目目录。截图时以普通用户运行 Chrome。远程访问可以通过 SSH 转发，或使用带访问控制的 HTTPS 反向代理并保留原始 Host。重启或升级前备份 `RADAR_DATA_DIR`，同一数据目录同时只运行一个实例。升级时替换代码，保留数据目录并重启服务。用 `npm run check` 检查脚本语法。

## 首页图片

首页图片存于 [assets/observatory.jpg](assets/observatory.jpg)，由内置 ImageGen 生成。生成提示词如下。

> Wide 3:2 dark cinematic editorial photograph for a Chinese AI release tracking dashboard hero. A single large realistic radio telescope dish array antenna stands on a ridge on the RIGHT half of the frame, aimed up to the upper right at a subtle field of stars. Night observatory, striking deep almost black petrol green shadows (#071e1a), muted turquoise mint light glowing along the mesh dish and from a faint mist behind it, a few distant stars. Premium technical publication art direction. The left third falls entirely into plain near-black deep green, for headline overlay. Add very understated thin concentric radar targeting arcs around the dish, lightly plotted like scientific glass instrumentation, almost invisible. No text, no numbers, no watermark, no lettering, no border. Convincing steel supports and parabolic white mesh, cinematic exposure, restrained, rich fine grain, great contrast, no city or people.

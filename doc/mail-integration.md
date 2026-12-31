# Cloud Mail 合并与兼容性验证

本轮在独立工作树 `cloud-mail-integration` 的 `integration/mail-7b1db17` 分支完成候选合并。验证使用本地临时数据和本地主站副本。生产环境沿用原版。

## 历史和下次合并

| 引用 | 本轮快照 | 作用 |
| --- | --- | --- |
| `origin/main` | `f313f7bf83066db5b348aba2084dde50e8fc3282` | 私有仓库上次回滚后的基线，待合并的第一父提交 |
| `upstream/main` | `7b1db1734e528829cebe9c1c5e7ce123f7866dbe` | maillab/cloud-mail 本轮核对的主分支，待合并的第二父提交 |
| `SubscribeTaFFyNya` | `1cbac40` | 浏览器联调用的主站源码，未修改 |

私有历史的 `679cb4c` 和上游的 `b62deec` 有同一份 Git 文件树 `36b4f4cff12b2f08b7bde7946636ce609f9c5e48`。两个仓库的提交身份不同，`git merge-base f313f7b 7b1db17` 找不到共同祖先。本次在新工作树进行一次允许无共同祖先的合并，以最新邮件核心为基础，逐项接回主站兼容代码及私有配置。原始工作树及上一轮兼容实验均保留。本机旧 main 仍位于 `565659e`，比本轮私有远端快照少 48 个提交。

当前只准备好合并内容。保留两个父提交的正式合并提交记录下来后，Git 才会认识这段共同历史。后续同步要保留这个合并提交，避免 squash、重建历史或强推。下次从已发布的私有 main 新建集成分支，更新上游引用，先检查共同祖先，再做常规合并并运行下方测试。首次合并的冲突处理策略不应沿用到以后的更新。

## 兼容边界

| 位置 | 保留内容及理由 |
| --- | --- |
| [路由](../mail-worker/src/site/routes.js) 和 [权限](../mail-worker/src/site/access.js) | 主站博客、工具、聊天和旧自动化接口在共享鉴权中间件之后注册。聊天允许游客读取公开内容，写操作由业务层校验身份。原主站业务路由未迁去邮箱后台。 |
| [共享会话](../mail-worker/src/site/session.js) 和 [登录限流](../mail-worker/src/site/throttle.js) | 沿用原 KV 的 `auth-uid:`、登录代次、30 天有效期与 `.crazychaos.top` 的 HttpOnly Cookie。HTTP、主站和 WebSocket 共用同一个会话来源。上游 D1 缓存表仍可用，登录态不做双写。密码登录仍强制开启人机验证。 |
| [数据库升级](../mail-worker/src/init/init.js) 和 [私有表](../mail-worker/src/site/migrations.js) | 自动补齐缺列，旧授权引用保持原编号。按实际权限记录查找文件夹权限，避免把已有 37、38 号主站权限复用成文件夹权限。新建库赋予默认角色文件夹权限，升级时不自动扩权。历史发件地址及已读状态只回填一次。 |
| [第三方登录](../mail-worker/src/service/oauth-service.js) | 兼容原 Linux DO 配置。旧版仅支持 Linux DO，因此把平台为空或 0 的历史绑定归入该平台。跨平台相同编号分开查找，首次绑定要带刚验证身份的短时 Cookie。 |
| [前端会话](../mail-vue/src/site/session.js) | 邮箱前端沿用上游。去掉邮箱内的博客管理页面，博客和工具仍由主站管理，角色授权继续可用。保留旧地址别名、默认域名、时间排序、共享登录及换号清理。相对本轮上游，`mail-vue/src` 共修改 11 个文件并新增 1 个。 |
| 发布入口 | 私有部署工作流、Wrangler 配置、原静态响应头沿用私有版本。保留初始化检查入口和聊天定时任务。 |

## 隔离验证结果

- [路由基线](../mail-worker/test/offline/routes.txt) 是私有版 159 条与上游 73 条静态 HTTP 方法及路径的并集，共 173 条。实际注册清单无缺失。路由存在性只说明入口保留，业务行为另做抽样联调。
- 3 个 Vitest 文件共 13 项通过。覆盖邮件搜索及分页排序、星标、摘要和详情隔离、部分迁移重试、角色授权、登录凭据优先级、WebSocket 跨域和订阅范围。
- [升级演练](../mail-worker/test/offline/upgrade.cjs) 在本机 workerd 中使用临时 D1、KV、R2 和 Durable Object。按旧版、候选版、旧版、候选版的顺序复用同一组测试数据。旧版先登录并写入数据，升级后旧会话和授权仍一致，切回旧 Worker 可以读取新写入的博客、工具和群消息，再升级也通过。
- 实测主站昵称、名片、文章发布和读取、评论、RSS、工具列表和详情、上传、登录后下载和 HTML 预览响应、群组加入及双用户消息，以及旧自动化接口的授权、用户创建和邮件读取。验证了匿名下载、未授权管理和跨用户邮件详情访问被拒绝。
- 邮件测试包括原始 MIME 收信事件、区分信封发件人和邮件头、两个站内账号收发、附件类型和内容、WebSocket 新邮件通知、文件夹、回收站和恢复。模拟 Linux DO、GitHub、Google 返回相同编号，校验旧绑定与新绑定各自独立。
- 前端发布构建通过，生成 `mail-worker/dist/index.html` 及 `_headers`。分析页分块约 578 kB，Vite 发出体积提示。Chrome 在拦截外部连接的环境中使用本地主站和构建产物。测试桌面与 390 像素移动布局、搜索、详情、返回、排序、设置和管理入口、失效本地令牌恢复、模拟 Linux DO 回调。主站首页、博客、工具、聊天、模板的新旧版共十页均能识别同一账号，两端发起的登录与退出分别通过。
- 测试用 Node 24.7 和 pnpm 11.25。旧版初始化会打印已不存在的 `auto_refresh_time` 字段提示。拒绝访问的测试会产生预期的错误日志。测试未使用生产密钥、生产数据或真实外发服务。

## 重跑

以下 PowerShell 命令从候选仓库根目录运行。将旧版源码和依赖导出到单独的临时目录。也可以直接把一个已安装依赖的干净旧版 `mail-worker` 目录传给 `test:upgrade`。如果旧源码和依赖分开存放，第二个参数为包含旧版 `node_modules` 的目录。

```powershell
$fixture = Join-Path $env:TEMP ("cloud-mail-fixture-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $fixture | Out-Null
$archive = Join-Path $fixture 'worker.tar'
git archive --format=tar --output=$archive f313f7b -- mail-worker
tar.exe -xf $archive -C $fixture
$oldWorker = Join-Path $fixture 'mail-worker'
pnpm.cmd --dir $oldWorker install --frozen-lockfile --ignore-scripts
pnpm.cmd --dir mail-worker install --frozen-lockfile --ignore-scripts
pnpm.cmd --dir mail-vue install --frozen-lockfile --ignore-scripts
pnpm.cmd --dir mail-worker run test:offline
pnpm.cmd --dir mail-worker run test:upgrade $oldWorker
pnpm.cmd --dir mail-vue run build
git diff --cached --check
```

**注意** 现有 `mail-worker/package.json` 中的裸 `test` 脚本会执行 Wrangler 测试环境部署。离线检查使用上方两个带后缀的命令。浏览器联调单独运行，以上脚本只重跑接口、数据库、运行时及构建检查。

## 发布前及回退

1. 确认远端两端是否仍在上表版本。核对待合并的两个父提交、无冲突以及暂存区差异。待批准再提交，保留私有 main 的原有祖先。
2. 在任何正式迁移前保留 D1 可恢复备份、旧 Worker 版本和绑定清单。核对实际旧库的 OAuth 平台值、重复邮箱、历史权限、登录验证码配置、回调地址、KV 命名空间、R2 存储桶、MailHub 和定时触发器。已有角色是否开放新建文件夹由管理员单独决定。
3. 正式环境首轮验证优先检查主站旧会话、邮箱登录、名片、评论、工具、聊天、邮件收发及附件。第三方授权、Turnstile、外部投递、真实入站路由和外部通知需在实际配置下验证。旧邮箱标签页如仍加载历史脚本，应刷新后使用新版摘要与详情接口。
4. 回退演练验证的是旧程序读取兼容数据的能力。旧程序没有文件夹等新功能，且只支持单一第三方身份来源。若已启用多平台绑定，回退时要先隔离旧 OAuth 入口并核对绑定。保留新写入的数据和新增列，避免直接用旧快照覆盖期间的邮件和主站记录。

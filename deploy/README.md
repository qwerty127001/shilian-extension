# 自建解析服务（可选，推荐）

拾链默认使用上游公开解析节点 `https://lz.qaiu.top`。它适合先体验，但有公共频率限制，且 123 云盘、UC 网盘、大文件等通常需要登录态。需要稳定使用时，在本机或自己的服务器上运行开源项目 [`qaiu/netdisk-fast-download`](https://github.com/qaiu/netdisk-fast-download) 即可。

> 拾链只调用它的公开 HTTP API，不修改、不内嵌上游代码。解析能力、可用网盘与限制随上游版本变化；本项目不是上游官方客户端。

## 方式一：Docker Compose（推荐）

已安装 Docker Desktop / Docker Engine 时，在本目录执行：

```bash
docker compose up -d
```

验证服务是否在线：

```bash
curl http://127.0.0.1:6401/v2/statisticsInfo
```

然后在扩展里打开 **设置 → 解析服务 → 自定义**，填写：

```text
http://127.0.0.1:6401
```

`docker-compose.yml` 只把端口绑定到 `127.0.0.1`，不会暴露到局域网。

## 方式二：一条 Docker 命令

```bash
docker run -d --name shilian-nfd -p 127.0.0.1:6401:6401 --restart unless-stopped -e TZ=Asia/Shanghai ghcr.io/qaiu/netdisk-fast-download:latest
```

停止并删除：

```bash
docker rm -f shilian-nfd
```

## 方式三：Windows 发行包

上游为 Windows 提供带运行环境的压缩包：

1. 打开 [Releases](https://github.com/qaiu/netdisk-fast-download/releases) 下载最新的 `netdisk-fast-download-windows-amd64.zip`；
2. 解压后进入 `bin` 目录，运行 `run.bat`（或按上游说明安装为服务）；
3. 默认内置网页/API 端口为 `6401`。在扩展设置里填 `http://127.0.0.1:6401`。

Linux / 服务器部署、Nginx 反向代理、Docker 国内镜像等以[上游 README](https://github.com/qaiu/netdisk-fast-download) 为准。

## 配置登录态（123 云盘 / UC / 夸克大文件等）

公开节点没有共享登录账号。需要解析受限分享时，必须在你自己的实例里配置**你自己的**账号凭据：

1. 先创建一个临时容器，把镜像内置的 `resources` 配置导出来：

   ```bash
   mkdir -p resources db logs
   docker create --name nfd-config ghcr.io/qaiu/netdisk-fast-download:latest
   docker cp nfd-config:/app/resources/. ./resources
   docker rm nfd-config
   ```

2. 编辑 `resources/app-dev.yml`，按上游说明填写 `auths`。例如：

   ```yaml
   auths:
     # 夸克 / UC：大于约 10 MiB 的文件会查询会员接口
     qk:
       cookie: "你自己的夸克 Cookie"
     uc:
       cookie: "你自己的 UC Cookie"
     # 123 云盘：优先使用浏览器登录后的 Authorization / authorToken
     ye:
       authorization: "你自己的 123 Authorization"
   ```

   更多写法（账号密码、城通 refresh_token 等）见上游 [README 的认证信息配置说明](https://github.com/qaiu/netdisk-fast-download#认证信息配置说明)。账号密码可能触发验证码，优先使用 token / Cookie。

3. 在 `docker-compose.yml` 中取消 `volumes` 的注释，再执行：

   ```bash
   docker compose up -d
   ```

4. 不要把带有 Cookie / Token 的 `resources` 目录发给别人或提交到版本库。拾链扩展本身**不收集也不保存**这些凭据；认证信息只配置在解析服务端。

## 常见问题

| 现象 | 处理 |
|---|---|
| 扩展提示无法连接解析服务 | 确认容器在运行：`docker ps --filter name=shilian-nfd`，并先 `curl http://127.0.0.1:6401/v2/statisticsInfo` 能返回 JSON。 |
| 解析返回「请登录 / 5112 / 23018」 | 这是网盘的登录态/会员限制。在自建实例 `app-dev.yml` 配置 `auths` 后重启容器；仅靠扩展无法代你登录。 |
| 公共节点 429 或解析很慢 | 公共节点限流。稍后重试，或切换自建实例；拾链批量解析会逐个请求并自动限速。 |
| 直链过一会儿就失效 | 网盘直链通常有时效。在结果面板点击「重试」重新解析；过期直链不会继续显示为可用状态。 |
| 端口 6401 被占用 | 修改 `docker-compose.yml` 的映射（例如 `127.0.0.1:16401:6401`），扩展设置里填对应端口即可。 |
| 远程服务器 | 用 HTTPS 域名反向代理到该服务，在扩展设置里填写 `https://你的域名`；不要使用来源不明的公共解析实例，解析请求会包含你主动提交的分享链接与提取码。 |

## 上游许可与致谢

`qaiu/netdisk-fast-download` 使用 MIT License，项目地址：<https://github.com/qaiu/netdisk-fast-download>。本目录仅提供部署示例，未打包或修改上游二进制。

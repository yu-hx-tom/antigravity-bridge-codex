# Docker 部署

本目录提供 Linux Docker 部署配置。Mihomo 不会安装或启动，所有外网请求使用宿主机已有 HTTP/HTTPS 代理。

## 准备认证文件

将已有认证文件放入项目根目录的 `data/auths/`：

```text
data/
└── auths/
    ├── account-1.json
    └── account-2.json
```

容器启动后会直接读取该目录，并将刷新后的认证信息写回 `data/auths`。

## 启动

在本目录执行：

```bash
docker compose up -d --build
docker compose logs -f
```

访问 `http://NAS_IP:8787/`，健康检查地址为 `http://NAS_IP:8787/health`。

如宿主机代理地址不同，在启动前设置：

```bash
export HTTP_PROXY=http://宿主机地址:端口
export HTTPS_PROXY=http://宿主机地址:端口
docker compose up -d --build
```

OpenAI 兼容 Base URL：

```text
http://NAS_IP:8787/v1
```

首次部署建议先确认 `/status` 中已加载账号，再调用 `/v1/models`。

# MCP Gateway

统一认证网关 —— 让 AI 快速接入企业内部系统。

通过一份 YAML 配置文件，自动将内部系统的 API 注册为 [MCP (Model Context Protocol)](https://modelcontextprotocol.io/) Tools，统一处理 SSO / JWT / 用户名密码认证，AI 客户端（Claude Desktop、Cursor 等）即装即用。

## 特性

- **配置驱动**：新增系统只需编辑 `systems.yaml`，无需写代码
- **三种认证**：SSO (OAuth2 + PKCE)、JWT (自动刷新)、用户名密码 (Cookie 管理)
- **自动重认证**：Token 过期自动刷新，401/403 自动重新登录
- **SSO 浏览器登录**：OAuth2 系统自动打开浏览器，登录后回调自动完成
- **TypeScript**：完整类型支持，易于扩展

## 快速开始

### 安装

```bash
pnpm install
pnpm build
```

### 配置系统

编辑 `src/config/systems.yaml`，按示例添加你的内部系统：

```yaml
systems:
  - name: my-system
    description: 我的内部系统
    baseUrl: https://app.example.com
    auth:
      type: sso          # sso | jwt | basic
      sso:
        authorizeUrl: https://sso.example.com/oauth2/authorize
        tokenUrl: https://sso.example.com/oauth2/token
        clientId: your-client-id
        scope: user_id
        callbackPort: 9527
    tools:
      - name: get_data
        method: GET
        path: /api/data
        description: 获取数据
```

### 接入 AI 客户端

在 Claude Desktop 的 `claude_desktop_config.json` 或 Cursor 的 MCP 设置中添加：

```json
{
  "mcpServers": {
    "gateway": {
      "command": "node",
      "args": ["/path/to/mcp-gateway/dist/index.js"]
    }
  }
}
```

### 开发模式

```bash
pnpm dev
```

### 指定配置文件

```bash
MCP_GATEWAY_CONFIG=/path/to/your/systems.yaml node dist/index.js
```

## 认证方式

### SSO (OAuth2 Authorization Code + PKCE)

适用于接入企业 SSO 的系统。首次调用时自动打开浏览器完成登录，Token 自动缓存和刷新。

```yaml
auth:
  type: sso
  sso:
    authorizeUrl: https://sso.example.com/oauth2/authorize
    tokenUrl: https://sso.example.com/oauth2/token
    loginPortal: https://sso.example.com/login    # 可选：统一登录门户
    clientId: your-client-id
    scope: user_id
    callbackPort: 9527
```

### JWT

适用于有独立登录 API 的系统。支持自动 Token 刷新。

```yaml
auth:
  type: jwt
  jwt:
    loginUrl: https://api.example.com/auth/login
    refreshUrl: https://api.example.com/auth/refresh
    tokenField: access_token
    refreshField: refresh_token
    expiresIn: 3600
```

### 用户名密码

适用于传统 Web 系统。自动管理 Cookie/Session。

```yaml
auth:
  type: basic
  basic:
    loginUrl: https://erp.example.com/api/login
    cookieName: SESSION_ID
```

## 内置管理 Tool

| Tool | 说明 |
|------|------|
| `auth_status` | 查看所有系统的认证状态 |
| `auth_login` | 登录指定系统（SSO 弹浏览器，JWT/Basic 传用户名密码） |
| `auth_logout` | 登出指定系统或所有系统 |

## 项目结构

```
src/
├── index.ts              # MCP Server 入口 + Tool 自动注册
├── config/
│   ├── systems.yaml      # 系统配置（改这个文件就行）
│   ├── types.ts          # 类型定义
│   └── loader.ts         # 配置加载
├── auth/
│   ├── types.ts          # AuthProvider 接口
│   ├── sso-provider.ts   # OAuth2 SSO 认证
│   ├── jwt-provider.ts   # JWT 认证 + 自动刷新
│   ├── basic-provider.ts # 用户名密码认证
│   └── manager.ts        # 统一认证管理
└── proxy/
    └── requester.ts      # HTTP 请求 + 凭据注入 + 自动重认证
```

## License

MIT

/**
 * MCP Gateway 入口
 * 从 systems.yaml 自动注册 MCP Tools，统一处理认证
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { loadConfig } from './config/loader.js';
import { AuthManager } from './auth/manager.js';
import { ProxyRequester } from './proxy/requester.js';
import type { SystemConfig, ToolConfig, ParamConfig } from './config/types.js';

// ── 初始化 ──

const config = loadConfig();
const authManager = new AuthManager();
const requester = new ProxyRequester(authManager);

// 注册所有系统
for (const system of config.systems) {
  authManager.registerSystem(system);
}

// ── 创建 MCP Server ──

const server = new McpServer({
  name: 'mcp-gateway',
  version: '0.1.0',
});

// ── 注册认证管理 Tool ──

server.tool(
  'auth_status',
  '查看所有内部系统的认证状态',
  {},
  async () => {
    const status = authManager.getStatus();
    const lines = Object.entries(status).map(([name, authed]) =>
      `- ${name}: ${authed ? '✅ 已认证' : '❌ 未认证'}`
    );
    return {
      content: [{ type: 'text', text: lines.join('\n') || '没有注册任何系统' }],
    };
  }
);

server.tool(
  'auth_login',
  '登录指定内部系统（JWT/Basic 需要用户名密码，SSO 会打开浏览器）',
  {
    system: z.string().describe('系统名称'),
    username: z.string().optional().describe('用户名（JWT/Basic 认证需要）'),
    password: z.string().optional().describe('密码（JWT/Basic 认证需要）'),
  },
  async ({ system, username, password }) => {
    try {
      const params: Record<string, string> = {};
      if (username) params.username = username;
      if (password) params.password = password;

      const success = await authManager.authenticate(system, params);
      return {
        content: [{
          type: 'text',
          text: success
            ? `✅ ${system} 登录成功`
            : `❌ ${system} 登录失败，请检查凭据或网络`,
        }],
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: 'text', text: `❌ 登录异常: ${msg}` }] };
    }
  }
);

server.tool(
  'auth_logout',
  '登出指定系统（或所有系统）',
  {
    system: z.string().optional().describe('系统名称，不填则登出所有'),
  },
  async ({ system }) => {
    if (system) {
      authManager.logout(system);
      return { content: [{ type: 'text', text: `已登出 ${system}` }] };
    } else {
      authManager.logoutAll();
      return { content: [{ type: 'text', text: '已登出所有系统' }] };
    }
  }
);

// ── 自动注册内部系统的 Tools ──

function paramConfigToZod(param: ParamConfig) {
  let schema: z.ZodTypeAny;
  switch (param.type) {
    case 'number':
      schema = z.number();
      break;
    case 'boolean':
      schema = z.boolean();
      break;
    default:
      schema = z.string();
  }

  if (param.default !== undefined) {
    schema = schema.optional().default(param.default);
  } else if (!param.required) {
    schema = schema.optional();
  }

  return schema.describe(param.description);
}

function registerSystemTools(system: SystemConfig): void {
  for (const tool of system.tools) {
    // 构建 Zod schema
    const shape: Record<string, z.ZodTypeAny> = {};

    if (tool.params) {
      for (const [key, param] of Object.entries(tool.params)) {
        shape[key] = paramConfigToZod(param);
      }
    }

    if (tool.body) {
      for (const [key, param] of Object.entries(tool.body)) {
        shape[key] = paramConfigToZod(param);
      }
    }

    // Tool 名称格式: systemName__toolName
    const toolName = `${system.name}__${tool.name}`;
    const toolDesc = `[${system.description}] ${tool.description}`;

    server.tool(toolName, toolDesc, shape, async (args) => {
      try {
        const result = await requester.execute(system, tool, args as Record<string, unknown>);
        const text = typeof result === 'string'
          ? result
          : JSON.stringify(result, null, 2);

        return {
          content: [{ type: 'text', text }],
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text', text: `❌ 请求失败: ${msg}` }],
          isError: true,
        };
      }
    });

    console.error(`[Gateway] 已注册 Tool: ${toolName}`);
  }
}

for (const system of config.systems) {
  registerSystemTools(system);
}

// ── 启动 ──

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[Gateway] MCP Gateway 已启动，等待连接...');
}

main().catch((err) => {
  console.error('[Gateway] 启动失败:', err);
  process.exit(1);
});

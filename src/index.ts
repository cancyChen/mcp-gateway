#!/usr/bin/env node
/**
 * MCP Gateway 入口
 * 支持通过 systems.yaml 预加载系统，也支持运行时动态注册/注销系统
 * 无配置文件时以无状态模式启动，由 AI 客户端通过工具动态注册系统
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { loadConfig } from './config/loader.js';
import { AuthManager } from './auth/manager.js';
import { ProxyRequester } from './proxy/requester.js';
import { SystemManager } from './system-manager.js';

// ── 初始化 ──

const config = loadConfig();
const authManager = new AuthManager();
const requester = new ProxyRequester(authManager);

// ── 创建 MCP Server ──

const server = new McpServer({
  name: 'mcp-gateway',
  version: '0.2.0',
});

// ── 系统管理器 ──

const systemManager = new SystemManager(server, authManager, requester);

// 预加载 systems.yaml 中的系统（可选）
for (const system of config.systems) {
  systemManager.registerSystem(system);
}

// ── 系统管理 Tools（动态注册/注销系统）──

server.registerTool(
  'system_register',
  {
    description: '动态注册一个内部系统及其 API 工具。传入完整的系统配置 JSON（与 systems.yaml 格式一致）',
    inputSchema: {
      config: z.string().describe(`系统配置 JSON 字符串，格式示例：
{
  "name": "my-api",
  "description": "我的 API 系统",
  "baseUrl": "https://api.example.com",
  "auth": { "type": "basic", "basic": { "loginUrl": "https://api.example.com/login" } },
  "tools": [{
    "name": "get_user",
    "method": "GET",
    "path": "/api/users/{userId}",
    "description": "获取用户信息",
    "params": { "userId": { "type": "string", "description": "用户 ID", "required": true } }
  }]
}`),
    },
  },
  async ({ config: configJson }) => {
    try {
      const system = JSON.parse(configJson);

      // 基本校验
      if (!system.name) throw new Error('配置缺少 name 字段');
      if (!system.baseUrl) throw new Error(`系统 ${system.name} 缺少 baseUrl`);
      if (!system.auth) throw new Error(`系统 ${system.name} 缺少 auth 配置`);
      if (!system.tools?.length) throw new Error(`系统 ${system.name} 缺少 tools 定义`);

      const toolNames = systemManager.registerSystem(system);

      return {
        content: [{
          type: 'text',
          text: `✅ 系统 ${system.name} 注册成功，已注册 ${toolNames.length} 个工具:\n${toolNames.map((t) => `  - ${t}`).join('\n')}`,
        }],
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: 'text', text: `❌ 注册失败: ${msg}` }],
        isError: true,
      };
    }
  }
);

server.registerTool(
  'system_list',
  {
    description: '列出所有已注册的系统及其工具和认证状态',
  },
  async () => {
    const systems = systemManager.listSystems();
    if (systems.length === 0) {
      return {
        content: [{ type: 'text', text: '当前没有注册任何系统。使用 system_register 工具注册系统。' }],
      };
    }

    const lines = systems.map((s) =>
      `- **${s.name}** (${s.authType})${s.authenticated ? ' ✅' : ' ❌ 未认证'}\n` +
      `  描述: ${s.description}\n` +
      `  BaseURL: ${s.baseUrl}\n` +
      `  工具: ${s.tools.join(', ')}`
    );

    return {
      content: [{ type: 'text', text: lines.join('\n\n') }],
    };
  }
);

server.registerTool(
  'system_remove',
  {
    description: '注销指定系统，移除其所有工具和认证信息',
    inputSchema: {
      name: z.string().describe('要注销的系统名称'),
    },
  },
  async ({ name }) => {
    try {
      systemManager.unregisterSystem(name);
      return {
        content: [{ type: 'text', text: `✅ 系统 ${name} 已注销，所有工具已移除` }],
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: 'text', text: `❌ 注销失败: ${msg}` }],
        isError: true,
      };
    }
  }
);

// ── 认证管理 Tools ──

server.registerTool(
  'auth_status',
  {
    description: '查看所有已注册系统的认证状态',
  },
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

server.registerTool(
  'auth_login',
  {
    description: '登录指定内部系统（JWT/Basic 需要用户名密码，SSO 会打开浏览器，Playwright 会打开浏览器交互登录）',
    inputSchema: {
      system: z.string().describe('系统名称'),
      username: z.string().optional().describe('用户名（JWT/Basic 认证需要）'),
      password: z.string().optional().describe('密码（JWT/Basic 认证需要）'),
    },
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

server.registerTool(
  'auth_logout',
  {
    description: '登出指定系统（或所有系统）',
    inputSchema: {
      system: z.string().optional().describe('系统名称，不填则登出所有'),
    },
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

// ── 启动 ──

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const systemCount = config.systems.length;
  if (systemCount > 0) {
    console.error(`[Gateway] MCP Gateway 已启动，预加载 ${systemCount} 个系统，等待连接...`);
  } else {
    console.error('[Gateway] MCP Gateway 已启动（无状态模式），使用 system_register 工具动态注册系统...');
  }
}

main().catch((err) => {
  console.error('[Gateway] 启动失败:', err);
  process.exit(1);
});

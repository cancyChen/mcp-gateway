/**
 * 系统管理器
 * 负责动态注册/注销系统，并联动 MCP Server 的工具增删
 */

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { SystemConfig, ToolConfig, ParamConfig } from './config/types.js';
import { AuthManager } from './auth/manager.js';
import { ProxyRequester } from './proxy/requester.js';

export class SystemManager {
  private authManager: AuthManager;
  private requester: ProxyRequester;
  private server: McpServer;
  /** 已注册的系统配置（运行时可增删） */
  private systems = new Map<string, SystemConfig>();
  /** 已注册的 MCP 工具句柄（key: toolName, value: RegisteredTool） */
  private registeredTools = new Map<string, RegisteredTool>();

  constructor(server: McpServer, authManager: AuthManager, requester: ProxyRequester) {
    this.server = server;
    this.authManager = authManager;
    this.requester = requester;
  }

  /**
   * 注册一个系统并自动注册其所有 MCP Tools
   * 如果系统名已存在，先注销旧的再注册新的
   */
  registerSystem(system: SystemConfig): string[] {
    // 同名系统先注销
    if (this.systems.has(system.name)) {
      this.unregisterSystem(system.name);
    }

    this.systems.set(system.name, system);
    this.authManager.registerSystem(system);

    const registeredToolNames: string[] = [];
    for (const tool of system.tools) {
      const toolName = this.registerTool(system, tool);
      registeredToolNames.push(toolName);
    }

    // 通知客户端工具列表已变更
    this.server.sendToolListChanged();

    return registeredToolNames;
  }

  /**
   * 注销一个系统，移除其所有 MCP Tools 和 Auth Provider
   */
  unregisterSystem(systemName: string): void {
    const system = this.systems.get(systemName);
    if (!system) {
      throw new Error(`系统 ${systemName} 未注册`);
    }

    // 移除所有关联工具
    for (const tool of system.tools) {
      const toolName = `${systemName}__${tool.name}`;
      const registered = this.registeredTools.get(toolName);
      if (registered) {
        registered.remove();
        this.registeredTools.delete(toolName);
        console.error(`[Gateway] 已注销 Tool: ${toolName}`);
      }
    }

    this.authManager.unregisterSystem(systemName);
    this.systems.delete(systemName);

    this.server.sendToolListChanged();
    console.error(`[Gateway] 已注销系统: ${systemName}`);
  }

  /**
   * 列出所有已注册系统的摘要信息
   */
  listSystems(): Array<{
    name: string;
    description: string;
    baseUrl: string;
    authType: string;
    tools: string[];
    authenticated: boolean;
  }> {
    return Array.from(this.systems.values()).map((system) => {
      const status = this.authManager.getStatus();
      return {
        name: system.name,
        description: system.description,
        baseUrl: system.baseUrl,
        authType: system.auth.type,
        tools: system.tools.map((t) => t.name),
        authenticated: status[system.name] ?? false,
      };
    });
  }

  /**
   * 获取指定系统配置
   */
  getSystem(systemName: string): SystemConfig | undefined {
    return this.systems.get(systemName);
  }

  /**
   * 注册单个 Tool 到 MCP Server
   */
  private registerTool(system: SystemConfig, tool: ToolConfig): string {
    const shape = this.buildToolSchema(tool);
    const toolName = `${system.name}__${tool.name}`;
    const toolDesc = `[${system.description}] ${tool.description}`;

    const registered = this.server.registerTool(
      toolName,
      {
        description: toolDesc,
        inputSchema: shape,
      },
      async (args) => {
        try {
          const result = await this.requester.execute(system, tool, args as Record<string, unknown>);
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
      }
    );

    this.registeredTools.set(toolName, registered);
    console.error(`[Gateway] 已注册 Tool: ${toolName}`);
    return toolName;
  }

  /**
   * 从 ToolConfig 构建 Zod schema
   */
  private buildToolSchema(tool: ToolConfig): Record<string, z.ZodTypeAny> {
    const shape: Record<string, z.ZodTypeAny> = {};

    if (tool.params) {
      for (const [key, param] of Object.entries(tool.params)) {
        shape[key] = this.paramConfigToZod(param);
      }
    }

    if (tool.body) {
      for (const [key, param] of Object.entries(tool.body)) {
        shape[key] = this.paramConfigToZod(param);
      }
    }

    return shape;
  }

  /**
   * ParamConfig → Zod schema 转换
   */
  private paramConfigToZod(param: ParamConfig): z.ZodTypeAny {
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
}

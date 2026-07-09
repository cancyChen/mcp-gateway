/**
 * 代理请求层
 * 负责向内部系统发送 HTTP 请求，自动注入认证信息
 */

import axios, { type AxiosRequestConfig, type AxiosResponse } from 'axios';
import { CookieJar } from 'tough-cookie';
import type { SystemConfig, ToolConfig } from '../config/types.js';
import type { AuthCredentials } from '../auth/types.js';
import { AuthManager } from '../auth/manager.js';

export class ProxyRequester {
  private authManager: AuthManager;
  private cookieJars = new Map<string, CookieJar>();

  constructor(authManager: AuthManager) {
    this.authManager = authManager;
  }

  /**
   * 执行一个 Tool 请求
   */
  async execute(
    system: SystemConfig,
    tool: ToolConfig,
    args: Record<string, unknown>
  ): Promise<unknown> {
    // 1. 获取认证凭据
    const creds = await this.authManager.getCredentials(system.name);

    // 2. 构建 URL（替换路径参数）
    let path = tool.path;
    for (const [key, value] of Object.entries(args)) {
      path = path.replace(`{${key}}`, encodeURIComponent(String(value)));
    }
    const url = `${system.baseUrl}${path}`;

    // 3. 构建请求
    const config: AxiosRequestConfig = {
      method: tool.method,
      url,
      timeout: 30000,
    };

    // 注入认证信息
    config.headers = { ...tool.headers };
    if (creds.authorization) {
      config.headers['Authorization'] = creds.authorization;
    }
    if (creds.headers) {
      Object.assign(config.headers, creds.headers);
    }
    if (creds.cookies && Object.keys(creds.cookies).length > 0) {
      const cookieStr = Object.entries(creds.cookies)
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
      config.headers['Cookie'] = cookieStr;
    }

    // 4. 注入请求参数
    if (tool.method === 'GET' || tool.method === 'DELETE') {
      // query params
      const queryParams: Record<string, string> = {};
      for (const [key, value] of Object.entries(args)) {
        if (!tool.path.includes(`{${key}}`)) {
          queryParams[key] = String(value);
        }
      }
      config.params = queryParams;
    } else {
      // body params
      const body: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(args)) {
        if (!tool.path.includes(`{${key}}`)) {
          // 自动解析 JSON 字符串（MCP 传入的 object 类型参数可能是字符串）
          if (typeof value === 'string' && (value.startsWith('{') || value.startsWith('['))) {
            try {
              body[key] = JSON.parse(value);
            } catch {
              body[key] = value;
            }
          } else {
            body[key] = value;
          }
        }
      }
      config.data = body;
      if (!config.headers['Content-Type']) {
        config.headers['Content-Type'] = 'application/json';
      }
    }

    // 5. 发送请求
    try {
      const resp: AxiosResponse = await axios(config);
      return resp.data;
    } catch (err: unknown) {
      if (axios.isAxiosError(err)) {
        // 401/403 → 可能是 token 过期，尝试重新认证
        if (err.response?.status === 401 || err.response?.status === 403) {
          console.error(`[${system.name}] 收到 ${err.response.status}，尝试重新认证...`);
          this.authManager.logout(system.name);
          const newCreds = await this.authManager.getCredentials(system.name);

          // 用新凭据重试（同时更新 Authorization 和 Cookie）
          if (newCreds.authorization) {
            config.headers['Authorization'] = newCreds.authorization;
          }
          if (newCreds.cookies && Object.keys(newCreds.cookies).length > 0) {
            config.headers['Cookie'] = Object.entries(newCreds.cookies)
              .map(([k, v]) => `${k}=${v}`)
              .join('; ');
          }
          if (newCreds.headers) {
            Object.assign(config.headers, newCreds.headers);
          }
          const retryResp = await axios(config);
          return retryResp.data;
        }

        return {
          error: true,
          status: err.response?.status,
          message: err.response?.data || err.message,
        };
      }
      throw err;
    }
  }
}

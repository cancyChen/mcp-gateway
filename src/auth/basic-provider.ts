/**
 * 用户名密码认证 Provider
 * 支持 Cookie/Session 模式 + Token 模式
 */

import axios, { type AxiosResponse } from 'axios';
import type { BasicAuthConfig } from '../config/types.js';
import type { AuthProvider, AuthCredentials } from './types.js';

interface SessionInfo {
  cookies: Record<string, string>;
  token?: string;
  expiresAt: number;
}

export class BasicProvider implements AuthProvider {
  readonly systemName: string;
  private config: BasicAuthConfig['basic'];
  private session: SessionInfo | null = null;
  /** Session 默认有效期 30 分钟 */
  private sessionTTL = 30 * 60 * 1000;

  constructor(systemName: string, config: BasicAuthConfig) {
    this.systemName = systemName;
    this.config = config.basic;
  }

  isAuthenticated(): boolean {
    return this.session !== null && Date.now() < this.session.expiresAt;
  }

  async getCredentials(): Promise<AuthCredentials> {
    if (!this.session) {
      throw new Error(`[${this.systemName}] 未认证，请先调用 authenticate()`);
    }

    // Session 即将过期（60 秒内），标记需要重新登录
    if (Date.now() > this.session.expiresAt - 60 * 1000) {
      throw new Error(`[${this.systemName}] Session 已过期，需要重新登录`);
    }

    const creds: AuthCredentials = {};

    if (this.session.token) {
      creds.authorization = `Bearer ${this.session.token}`;
    }

    if (Object.keys(this.session.cookies).length > 0) {
      creds.cookies = this.session.cookies;
    }

    return creds;
  }

  /**
   * @param params - 需要 username 和 password
   */
  async authenticate(params?: Record<string, string>): Promise<boolean> {
    const username = params?.username;
    const password = params?.password;

    if (!username || !password) {
      console.error(`[${this.systemName}] 认证需要 username 和 password 参数`);
      return false;
    }

    try {
      const resp: AxiosResponse = await axios.post(
        this.config.loginUrl,
        { username, password },
        {
          // 不自动跟随重定向，以便捕获 Set-Cookie
          maxRedirects: 0,
          validateStatus: (status) => status >= 200 && status < 400,
        }
      );

      // 提取 Cookie
      const cookies: Record<string, string> = {};
      const setCookieHeaders = resp.headers['set-cookie'];
      if (setCookieHeaders) {
        for (const raw of (Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders])) {
          const [nameValue] = raw.split(';');
          const [name, ...valueParts] = nameValue.split('=');
          if (name && valueParts.length > 0) {
            cookies[name.trim()] = valueParts.join('=').trim();
          }
        }
      }

      // 提取 Token（如果响应 body 里有）
      const token = this.config.tokenField ? resp.data[this.config.tokenField] : undefined;

      if (Object.keys(cookies).length === 0 && !token) {
        console.error(`[${this.systemName}] 登录成功但未获取到 Cookie 或 Token`);
        return false;
      }

      this.session = {
        cookies,
        token,
        expiresAt: Date.now() + this.sessionTTL,
      };

      console.error(`[${this.systemName}] 登录成功 (cookies: ${Object.keys(cookies).length}, token: ${!!token})`);
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[${this.systemName}] 登录失败: ${msg}`);
      return false;
    }
  }

  logout(): void {
    this.session = null;
  }
}

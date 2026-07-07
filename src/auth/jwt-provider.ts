/**
 * JWT 认证 Provider
 * 支持用户名密码登录获取 JWT + 自动刷新
 */

import axios from 'axios';
import type { JWTAuthConfig } from '../config/types.js';
import type { AuthProvider, AuthCredentials } from './types.js';

interface TokenInfo {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
}

export class JWTProvider implements AuthProvider {
  readonly systemName: string;
  private config: JWTAuthConfig['jwt'];
  private tokenInfo: TokenInfo | null = null;

  constructor(systemName: string, config: JWTAuthConfig) {
    this.systemName = systemName;
    this.config = config.jwt;
  }

  isAuthenticated(): boolean {
    return this.tokenInfo !== null && Date.now() < this.tokenInfo.expiresAt;
  }

  async getCredentials(): Promise<AuthCredentials> {
    if (!this.tokenInfo) {
      throw new Error(`[${this.systemName}] 未认证，请先调用 authenticate()`);
    }

    // Token 即将过期（60 秒内），尝试刷新
    if (Date.now() > this.tokenInfo.expiresAt - 60 * 1000) {
      if (this.tokenInfo.refreshToken && this.config.refreshUrl) {
        await this.refreshToken();
      } else {
        throw new Error(`[${this.systemName}] Token 已过期，需要重新登录`);
      }
    }

    return {
      authorization: `Bearer ${this.tokenInfo.accessToken}`,
    };
  }

  /**
   * @param params - 需要 username 和 password
   */
  async authenticate(params?: Record<string, string>): Promise<boolean> {
    const username = params?.username;
    const password = params?.password;

    if (!username || !password) {
      console.error(`[${this.systemName}] JWT 认证需要 username 和 password 参数`);
      return false;
    }

    try {
      const resp = await axios.post(this.config.loginUrl, { username, password });
      const data = resp.data;

      const accessToken = data[this.config.tokenField];
      const refreshToken = this.config.refreshField ? data[this.config.refreshField] : undefined;

      if (!accessToken) {
        console.error(`[${this.systemName}] 登录响应中未找到 token 字段: ${this.config.tokenField}`);
        return false;
      }

      this.tokenInfo = {
        accessToken,
        refreshToken,
        expiresAt: Date.now() + (this.config.expiresIn || 3600) * 1000,
      };

      console.error(`[${this.systemName}] JWT 认证成功`);
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[${this.systemName}] JWT 登录失败: ${msg}`);
      return false;
    }
  }

  logout(): void {
    this.tokenInfo = null;
  }

  private async refreshToken(): Promise<void> {
    if (!this.tokenInfo?.refreshToken || !this.config.refreshUrl) {
      throw new Error(`[${this.systemName}] 无法刷新 token`);
    }

    try {
      const resp = await axios.post(this.config.refreshUrl, {
        refresh_token: this.tokenInfo.refreshToken,
      });

      const data = resp.data;
      const accessToken = data[this.config.tokenField];

      if (!accessToken) {
        throw new Error('刷新响应中未找到 token');
      }

      this.tokenInfo = {
        accessToken,
        refreshToken: this.config.refreshField
          ? data[this.config.refreshField] || this.tokenInfo.refreshToken
          : this.tokenInfo.refreshToken,
        expiresAt: Date.now() + (this.config.expiresIn || 3600) * 1000,
      };

      console.error(`[${this.systemName}] Token 刷新成功`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[${this.systemName}] Token 刷新失败: ${msg}`);
      this.tokenInfo = null;
      throw new Error(`[${this.systemName}] Token 刷新失败，需要重新登录`);
    }
  }
}

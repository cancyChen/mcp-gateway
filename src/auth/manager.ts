/**
 * 统一认证管理器
 * 管理所有系统的 Auth Provider，提供统一的认证入口
 */

import type { SystemConfig, AuthConfig } from '../config/types.js';
import type { AuthProvider, AuthCredentials } from './types.js';
import { SSOProvider } from './sso-provider.js';
import { JWTProvider } from './jwt-provider.js';
import { BasicProvider } from './basic-provider.js';
import { PlaywrightProvider } from './playwright-provider.js';

export class AuthManager {
  private providers = new Map<string, AuthProvider>();

  /**
   * 注册系统并初始化对应的 Auth Provider
   */
  registerSystem(system: SystemConfig): void {
    const provider = this.createProvider(system.name, system.auth);
    this.providers.set(system.name, provider);
    console.error(`[AuthManager] 已注册系统: ${system.name} (认证类型: ${system.auth.type})`);
  }

  /**
   * 获取指定系统的认证凭据
   */
  async getCredentials(systemName: string): Promise<AuthCredentials> {
    const provider = this.providers.get(systemName);
    if (!provider) {
      throw new Error(`未知系统: ${systemName}`);
    }

    // 未认证则自动发起认证
    if (!provider.isAuthenticated()) {
      console.error(`[AuthManager] ${systemName} 未认证，正在发起认证...`);
      const success = await provider.authenticate();
      if (!success) {
        throw new Error(`${systemName} 认证失败`);
      }
    }

    return provider.getCredentials();
  }

  /**
   * 手动触发指定系统的认证
   */
  async authenticate(systemName: string, params?: Record<string, string>): Promise<boolean> {
    const provider = this.providers.get(systemName);
    if (!provider) {
      throw new Error(`未知系统: ${systemName}`);
    }
    return provider.authenticate(params);
  }

  /**
   * 获取所有已注册系统的认证状态
   */
  getStatus(): Record<string, boolean> {
    const status: Record<string, boolean> = {};
    for (const [name, provider] of this.providers) {
      status[name] = provider.isAuthenticated();
    }
    return status;
  }

  /**
   * 列出所有已注册的系统名称
   */
  getRegisteredSystems(): string[] {
    return Array.from(this.providers.keys());
  }

  /**
   * 注销系统并清除其 Provider
   */
  unregisterSystem(systemName: string): void {
    const provider = this.providers.get(systemName);
    if (provider) {
      provider.logout();
      this.providers.delete(systemName);
      console.error(`[AuthManager] 已注销系统: ${systemName}`);
    }
  }

  /**
   * 获取指定系统的配置类型信息
   */
  getSystemAuthType(systemName: string): string | undefined {
    const provider = this.providers.get(systemName);
    return provider?.constructor.name;
  }

  /**
   * 登出指定系统
   */
  logout(systemName: string): void {
    const provider = this.providers.get(systemName);
    if (provider) {
      provider.logout();
    }
  }

  /**
   * 登出所有系统
   */
  logoutAll(): void {
    for (const provider of this.providers.values()) {
      provider.logout();
    }
  }

  private createProvider(systemName: string, auth: AuthConfig): AuthProvider {
    switch (auth.type) {
      case 'sso':
        return new SSOProvider(systemName, auth);
      case 'jwt':
        return new JWTProvider(systemName, auth);
      case 'basic':
        return new BasicProvider(systemName, auth);
      case 'playwright':
        return new PlaywrightProvider(systemName, auth);
      default:
        throw new Error(`不支持的认证类型: ${(auth as AuthConfig).type}`);
    }
  }
}

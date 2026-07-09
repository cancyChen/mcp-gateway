/**
 * Playwright 交互式认证 Provider
 * 通过真实浏览器引导用户手动登录，提取会话 cookies 持久化复用
 * 支持自动脚本登录（失败降级为交互式）和会话探测自动恢复
 */

import { chromium, type Browser, type BrowserContext } from 'playwright';
import axios from 'axios';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { PlaywrightAuthConfig } from '../config/types.js';
import type { AuthProvider, AuthCredentials } from './types.js';

const execFileAsync = promisify(execFile);

/** Playwright storageState 文件中的 cookie 结构 */
interface StorageStateCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string;
}

/** storageState JSON 结构 */
interface StorageState {
  cookies: StorageStateCookie[];
  origins: Array<{
    origin: string;
    localStorage: Array<{ name: string; value: string }>;
  }>;
}

interface SessionInfo {
  cookies: Record<string, string>;
  /** 从 localStorage 提取的 Bearer Token（如 "Bearer eyJ..."） */
  authorization?: string;
  storageStatePath: string;
  expiresAt: number;
}

/**
 * 录制脚本的导出函数签名
 * 脚本需 `export default async function(context, config): Promise<boolean>`
 */
type ScriptHandler = (
  context: BrowserContext,
  config: PlaywrightAuthConfig['playwright']
) => Promise<boolean>;

export class PlaywrightProvider implements AuthProvider {
  readonly systemName: string;
  private config: PlaywrightAuthConfig['playwright'];
  private session: SessionInfo | null = null;
  /** Session 默认有效期 30 分钟 */
  private sessionTTL = 30 * 60 * 1000;

  constructor(systemName: string, config: PlaywrightAuthConfig) {
    this.systemName = systemName;
    this.config = config.playwright;
    this.sessionTTL = config.playwright.expiresIn ?? 30 * 60 * 1000;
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
      throw new Error(`[${this.systemName}] 会话已过期，需要重新登录`);
    }

    const creds: AuthCredentials = {};

    if (this.session.authorization) {
      creds.authorization = this.session.authorization;
    }

    if (Object.keys(this.session.cookies).length > 0) {
      creds.cookies = this.session.cookies;
    }

    return creds;
  }

  async authenticate(): Promise<boolean> {
    try {
      const storageStatePath = this.getStorageStatePath();

      // 1. 尝试从持久化文件恢复会话
      if (existsSync(storageStatePath)) {
        const restored = await this.tryRestoreSession(storageStatePath);
        if (restored) {
          console.error(`[${this.systemName}] 从持久化文件恢复会话成功`);
          return true;
        }
        console.error(`[${this.systemName}] 持久化会话无效，需要重新登录`);
      }

      // 2. 启动浏览器登录
      console.error(`[${this.systemName}] 正在启动浏览器进行登录...`);

      // 确保目录存在
      const dir = dirname(storageStatePath);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }

      // 3. 优先执行脚本，失败降级交互式
      let success = false;
      if (this.config.script) {
        try {
          success = await this.runScript(storageStatePath);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`[${this.systemName}] 脚本执行异常: ${msg}，降级为交互式登录`);
        }
      }

      if (!success) {
        success = await this.interactiveLogin(storageStatePath);
      }

      if (!success) {
        console.error(`[${this.systemName}] 登录失败`);
        return false;
      }

      // 4. 提取会话并保存
      const storageState = this.readStorageState(storageStatePath);
      const cookies = this.extractCookiesFromStorageState(storageState);
      const authorization = this.extractTokenFromStorageState(storageState);

      if (Object.keys(cookies).length === 0 && !authorization) {
        console.error(`[${this.systemName}] 登录成功但未获取到 cookies 或 token`);
        return false;
      }

      this.session = {
        cookies,
        authorization,
        storageStatePath,
        expiresAt: Date.now() + this.sessionTTL,
      };

      console.error(`[${this.systemName}] 登录成功，会话已保存到 ${storageStatePath}`);
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[${this.systemName}] 认证失败: ${msg}`);
      return false;
    }
  }

  logout(): void {
    this.session = null;
    // 不删除持久化文件，下次启动仍可尝试恢复
  }

  // ── 内部方法 ──

  /**
   * 获取 storageState 文件路径
   * 优先使用配置指定的路径，否则使用默认路径
   */
  private getStorageStatePath(): string {
    if (this.config.storageState) {
      return this.config.storageState;
    }
    return join(homedir(), '.mcp-gateway', 'sessions', `${this.systemName}.json`);
  }

  /**
   * 尝试从持久化文件恢复会话
   * 如果配置了 probeUrl，会发送探测请求验证会话有效性
   */
  private async tryRestoreSession(storageStatePath: string): Promise<boolean> {
    try {
      const storageState = this.readStorageState(storageStatePath);
      const cookies = this.extractCookiesFromStorageState(storageState);
      const authorization = this.extractTokenFromStorageState(storageState);

      if (Object.keys(cookies).length === 0 && !authorization) {
        return false;
      }

      // 如果有探测 URL，验证会话是否仍然有效
      if (this.config.probeUrl) {
        const valid = await this.probeSession(cookies, authorization);
        if (!valid) {
          return false;
        }
      }

      this.session = {
        cookies,
        authorization,
        storageStatePath,
        expiresAt: Date.now() + this.sessionTTL,
      };
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 用 axios 发送探测请求，检查会话是否仍然有效
   */
  private async probeSession(
    cookies: Record<string, string>,
    authorization?: string
  ): Promise<boolean> {
    try {
      const headers: Record<string, string> = {};

      if (Object.keys(cookies).length > 0) {
        headers['Cookie'] = Object.entries(cookies)
          .map(([k, v]) => `${k}=${v}`)
          .join('; ');
      }
      if (authorization) {
        headers['Authorization'] = authorization;
      }

      await axios.get(this.config.probeUrl!, {
        headers,
        timeout: 10000,
        validateStatus: (status) => status >= 200 && status < 400,
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 启动浏览器，自动处理 Chromium 安装
   * 优先使用配置的 executablePath / channel，否则用默认 chromium
   * 如果默认 chromium 未安装，自动执行 playwright install chromium
   */
  private async launchBrowser(): Promise<Browser> {
    const launchOptions: Parameters<typeof chromium.launch>[0] = { headless: false };

    // 优先级：executablePath > channel > 默认 chromium
    if (this.config.executablePath) {
      launchOptions.executablePath = this.config.executablePath;
    } else if (this.config.channel) {
      launchOptions.channel = this.config.channel;
    }

    try {
      return await chromium.launch(launchOptions);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);

      // 仅当使用默认 chromium 且未指定 channel/executablePath 时尝试自动安装
      if (!this.config.executablePath && !this.config.channel && msg.includes("executable doesn't exist")) {
        console.error(`[${this.systemName}] Chromium 未安装，正在自动下载（约 150MB）...`);
        await this.installChromium();
        console.error(`[${this.systemName}] Chromium 安装完成，正在启动浏览器...`);
        return await chromium.launch(launchOptions);
      }

      // 指定了 channel 但系统未安装对应浏览器
      if (this.config.channel && (msg.includes('channel') || msg.includes('not found'))) {
        throw new Error(
          `[${this.systemName}] 未找到系统浏览器 ${this.config.channel}，请安装 Chrome/Edge 或将 channel 改为 chromium（会自动下载）`
        );
      }

      throw err;
    }
  }

  /**
   * 自动安装 Chromium 浏览器引擎
   */
  private async installChromium(): Promise<void> {
    try {
      // 使用当前 Node 进程找到的 playwright 执行安装
      const playwrightBin = require.resolve('playwright/package.json')
        .replace('/package.json', '/cli.js');
      await execFileAsync(process.execPath, [playwrightBin, 'install', 'chromium'], {
        timeout: 5 * 60 * 1000,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `[${this.systemName}] Chromium 自动安装失败: ${msg}\n` +
        `请手动执行: pnpm exec playwright install chromium`
      );
    }
  }

  /**
   * 交互式登录：打开有头浏览器，用户手动操作
   * 等待 URL 包含 successUrl 后保存会话状态
   */
  private async interactiveLogin(storageStatePath: string): Promise<boolean> {
    const browser = await this.launchBrowser();
    const context = await browser.newContext();

    try {
      const page = await context.newPage();
      await page.goto(this.config.loginUrl);

      console.error(`[${this.systemName}] 浏览器已打开，请在页面中完成登录`);
      console.error(`[${this.systemName}] 等待 URL 包含 "${this.config.successUrl}"（超时 5 分钟）`);

      // 等待登录成功
      await page.waitForURL(
        (url) => url.toString().includes(this.config.successUrl),
        { timeout: 5 * 60 * 1000 }
      );

      // 保存完整会话状态（cookies + localStorage）
      await context.storageState({ path: storageStatePath });
      return true;
    } finally {
      await browser.close();
    }
  }

  /**
   * 执行录制脚本进行自动登录
   * 脚本需 export default async function(context, config): Promise<boolean>
   */
  private async runScript(storageStatePath: string): Promise<boolean> {
    const scriptAbsPath = resolve(this.config.script!);
    const scriptUrl = pathToFileURL(scriptAbsPath).href;

    const mod = await import(scriptUrl);
    const handler = mod.default as ScriptHandler | undefined;

    if (typeof handler !== 'function') {
      throw new Error(`脚本 ${this.config.script} 未导出 default async function`);
    }

    console.error(`[${this.systemName}] 正在执行登录脚本: ${this.config.script}`);

    const browser = await this.launchBrowser();
    const context = await browser.newContext();

    try {
      const result = await handler(context, this.config);
      if (result) {
        await context.storageState({ path: storageStatePath });
        console.error(`[${this.systemName}] 脚本登录成功`);
        return true;
      }
      return false;
    } finally {
      await browser.close();
    }
  }

  /**
   * 读取并解析 storageState JSON 文件
   */
  private readStorageState(storageStatePath: string): StorageState {
    const content = readFileSync(storageStatePath, 'utf-8');
    return JSON.parse(content) as StorageState;
  }

  /**
   * 从 storageState 提取 cookies（按 domain 过滤）
   * 只保留与目标 baseUrl 域名匹配的 cookie
   */
  private extractCookiesFromStorageState(state: StorageState): Record<string, string> {
    const cookies: Record<string, string> = {};
    if (!state.cookies || !Array.isArray(state.cookies)) {
      return cookies;
    }

    // 获取目标域名用于过滤（从 baseUrl 解析）
    const targetDomain = this.getTargetDomain();

    for (const cookie of state.cookies) {
      if (!cookie.name || !cookie.value) continue;

      // 如果有目标域名，检查 cookie 的 domain 是否匹配
      if (targetDomain && cookie.domain) {
        const cookieDomain = cookie.domain.replace(/^\./, '');
        if (!targetDomain.endsWith(cookieDomain)) {
          continue; // 跳过不匹配的 cookie
        }
      }

      cookies[cookie.name] = cookie.value;
    }
    return cookies;
  }

  /**
   * 从 storageState 的 localStorage 中提取 Bearer Token
   * 需要配置 tokenSource 指定 origin 和 key
   */
  private extractTokenFromStorageState(state: StorageState): string | undefined {
    if (!this.config.tokenSource) return undefined;

    const { origin, key } = this.config.tokenSource;

    if (!state.origins || !Array.isArray(state.origins)) return undefined;

    for (const entry of state.origins) {
      if (entry.origin !== origin) continue;

      if (!entry.localStorage || !Array.isArray(entry.localStorage)) continue;

      for (const item of entry.localStorage) {
        if (item.name === key && item.value) {
          // storageState 中 localStorage 值可能带 JSON 引号，需去除
          let token = item.value;
          if (token.startsWith('"') && token.endsWith('"')) {
            token = JSON.parse(token);
          }
          // 自动补全 Bearer 前缀
          return token.startsWith('Bearer ') ? token : `Bearer ${token}`;
        }
      }
    }

    console.error(`[${this.systemName}] 未在 localStorage 中找到 token: origin=${origin}, key=${key}`);
    return undefined;
  }

  /**
   * 从 baseUrl 解析目标域名，用于 cookie domain 过滤
   */
  private getTargetDomain(): string | undefined {
    try {
      // baseUrl 可能在 SystemConfig 中，这里通过 config 无法获取
      // 使用 tokenSource.origin 或 probeUrl 作为备选
      const urlStr = this.config.tokenSource?.origin || this.config.probeUrl;
      if (urlStr) {
        return new URL(urlStr).hostname;
      }
    } catch {
      // ignore
    }
    return undefined;
  }
}

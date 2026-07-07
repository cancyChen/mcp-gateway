/**
 * OAuth2 SSO 认证 Provider
 * 支持 Authorization Code Flow + PKCE
 * 兼容各类带登录门户的 SSO 系统（登录门户 → OAuth2 授权 → 回调换 Token）
 */

import http from 'node:http';
import { URL, URLSearchParams } from 'node:url';
import crypto from 'node:crypto';
import axios from 'axios';
import open from 'open';
import type { SSOAuthConfig } from '../config/types.js';
import type { AuthProvider, AuthCredentials } from './types.js';

interface TokenInfo {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
}

export class SSOProvider implements AuthProvider {
  readonly systemName: string;
  private config: SSOAuthConfig['sso'];
  private tokenInfo: TokenInfo | null = null;
  private callbackServer: http.Server | null = null;

  constructor(systemName: string, config: SSOAuthConfig) {
    this.systemName = systemName;
    this.config = config.sso;
  }

  isAuthenticated(): boolean {
    return this.tokenInfo !== null && Date.now() < this.tokenInfo.expiresAt;
  }

  async getCredentials(): Promise<AuthCredentials> {
    if (!this.tokenInfo) {
      throw new Error(`[${this.systemName}] 未认证，请先调用 authenticate()`);
    }

    // Token 即将过期（5 分钟内），尝试刷新
    if (Date.now() > this.tokenInfo.expiresAt - 5 * 60 * 1000 && this.tokenInfo.refreshToken) {
      await this.refreshToken();
    }

    return {
      authorization: `Bearer ${this.tokenInfo.accessToken}`,
    };
  }

  async authenticate(): Promise<boolean> {
    return new Promise((resolve) => {
      const state = crypto.randomBytes(16).toString('hex');
      const codeVerifier = crypto.randomBytes(32).toString('base64url');
      const codeChallenge = crypto
        .createHash('sha256')
        .update(codeVerifier)
        .digest('base64url');

      const callbackPort = this.config.callbackPort || 9527;
      const redirectUri = `http://localhost:${callbackPort}/callback`;

      // 启动本地回调服务器
      this.callbackServer = http.createServer(async (req, res) => {
        const url = new URL(req.url!, `http://localhost:${callbackPort}`);

        if (url.pathname !== '/callback') {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }

        const code = url.searchParams.get('code');
        const returnedState = url.searchParams.get('state');
        const error = url.searchParams.get('error');

        if (error) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<h2>登录失败</h2><p>${error}</p><p>你可以关闭此页面。</p>`);
          this.stopCallbackServer();
          resolve(false);
          return;
        }

        if (returnedState !== state) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>状态校验失败，请重试</h2>');
          this.stopCallbackServer();
          resolve(false);
          return;
        }

        if (!code) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>未收到授权码</h2>');
          this.stopCallbackServer();
          resolve(false);
          return;
        }

        // 用 code 换 token
        try {
          await this.exchangeCode(code, redirectUri, codeVerifier);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`
            <html><body style="font-family:system-ui;text-align:center;padding:60px">
              <h2>✅ 登录成功</h2>
              <p>已获取 ${this.systemName} 的访问权限，你可以关闭此页面。</p>
            </body></html>
          `);
          this.stopCallbackServer();
          resolve(true);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`<h2>Token 交换失败</h2><p>${msg}</p>`);
          this.stopCallbackServer();
          resolve(false);
        }
      });

      this.callbackServer.listen(callbackPort, () => {
        // 构建授权 URL
        const params = new URLSearchParams({
          client_id: this.config.clientId,
          response_type: 'code',
          redirect_uri: redirectUri,
          scope: this.config.scope,
          state,
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
        });

        // 如果有 SSO 登录门户，先跳转门户再跳 OAuth
        let authUrl: string;
        if (this.config.loginPortal) {
          const oauthUrl = `${this.config.authorizeUrl}?${params.toString()}`;
          const portalParams = new URLSearchParams({
            redirect_url: Buffer.from(oauthUrl).toString('base64'),
            netArea: 'OUT',
          });
          authUrl = `${this.config.loginPortal}?${portalParams.toString()}`;
        } else {
          authUrl = `${this.config.authorizeUrl}?${params.toString()}`;
        }

        console.error(`[${this.systemName}] 正在打开浏览器进行 SSO 登录...`);
        console.error(`[${this.systemName}] 如果浏览器未自动打开，请手动访问:\n${authUrl}`);
        open(authUrl).catch(() => {
          console.error(`[${this.systemName}] 无法打开浏览器，请手动访问上述链接`);
        });
      });

      // 5 分钟超时
      setTimeout(() => {
        if (!this.tokenInfo) {
          this.stopCallbackServer();
          resolve(false);
        }
      }, 5 * 60 * 1000);
    });
  }

  logout(): void {
    this.tokenInfo = null;
    this.stopCallbackServer();
  }

  private async exchangeCode(
    code: string,
    redirectUri: string,
    codeVerifier: string
  ): Promise<void> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: this.config.clientId,
      code_verifier: codeVerifier,
    });

    if (this.config.clientSecret) {
      body.set('client_secret', this.config.clientSecret);
    }

    const resp = await axios.post(this.config.tokenUrl, body.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });

    const data = resp.data;
    this.tokenInfo = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    };
  }

  private async refreshToken(): Promise<void> {
    if (!this.tokenInfo?.refreshToken) {
      throw new Error(`[${this.systemName}] 无法刷新 token，需要重新登录`);
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: this.tokenInfo.refreshToken,
      client_id: this.config.clientId,
    });

    if (this.config.clientSecret) {
      body.set('client_secret', this.config.clientSecret);
    }

    const resp = await axios.post(this.config.tokenUrl, body.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });

    const data = resp.data;
    this.tokenInfo = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || this.tokenInfo.refreshToken,
      expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    };
  }

  private stopCallbackServer(): void {
    if (this.callbackServer) {
      this.callbackServer.close();
      this.callbackServer = null;
    }
  }
}

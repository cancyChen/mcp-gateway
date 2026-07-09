/**
 * 系统配置类型定义
 */

export interface SystemConfig {
  name: string;
  description: string;
  baseUrl: string;
  auth: AuthConfig;
  tools: ToolConfig[];
}

export type AuthConfig = SSOAuthConfig | JWTAuthConfig | BasicAuthConfig | PlaywrightAuthConfig;

export interface SSOAuthConfig {
  type: 'sso';
  sso: {
    authorizeUrl: string;
    tokenUrl: string;
    loginPortal?: string;
    clientId: string;
    clientSecret?: string;
    scope: string;
    callbackPort: number;
  };
}

export interface JWTAuthConfig {
  type: 'jwt';
  jwt: {
    loginUrl: string;
    refreshUrl?: string;
    tokenField: string;
    refreshField?: string;
    expiresIn: number;
  };
}

export interface BasicAuthConfig {
  type: 'basic';
  basic: {
    loginUrl: string;
    cookieName?: string;
    tokenField?: string;
  };
}

export interface ToolConfig {
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  path: string;
  description: string;
  params?: Record<string, ParamConfig>;
  body?: Record<string, ParamConfig>;
  headers?: Record<string, string>;
}

export interface ParamConfig {
  type: 'string' | 'number' | 'boolean';
  description: string;
  required: boolean;
  default?: unknown;
}

export interface PlaywrightAuthConfig {
  type: 'playwright';
  playwright: {
    /** 登录页 URL（必填） */
    loginUrl: string;
    /** 登录成功标志：当前 URL 包含此字符串则认为登录成功（必填） */
    successUrl: string;
    /** 会话探测 URL：发 GET 请求检查会话是否仍有效（可选） */
    probeUrl?: string;
    /** 会话持久化文件路径（可选，默认 ~/.mcp-gateway/sessions/{systemName}.json） */
    storageState?: string;
    /** 可选：录制脚本路径，有则自动执行，失败降级交互式 */
    script?: string;
    /** 会话有效期（毫秒，默认 30 分钟） */
    expiresIn?: number;
    /** 浏览器渠道，默认 chromium（可选：chrome / msedge / chromium）
     * 设为 chrome 或 msedge 时使用系统已安装的浏览器，无需额外下载 */
    channel?: 'chrome' | 'msedge' | 'chromium';
    /** 浏览器可执行文件路径（可选，优先级高于 channel） */
    executablePath?: string;
    /** 从 localStorage 提取 Bearer Token 的配置（可选）
     *  适用于前端将 JWT 存在 localStorage 的场景 */
    tokenSource?: {
      /** localStorage 所属的 origin，如 https://ai.h3c.com */
      origin: string;
      /** localStorage 的 key 名，如 token */
      key: string;
    };
  };
}

export interface GatewayConfig {
  systems: SystemConfig[];
}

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

export type AuthConfig = SSOAuthConfig | JWTAuthConfig | BasicAuthConfig;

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

export interface GatewayConfig {
  systems: SystemConfig[];
}

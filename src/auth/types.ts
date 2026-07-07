/**
 * 认证 Provider 基础接口
 */

export interface AuthCredentials {
  /** 用于 HTTP 请求的 Authorization header 值 */
  authorization?: string;
  /** 需要附加的 Cookie */
  cookies?: Record<string, string>;
  /** 需要附加的自定义 header */
  headers?: Record<string, string>;
}

export interface AuthProvider {
  /** 系统名称 */
  readonly systemName: string;

  /** 获取当前有效的凭据（自动处理刷新） */
  getCredentials(): Promise<AuthCredentials>;

  /** 是否已认证 */
  isAuthenticated(): boolean;

  /**
   * 发起认证流程（可能需要用户交互）
   * 返回 true 表示认证成功
   */
  authenticate(params?: Record<string, string>): Promise<boolean>;

  /** 清除凭据（登出） */
  logout(): void;
}

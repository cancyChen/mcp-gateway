/**
 * 配置文件加载器 - 从 systems.yaml 读取系统配置
 */

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import type { GatewayConfig } from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

let cachedConfig: GatewayConfig | null = null;

/**
 * 搜索配置文件路径，优先级：
 * 1. 环境变量 MCP_GATEWAY_CONFIG
 * 2. 命令行参数传入
 * 3. 当前工作目录 ./systems.yaml
 * 4. src/config/systems.yaml（开发模式）
 * 5. dist/config/systems.yaml（编译后）
 */
function resolveConfigPath(configPath?: string): string {
  if (process.env.MCP_GATEWAY_CONFIG) {
    return resolve(process.env.MCP_GATEWAY_CONFIG);
  }
  if (configPath) {
    return resolve(configPath);
  }

  const candidates = [
    resolve(process.cwd(), 'systems.yaml'),
    resolve(process.cwd(), 'src/config/systems.yaml'),
    resolve(__dirname, 'systems.yaml'),
    resolve(__dirname, '../../src/config/systems.yaml'),
  ];

  for (const candidate of candidates) {
    try {
      readFileSync(candidate, 'utf-8');
      return candidate;
    } catch {
      // 文件不存在，继续找
    }
  }

  return candidates[0]; // fallback，让后续报错提示
}

export function loadConfig(configPath?: string): GatewayConfig {
  if (cachedConfig && !configPath) return cachedConfig;

  const filePath = resolveConfigPath(configPath);

  try {
    const content = readFileSync(filePath, 'utf-8');
    const config = yaml.load(content) as GatewayConfig;

    if (!config?.systems?.length) {
      // 没有预配置系统，返回空列表（运行时动态注册）
      console.error('[Config] 配置文件中没有定义任何系统，可通过 system_register 工具动态注册');
      cachedConfig = { systems: [] };
      return cachedConfig;
    }

    // 校验必填字段
    for (const system of config.systems) {
      if (!system.name) throw new Error('系统缺少 name 字段');
      if (!system.baseUrl) throw new Error(`系统 ${system.name} 缺少 baseUrl`);
      if (!system.auth) throw new Error(`系统 ${system.name} 缺少 auth 配置`);
      if (!system.tools?.length) {
        throw new Error(`系统 ${system.name} 缺少 tools 定义`);
      }
    }

    cachedConfig = config;
    return config;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    // 配置文件不存在时，返回空列表而非抛错
    if (msg.includes('ENOENT') || msg.includes('no such file')) {
      console.error('[Config] 未找到配置文件，启动为无状态模式（运行时动态注册系统）');
      cachedConfig = { systems: [] };
      return cachedConfig;
    }
    throw new Error(`加载配置文件失败: ${msg}`);
  }
}

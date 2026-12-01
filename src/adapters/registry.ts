import type { TargetId } from '../types.js';
import { douyinAdapter } from './douyin.js';
import { itchAdapter } from './itch.js';
import type { PlatformAdapter } from './types.js';
import { webAdapter } from './web.js';
import { wechatAdapter } from './wechat.js';

export class AdapterRegistry {
  private readonly adapters = new Map<TargetId, PlatformAdapter>();
  private readonly aliasMap = new Map<string, TargetId>();

  register(adapter: PlatformAdapter): this {
    this.adapters.set(adapter.id, adapter);
    this.aliasMap.set(adapter.id.toLowerCase(), adapter.id);
    for (const alias of adapter.aliases ?? []) {
      this.aliasMap.set(alias.toLowerCase(), adapter.id);
    }
    return this;
  }

  resolveId(nameOrAlias: string): TargetId | undefined {
    return this.aliasMap.get(nameOrAlias.trim().toLowerCase());
  }

  get(idOrAlias: string): PlatformAdapter | undefined {
    const resolved = this.resolveId(idOrAlias);
    return resolved ? this.adapters.get(resolved) : undefined;
  }

  has(idOrAlias: string): boolean {
    return this.get(idOrAlias) !== undefined;
  }

  list(): PlatformAdapter[] {
    return Array.from(this.adapters.values());
  }
}

export function createDefaultRegistry(): AdapterRegistry {
  return new AdapterRegistry()
    .register(wechatAdapter)
    .register(douyinAdapter)
    .register(itchAdapter)
    .register(webAdapter);
}

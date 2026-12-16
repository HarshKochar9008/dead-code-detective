declare const registry: Record<string, () => string>;

export function runAction(): string | undefined {
  return registry["fooBar"]?.();
}

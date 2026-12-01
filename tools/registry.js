const registry = new Map();

export function registerTool(name, tool) {
  registry.set(name, tool);
}

export function getTool(name) {
  return registry.get(name);
}

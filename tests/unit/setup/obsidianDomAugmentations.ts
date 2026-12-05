/**
 * Obsidian adds cross-window helpers to the DOM prototypes at runtime
 * (obsidian.d.ts: Node.instanceOf, UIEvent.targetNode, HTMLElement.setCssProps).
 * Unit tests run in happy-dom (or plain node) without them, so define the
 * ones shipped code relies on, matching Obsidian's behaviour. Only runs where
 * a DOM exists and never replaces an existing definition.
 */
if (typeof Node !== 'undefined' && !('instanceOf' in Node.prototype)) {
  Object.defineProperty(Node.prototype, 'instanceOf', {
    configurable: true,
    writable: true,
    value: function instanceOf(this: Node, type: abstract new (...args: never[]) => unknown): boolean {
      return this instanceof type;
    },
  });
}

if (typeof UIEvent !== 'undefined' && !('targetNode' in UIEvent.prototype)) {
  Object.defineProperty(UIEvent.prototype, 'targetNode', {
    configurable: true,
    get(this: UIEvent): Node | null {
      return this.target instanceof Node ? this.target : null;
    },
  });
}

if (typeof HTMLElement !== 'undefined' && !('setCssProps' in HTMLElement.prototype)) {
  Object.defineProperty(HTMLElement.prototype, 'setCssProps', {
    configurable: true,
    writable: true,
    value: function setCssProps(this: HTMLElement, props: Record<string, string>): void {
      for (const [key, value] of Object.entries(props)) this.style.setProperty(key, value);
    },
  });
}

export {};

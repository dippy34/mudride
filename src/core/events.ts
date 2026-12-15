// Minimal typed event emitter.
type Handler<T> = (payload: T) => void;
export class Emitter<Events extends Record<string, unknown>> {
  private handlers: { [K in keyof Events]?: Handler<Events[K]>[] } = {};
  on<K extends keyof Events>(name: K, fn: Handler<Events[K]>) {
    (this.handlers[name] ||= []).push(fn);
    return () => this.off(name, fn);
  }
  off<K extends keyof Events>(name: K, fn: Handler<Events[K]>) {
    const list = this.handlers[name];
    if (list) this.handlers[name] = list.filter((h) => h !== fn);
  }
  clear() { this.handlers = {}; }
  emit<K extends keyof Events>(name: K, payload: Events[K]) {
    const list = this.handlers[name];
    if (list) for (const h of list.slice()) h(payload);
  }
}

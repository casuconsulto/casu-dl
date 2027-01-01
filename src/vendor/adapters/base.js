// vendored from delegate-fetch-js/src/adapters/base.js — edit there, then bun scripts/sync-vendor.mjs
// kind adapter contract: schema is scope, unknown fields refused
// (cookies/credentials cannot be smuggled), caps worker-side.
import {permanent} from "../errors.js";
export class Context {
  constructor({caps, workdir, progress = null, cancelled = null}) { Object.assign(this, {caps, workdir, progress, cancelled}); }
  cap(name, requested = null) { const limit = this.caps[name]; return requested == null ? limit : Math.min(limit, requested); }
}
export class Adapter {
  kind = ""; version = "1"; description = ""; schema = {}; defaultCaps = {};
  async available() { return [true, ""]; }
  sourceKey() { return this.kind; }
  async validate(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw permanent("payload must be an object");
    const unknown = Object.keys(payload).filter(k => !(k in this.schema)).sort();
    if (unknown.length) throw permanent(`unknown field(s) for ${this.kind}: ${unknown.join(", ")}`);
    const out = {};
    for (const [name, [type, required, def]] of Object.entries(this.schema)) {
      if (!(name in payload) || payload[name] == null) {
        if (required) throw permanent(`${this.kind} requires ${name}`);
        if (def != null) out[name] = def;
        continue;
      }
      const v = payload[name];
      if (type === "str" && typeof v !== "string") throw permanent(`${name} must be a string`);
      if (type === "int" && !Number.isInteger(v)) throw permanent(`${name} must be an integer`);
      out[name] = v;
    }
    return this.validateValues(out);
  }
  async validateValues(p) { return p; }
  async run() { throw new Error("not implemented"); }
  async capability() {
    const [ok, reason] = await this.available();
    return {kind: this.kind, version: this.version, description: this.description,
      available: ok, unavailable_reason: reason || null,
      schema: Object.fromEntries(Object.entries(this.schema).map(([k, v]) => [k, {type: v[0], required: v[1], default: v[2]}])),
      caps: this.defaultCaps};
  }
}
export class Registry {
  constructor() { this.table = new Map(); }
  register(a) { if (this.table.has(a.kind)) throw new Error(`kind already registered: ${a.kind}`); this.table.set(a.kind, a); return a; }
  get(kind) {
    const a = this.table.get(kind);
    if (!a) throw permanent(`unknown kind: ${kind} (registered: ${this.kinds().join(", ")})`);
    return a;
  }
  kinds() { return [...this.table.keys()].sort(); }
  async capabilities() { return Promise.all(this.kinds().map(k => this.table.get(k).capability())); }
}

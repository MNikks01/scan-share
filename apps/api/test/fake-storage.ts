import { type Storage, TooLarge } from "../src/lib/storage.js";

/** An in-memory store with the same contract as S3Storage. `fail` makes the next calls throw, to test outages. */
export class MemoryStorage implements Storage {
  readonly objects = new Map<string, Buffer>();
  fail = 0;

  private check() {
    if (this.fail > 0) {
      this.fail--;
      throw new Error("storage unavailable");
    }
  }
  uploadUrl(key: string) {
    return Promise.resolve(`https://storage.test/${key}?X-Amz-Signature=put`);
  }
  downloadUrl(key: string) {
    return Promise.resolve(`https://storage.test/${key}?X-Amz-Signature=get`);
  }
  size(key: string) {
    this.check();
    return Promise.resolve(this.objects.get(key)?.length);
  }
  read(key: string, maxBytes: number) {
    this.check();
    const o = this.objects.get(key);
    if (!o) return Promise.reject(new Error(`no object ${key}`));
    if (o.length > maxBytes) return Promise.reject(new TooLarge(`object is ${o.length} bytes; the limit is ${maxBytes}`));
    return Promise.resolve(o);
  }
  write(key: string, body: Buffer) {
    this.check();
    this.objects.set(key, body);
    return Promise.resolve();
  }
  removePrefix(prefix: string) {
    this.check();
    for (const k of [...this.objects.keys()]) if (k.startsWith(prefix)) this.objects.delete(k);
    return Promise.resolve();
  }
  ping() {
    this.check();
    return Promise.resolve();
  }
}

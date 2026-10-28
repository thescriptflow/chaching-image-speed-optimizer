import type { MediaGateway, MediaLayout, ReadyFile } from "./media-gateway.server";

/** In-memory MediaGateway used by unit tests. */
export class FakeMediaGateway implements MediaGateway {
  productMedia: string[];
  variants: Array<{ variantId: string; mediaId: string | null }>;
  files = new Map<string, { filename: string; alt: string; size: number }>();
  uploads: Array<{ filename: string; mimeType: string; size: number }> = [];
  calls: string[] = [];
  failAt: string | null = null;
  readyOverride: Partial<ReadyFile> | null = null;
  private seq = 100;

  constructor(
    media: string[],
    variants: Array<{ variantId: string; mediaId: string | null }> = [],
  ) {
    this.productMedia = [...media];
    this.variants = variants.map((v) => ({ ...v }));
  }

  private step(name: string) {
    this.calls.push(name);
    if (this.failAt === name) throw new Error(`boom:${name}`);
  }

  async uploadImage(a: { filename: string; mimeType: string; data: Buffer }) {
    this.step("upload");
    this.uploads.push({ filename: a.filename, mimeType: a.mimeType, size: a.data.length });
    return `https://staged/${a.filename}?size=${a.data.length}`;
  }
  async createImageFile(a: { resourceUrl: string; filename: string; alt: string }) {
    this.step("create");
    const id = `gid://shopify/MediaImage/${this.seq++}`;
    const size = Number(new URL(a.resourceUrl).searchParams.get("size"));
    this.files.set(id, { filename: a.filename, alt: a.alt, size });
    return id;
  }
  async waitUntilReady(id: string): Promise<ReadyFile> {
    this.step("ready");
    const f = this.files.get(id)!;
    return { id, url: `https://cdn/${f.filename}`, width: null, height: null, fileSize: f.size, ...this.readyOverride };
  }
  async attachToProduct(id: string) {
    this.step("attach");
    this.productMedia.push(id);
  }
  async detachFromProduct(id: string) {
    this.step(`detach:${id}`);
    this.productMedia = this.productMedia.filter((m) => m !== id);
    for (const v of this.variants) if (v.mediaId === id) v.mediaId = null;
  }
  async getLayout(): Promise<MediaLayout> {
    return { mediaIds: [...this.productMedia], variants: this.variants.map((v) => ({ ...v })) };
  }
  async moveMedia(_p: string, id: string, pos: number) {
    this.step("move");
    this.productMedia = this.productMedia.filter((m) => m !== id);
    this.productMedia.splice(pos, 0, id);
  }
  async replaceVariantMedia(a: { variantId: string; fromMediaId: string | null; toMediaId: string }) {
    this.step("variant");
    const v = this.variants.find((x) => x.variantId === a.variantId)!;
    v.mediaId = a.toMediaId;
  }
  async setAlt(id: string, alt: string) {
    this.step("alt");
    const f = this.files.get(id);
    if (f) f.alt = alt;
  }
}

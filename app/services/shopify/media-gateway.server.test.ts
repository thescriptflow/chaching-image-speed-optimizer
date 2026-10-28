import { describe, expect, it } from "vitest";
import type { AdminClient } from "./graphql";
import { GraphqlMediaGateway } from "./media-gateway.server";

function scripted(responses: unknown[]) {
  const calls: Array<{ query: string; variables?: Record<string, unknown> }> = [];
  const admin: AdminClient = {
    graphql: async (query, options) => {
      calls.push({ query, variables: options?.variables });
      return { json: async () => responses.shift() };
    },
  };
  return { admin, calls };
}

describe("GraphqlMediaGateway", () => {
  it("stages the upload and posts parameters before the file", async () => {
    const { admin, calls } = scripted([
      {
        data: {
          stagedUploadsCreate: {
            stagedTargets: [
              {
                url: "https://storage.example/upload",
                resourceUrl: "https://storage.example/resource/1",
                parameters: [
                  { name: "key", value: "k1" },
                  { name: "policy", value: "p1" },
                ],
              },
            ],
            userErrors: [],
          },
        },
      },
    ]);
    let posted: FormData | undefined;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      posted = init.body as FormData;
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    const gw = new GraphqlMediaGateway(admin, { fetchImpl });
    const url = await gw.uploadImage({ filename: "a.webp", mimeType: "image/webp", data: Buffer.from("abc") });
    expect(url).toBe("https://storage.example/resource/1");
    expect(calls[0].variables).toMatchObject({
      input: [{ filename: "a.webp", mimeType: "image/webp", resource: "IMAGE", httpMethod: "POST", fileSize: "3" }],
    });
    expect([...posted!.keys()]).toEqual(["key", "policy", "file"]);
  });

  it("fails when the storage upload is rejected", async () => {
    const { admin } = scripted([
      { data: { stagedUploadsCreate: { stagedTargets: [{ url: "u", resourceUrl: "r", parameters: [] }], userErrors: [] } } },
    ]);
    const fetchImpl = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
    const gw = new GraphqlMediaGateway(admin, { fetchImpl });
    await expect(gw.uploadImage({ filename: "a.webp", mimeType: "image/webp", data: Buffer.from("x") })).rejects.toThrow(/403/);
  });

  it("polls until READY and returns size info", async () => {
    const processing = { data: { node: { id: "f", fileStatus: "PROCESSING", image: null } } };
    const ready = {
      data: {
        node: { id: "f", fileStatus: "READY", image: { url: "https://cdn/x.webp", width: 10, height: 20 }, originalSource: { fileSize: 99 } },
      },
    };
    const { admin, calls } = scripted([processing, processing, ready]);
    const gw = new GraphqlMediaGateway(admin, { sleep: async () => undefined });
    expect(await gw.waitUntilReady("f")).toEqual({ id: "f", url: "https://cdn/x.webp", width: 10, height: 20, fileSize: 99 });
    expect(calls).toHaveLength(3);
  });

  it("throws on FAILED and on timeout", async () => {
    const failed = scripted([{ data: { node: { id: "f", fileStatus: "FAILED", fileErrors: [{ message: "bad image" }] } } }]);
    await expect(new GraphqlMediaGateway(failed.admin).waitUntilReady("f")).rejects.toThrow(/bad image/);

    const stuck = { data: { node: { id: "f", fileStatus: "PROCESSING" } } };
    const t = scripted([stuck, stuck, stuck]);
    await expect(
      new GraphqlMediaGateway(t.admin, { sleep: async () => undefined, readyAttempts: 3 }).waitUntilReady("f"),
    ).rejects.toThrow(/Timed out/);
  });

  it("surfaces userErrors from fileCreate", async () => {
    const { admin } = scripted([
      { data: { fileCreate: { files: null, userErrors: [{ message: "Invalid image source url" }] } } },
    ]);
    await expect(
      new GraphqlMediaGateway(admin).createImageFile({ resourceUrl: "x", filename: "a.webp", alt: "" }),
    ).rejects.toThrow(/Invalid image source/);
  });
});

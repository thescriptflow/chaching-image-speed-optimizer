import { useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { BrandHeader } from "../components/BrandHeader";
import { parseSettingsForm } from "../lib/settings";
import { previewTemplates, TEMPLATE_VARIABLES } from "../lib/templates";
import { authenticate } from "../shopify.server";
import { getSettings, saveSettings } from "../services/store.server";
import { envPsiKey } from "../services/speed-report.server";
import { envGeminiKey, envOpenAiKey } from "../services/ai-alt.server";
import { AI_ALT_CREDITS, GEMINI_KEY_URL, OPENAI_KEY_URL } from "../lib/ai-alt";
import { maskKey, PSI_KEY_URL } from "../lib/pagespeed";
import db from "../db.server";
import { ensureProductWebhooks } from "../services/shopify/webhook-fallback.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const s = await getSettings(session.shop);
  return {
    quality: s.quality,
    lossless: s.lossless,
    autoOptimize: s.autoOptimize,
    applyAltText: s.applyAltText,
    applyFilename: s.applyFilename,
    altTemplate: s.altTemplate,
    filenameTemplate: s.filenameTemplate,
    minBytes: s.minBytes,
    maxDimension: s.maxDimension,
    psiKeyMasked: s.pagespeedApiKey ? maskKey(s.pagespeedApiKey) : "",
    psiEnvKey: !!envPsiKey(),
    aiKeyMasked: s.openaiApiKey ? maskKey(s.openaiApiKey) : "",
    aiEnvKey: !!envOpenAiKey(),
    gemKeyMasked: s.geminiApiKey ? maskKey(s.geminiApiKey) : "",
    gemEnvKey: !!envGeminiKey(),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const form = await request.formData();
  if (form.get("intent") === "geminiKey") {
    const key = String(form.get("geminiApiKey") ?? "").trim();
    const clear = form.get("clear") === "1";
    if (!clear && !/^[A-Za-z0-9_-]{20,80}$/.test(key)) {
      return { ok: false as const, psi: "gem" as string, errors: { geminiApiKey: "That doesn't look like a Gemini API key (it usually starts with AIza)." } as Record<string, string> };
    }
    await getSettings(session.shop);
    await db.shopSettings.update({ where: { shop: session.shop }, data: { geminiApiKey: clear ? "" : key } });
    console.log(`[settings] ${session.shop} Gemini key ${clear ? "removed" : "saved"}`);
    return { ok: true as const, psi: "gem" as string, errors: {} as Record<string, string> };
  }
  if (form.get("intent") === "aiKey") {
    const key = String(form.get("openaiApiKey") ?? "").trim();
    const clear = form.get("clear") === "1";
    if (!clear && !/^sk-[A-Za-z0-9_-]{20,}$/.test(key)) {
      return { ok: false as const, psi: "ai" as string, errors: { openaiApiKey: "That doesn't look like an OpenAI secret key (it starts with sk-)." } as Record<string, string> };
    }
    await getSettings(session.shop);
    await db.shopSettings.update({ where: { shop: session.shop }, data: { openaiApiKey: clear ? "" : key } });
    console.log(`[settings] ${session.shop} OpenAI key ${clear ? "removed" : "saved"}`);
    return { ok: true as const, psi: "ai" as string, errors: {} as Record<string, string> };
  }
  if (form.get("intent") === "psiKey") {
    const key = String(form.get("pagespeedApiKey") ?? "").trim();
    const clear = form.get("clear") === "1";
    if (!clear && !/^[A-Za-z0-9_-]{20,60}$/.test(key)) {
      return { ok: false as const, psi: "psi" as string, errors: { pagespeedApiKey: "That doesn't look like a Google API key (it usually starts with AIza and is 39 characters)." } as Record<string, string> };
    }
    await getSettings(session.shop);
    await db.shopSettings.update({ where: { shop: session.shop }, data: { pagespeedApiKey: clear ? "" : key, pagespeedLimitedAt: null } });
    console.log(`[settings] ${session.shop} PageSpeed key ${clear ? "removed" : "saved"}`);
    return { ok: true as const, psi: "psi" as string, errors: {} as Record<string, string> };
  }
  console.log(`[settings] save request from ${session.shop}: fields=${[...form.keys()].join(",")} autoOptimize=${form.get("autoOptimize")}`);
  const parsed = parseSettingsForm(form);
  if (!parsed.ok) console.log(`[settings] validation failed: ${JSON.stringify(parsed.errors)}`);
  if (!parsed.ok) return { ok: false as const, errors: parsed.errors };
  await saveSettings(session.shop, parsed.value);
  console.log(`[settings] ${session.shop} saved: autoOptimize=${parsed.value.autoOptimize}`);
  if (parsed.value.autoOptimize) {
    await ensureProductWebhooks(admin, session.shop).catch((err) =>
      console.warn("[auto-optimize] could not ensure product webhooks:", err),
    );
  }
  return { ok: true as const, errors: {} as Record<string, string> };
};

export default function Settings() {
  const s = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const psiResult = actionData && "psi" in actionData && actionData.psi === "psi" ? actionData : undefined;
  const gemResult = actionData && "psi" in actionData && actionData.psi === "gem" ? actionData : undefined;
  const aiResult = actionData && "psi" in actionData && actionData.psi === "ai" ? actionData : undefined;
  const result = actionData && !("psi" in actionData) ? actionData : undefined;
  const navigation = useNavigation();
  const saving = navigation.state === "submitting";
  const errors = result?.errors ?? {};

  const [quality, setQuality] = useState(String(s.quality));
  const [altTemplate, setAltTemplate] = useState(s.altTemplate);
  const [filenameTemplate, setFilenameTemplate] = useState(s.filenameTemplate);

  const [sample] = previewTemplates(
    [
      {
        product_title: "Classic Ceramic Mug",
        vendor: "Northwind",
        product_type: "Kitchen",
        index: 1,
        currentAlt: "",
        currentFilename: "IMG_4021.JPG",
      },
    ],
    { altTemplate, filenameTemplate },
  );

  return (
    <s-page heading="Settings">
      <BrandHeader subtitle="Defaults used every time you optimize." />
      {result?.ok && (
        <s-banner tone="success" heading="Settings saved" dismissible />
      )}
      <Form method="post">
        <s-stack direction="block" gap="base">
          <s-section heading="Compression">
            <s-stack direction="block" gap="base">
              <s-number-field
                label="WebP quality (1-100)"
                name="quality"
                value={quality}
                min={1}
                max={100}
                step={1}
                details="80 is a good balance. Lower values make smaller files."
                error={errors.quality}
                onInput={(e) => setQuality(e.currentTarget.value)}
              />
              <s-switch
              value="on"
                label="Lossless WebP"
                name="lossless"
                details="Larger files, pixel-perfect. Ignores the quality value."
                defaultChecked={s.lossless}
              />
              <s-number-field
                label="Skip images smaller than (bytes)"
                name="minBytes"
                value={String(s.minBytes)}
                min={0}
                step={1024}
                details="Tiny images rarely benefit from conversion."
                error={errors.minBytes}
              />
              <s-number-field
                label="Maximum image size in pixels (0 = never resize)"
                name="maxDimension"
                value={String(s.maxDimension)}
                min={0}
                step={100}
                error={errors.maxDimension}
              />
            </s-stack>
          </s-section>

          <s-section heading="Alt text and filenames">
            <s-stack direction="block" gap="base">
              <s-paragraph>
                Variables: {TEMPLATE_VARIABLES.map((v) => `{${v}}`).join(", ")}.
              </s-paragraph>
              <s-switch
              value="on"
                label="Rewrite alt text when optimizing"
                name="applyAltText"
                defaultChecked={s.applyAltText}
              />
              <s-text-field
                label="Alt text template"
                name="altTemplate"
                value={altTemplate}
                error={errors.altTemplate}
                onInput={(e) => setAltTemplate(e.currentTarget.value)}
              />
              <s-switch
              value="on"
                label="Rename files when optimizing"
                name="applyFilename"
                defaultChecked={s.applyFilename}
              />
              <s-text-field
                label="Filename template"
                name="filenameTemplate"
                value={filenameTemplate}
                error={errors.filenameTemplate}
                details="Converted to a lowercase, hyphenated name. The .webp extension is added for you."
                onInput={(e) => setFilenameTemplate(e.currentTarget.value)}
              />
              <s-box padding="base" borderWidth="base" borderRadius="base" background="subdued">
                <s-stack direction="block" gap="small">
                  <s-text color="subdued">Preview for “Classic Ceramic Mug” by Northwind</s-text>
                  <s-text>Alt text: {sample.newAlt || "(empty)"}</s-text>
                  <s-text>Filename: {sample.newFilename}</s-text>
                </s-stack>
              </s-box>
            </s-stack>
          </s-section>

          <s-section heading="Automation">
            <s-switch
              value="on"
              label="Auto-optimize new images"
              name="autoOptimize"
              details="When a product is created or updated, its new images are compressed to WebP automatically (1 credit each, backed up first, using your templates)."
              defaultChecked={s.autoOptimize}
            />
          </s-section>

          <s-button type="submit" variant="primary" {...(saving ? { loading: true } : {})}>
            Save settings
          </s-button>
        </s-stack>
      </Form>

      <s-section heading="PageSpeed API key (for the Speed report)">
        <Form method="post">
          <input type="hidden" name="intent" value="psiKey" />
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Google limits speed tests made without a key. Get a free key on{" "}
              <s-link href={PSI_KEY_URL} target="_blank">Google's PageSpeed Insights "Get started" page</s-link> (click
              {" "}<s-text type="strong">Get a Key</s-text>), then paste it here. Stored for this store only.
            </s-paragraph>
            <s-text color="subdued">
              {s.psiKeyMasked
                ? `Current key: ${s.psiKeyMasked}`
                : s.psiEnvKey
                  ? "Using the app's built-in key. Paste your own to override it."
                  : "No key set."}
            </s-text>
            <s-text-field
              label="API key"
              name="pagespeedApiKey"
              placeholder="AIza..."
              autocomplete="off"
              {...(psiResult?.errors?.pagespeedApiKey ? { error: psiResult.errors.pagespeedApiKey } : {})}
            />
            {psiResult?.ok && <s-banner tone="success"><s-paragraph>PageSpeed key saved.</s-paragraph></s-banner>}
            <s-stack direction="inline" gap="base">
              <s-button type="submit" variant="primary">Save key</s-button>
            </s-stack>
          </s-stack>
        </Form>
        {s.psiKeyMasked && (
          <Form method="post">
            <input type="hidden" name="intent" value="psiKey" />
            <input type="hidden" name="clear" value="1" />
            <s-button type="submit" variant="secondary" tone="critical">Remove key</s-button>
          </Form>
        )}
      </s-section>

      <s-section heading="Gemini API key (for AI alt text, free)">
        <Form method="post">
          <input type="hidden" name="intent" value="geminiKey" />
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Google Gemini looks at each product photo and writes alt text ({AI_ALT_CREDITS} app credit per image). Google's free tier
              costs nothing. Get a key at <s-link href={GEMINI_KEY_URL} target="_blank">aistudio.google.com/apikey</s-link> (click{" "}
              <s-text type="strong">Create API key</s-text>), then paste it here. Used before OpenAI when both are set.
            </s-paragraph>
            <s-text color="subdued">
              {s.gemKeyMasked
                ? `Current key: ${s.gemKeyMasked}`
                : s.gemEnvKey
                  ? "Using the app's built-in key. Paste your own to override it."
                  : "No key set."}
            </s-text>
            <s-text-field
              label="Gemini API key"
              name="geminiApiKey"
              placeholder="AIza..."
              autocomplete="off"
              {...(gemResult?.errors?.geminiApiKey ? { error: gemResult.errors.geminiApiKey } : {})}
            />
            {gemResult?.ok && <s-banner tone="success"><s-paragraph>Gemini key saved.</s-paragraph></s-banner>}
            <s-button type="submit" variant="primary">Save key</s-button>
          </s-stack>
        </Form>
        {s.gemKeyMasked && (
          <Form method="post">
            <input type="hidden" name="intent" value="geminiKey" />
            <input type="hidden" name="clear" value="1" />
            <s-button type="submit" variant="secondary" tone="critical">Remove key</s-button>
          </Form>
        )}
      </s-section>

      <s-section heading="OpenAI API key (optional, paid)">
        <Form method="post">
          <input type="hidden" name="intent" value="aiKey" />
          <s-stack direction="block" gap="base">
            <s-paragraph>
              With a key, the Speed report can write alt text by looking at each photo ({AI_ALT_CREDITS} credit per image). Create a
              key at <s-link href={OPENAI_KEY_URL} target="_blank">platform.openai.com/api-keys</s-link> (click{" "}
              <s-text type="strong">Create new secret key</s-text>). OpenAI bills your OpenAI account separately (well under 1 cent per image with gpt-4o-mini).
              Only used when no Gemini key is set. Without any key, alt text suggestions use your template.
            </s-paragraph>
            <s-text color="subdued">
              {s.aiKeyMasked
                ? `Current key: ${s.aiKeyMasked}`
                : s.aiEnvKey
                  ? "Using the app's built-in key. Paste your own to override it."
                  : "No key set."}
            </s-text>
            <s-text-field
              label="OpenAI API key"
              name="openaiApiKey"
              placeholder="sk-..."
              autocomplete="off"
              {...(aiResult?.errors?.openaiApiKey ? { error: aiResult.errors.openaiApiKey } : {})}
            />
            {aiResult?.ok && <s-banner tone="success"><s-paragraph>OpenAI key saved.</s-paragraph></s-banner>}
            <s-button type="submit" variant="primary">Save key</s-button>
          </s-stack>
        </Form>
        {s.aiKeyMasked && (
          <Form method="post">
            <input type="hidden" name="intent" value="aiKey" />
            <input type="hidden" name="clear" value="1" />
            <s-button type="submit" variant="secondary" tone="critical">Remove key</s-button>
          </Form>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};

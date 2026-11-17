// app/routes/app.settings.tsx
import { useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { BrandHeader } from "../components/BrandHeader";
import { parseSettingsForm } from "../lib/settings";
import { previewTemplates, TEMPLATE_VARIABLES } from "../lib/templates";
import { authenticate } from "../shopify.server";
import { getSettings, saveSettings } from "../services/store.server";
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
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const form = await request.formData();

  console.log(
    `[settings] save request from ${session.shop}: fields=${[...form.keys()].join(",")} autoOptimize=${form.get("autoOptimize")}`
  );
  const parsed = parseSettingsForm(form);
  if (!parsed.ok) {
    console.log(`[settings] validation failed: ${JSON.stringify(parsed.errors)}`);
    return { ok: false as const, errors: parsed.errors };
  }

  await saveSettings(session.shop, parsed.value);
  console.log(`[settings] ${session.shop} saved: autoOptimize=${parsed.value.autoOptimize}`);

  if (parsed.value.autoOptimize) {
    await ensureProductWebhooks(admin, session.shop).catch((err) =>
      console.warn("[auto-optimize] could not ensure product webhooks:", err)
    );
  }

  return { ok: true as const, errors: {} as Record<string, string> };
};

export default function Settings() {
  const s = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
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
    { altTemplate, filenameTemplate }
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
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
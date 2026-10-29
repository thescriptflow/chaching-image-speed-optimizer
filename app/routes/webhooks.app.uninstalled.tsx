import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getBackupDriver } from "../services/backup/index.server";
import { eraseShopData } from "../services/shop-data.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  // Verifies the HMAC signature; responds 401 when it is invalid.
  const { shop, topic } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Webhooks can be delivered more than once and after the data is gone; the
  // cleanup is idempotent. Backups are removed together with the shop's data.
  await eraseShopData(db, getBackupDriver(), shop, { keepBilling: true });

  return new Response();
};

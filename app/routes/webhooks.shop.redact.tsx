import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { getBackupDriver } from "../services/backup/index.server";
import { eraseShopData } from "../services/shop-data.server";

/** Mandatory compliance webhook: erase all data for the shop 48h after uninstall. */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);
  await eraseShopData(db, getBackupDriver(), shop);

  return new Response();
};

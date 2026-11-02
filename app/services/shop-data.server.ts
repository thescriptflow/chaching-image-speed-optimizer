import { shopPrefix } from "./backup/keys";
import type { BackupDriver } from "./backup/types";

/** Structural subset of PrismaClient so the cleanup can be unit tested. */
interface DeleteMany {
  deleteMany(args: { where: { shop: string } }): Promise<{ count: number }>;
}
export interface ShopDataDb {
  backup: DeleteMany;
  imageRecord: DeleteMany;
  job: DeleteMany;
  creditLedger: DeleteMany;
  purchase: DeleteMany;
  shopSettings: DeleteMany;
  session: DeleteMany;
}

/**
 * Erase everything we hold for a shop: backups in storage, DB rows and
 * sessions. Idempotent: webhooks can be delivered more than once.
 */
export async function eraseShopData(
  db: ShopDataDb,
  driver: BackupDriver,
  shop: string,
  options: { keepBilling?: boolean } = {},
): Promise<void> {
  // Storage first: if it throws, the webhook is retried and the DB rows (which
  // reference the keys) are still there.
  await driver.deletePrefix(shopPrefix(shop));
  await db.backup.deleteMany({ where: { shop } });
  await db.imageRecord.deleteMany({ where: { shop } });
  await db.job.deleteMany({ where: { shop } });
  // On uninstall we keep the credit ledger and purchases so paid credits
  // survive a reinstall; shop/redact (48h after uninstall) erases them.
  if (!options.keepBilling) {
    await db.creditLedger.deleteMany({ where: { shop } });
    await db.purchase.deleteMany({ where: { shop } });
  }
  await db.shopSettings.deleteMany({ where: { shop } });
  await db.session.deleteMany({ where: { shop } });
}

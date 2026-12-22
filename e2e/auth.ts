import { expect, type Page } from "@playwright/test";
import { deriveKeys, newSalt } from "../shared/crypto/kdf";
import { toB64url } from "../shared/crypto/bytes";
import { createAccountKeys } from "../shared/crypto/keys";
import { KDF, type RegisterV2Body } from "../shared/types/authV2";

export const PASSWORD = "correct-Horse-9-battery";

/** A login v2 register body, built the way the browser builds it (so API-made accounts can also sign in through the UI). */
export async function registerBody(
  username: string,
  displayName: string,
  password = PASSWORD,
): Promise<RegisterV2Body> {
  const salt = toB64url(newSalt());
  const { authKey, wrapKey } = await deriveKeys(password, salt, {
    m: KDF.memoryKiB,
    t: KDF.passes,
    p: KDF.parallelism,
  });
  const made = await createAccountKeys(wrapKey);
  return { username, displayName, authKey, salt, keys: made.bundle };
}

/** After "Create account": confirm the recovery key was saved and continue into the app. */
export async function finishSignup(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "Save your recovery key" })).toBeVisible();
  await page.getByRole("checkbox", { name: /I saved my recovery key/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
}

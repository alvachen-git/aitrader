import { expect, type Page } from '@playwright/test';

export async function selectMarket(page: Page, coin: string) {
  await page.getByTestId('market-selector').click();
  await page.getByRole('dialog').locator(`[data-market="${coin}"]`).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('market-selector')).toContainText(coin.replace('xyz:', ''));
}

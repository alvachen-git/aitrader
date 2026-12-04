import { test, expect, type Page } from '@playwright/test';
import { tradingNetwork } from '../helpers/trading';
import { mockSigningExtension } from '../helpers/signing';
async function setup(page: Page) {
  const wire = await tradingNetwork(page);
  await mockSigningExtension(page);
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  await page.getByRole('button', { name: '啟用測試網交易', exact: true }).click();
  await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
  return wire;
}
async function review(page: Page) {
  await page.getByLabel('Limit price', { exact: true }).fill('59000');
  await page.getByLabel('Size', { exact: true }).fill('0.0002');
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-preview')).toBeVisible();
}
test.use({
  video: { mode: 'on', size: { width: 1440, height: 950 } },
  viewport: { width: 1440, height: 950 },
});
test('slow submission and cancellation remain readable and interactive', async ({ page }, info) => {
  const wire = await setup(page);
  wire.infoDelayMs = 200;
  // Stay safely beyond the 3s hint threshold and its 1s display timer.
  wire.exchangeDelayMs = 6000;
  await review(page);
  await page.getByRole('button', { name: '確認送出測試網訂單', exact: true }).click();
  await page.getByLabel('Size', { exact: true }).fill('0.0003');
  await expect(page.getByTestId('operation-feedback')).toContainText('仍在處理');
  const imageDir = process.env.STOCKPERP_QA_IMAGES ?? 'output/playwright/responsiveness-v1';
  await page.screenshot({ path: `${imageDir}/slow-submit.png` });
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'open');
  await page.getByRole('button', { name: '撤銷此單', exact: true }).click();
  await page.getByRole('button', { name: '15分', exact: true }).click();
  await expect(page.getByTestId('operation-feedback')).toContainText('仍在處理');
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute('data-phase', 'canceled');
  const video = page.video()!;
  await page.close();
  await video.saveAs(`${imageDir}/slow-actions.webm`);
  await info.attach('slow-actions', {
    path: `${imageDir}/slow-actions.webm`,
    contentType: 'video/webm',
  });
});

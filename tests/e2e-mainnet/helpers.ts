import { expect, type Page } from '@playwright/test';
import { mockSigningExtension } from '../helpers/signing';
export async function connect(page: Page, authorize = false) {
  await mockSigningExtension(page);
  await page.goto('/trade');
  await page.getByRole('button', { name: '開啟帳戶面板', exact: true }).click();
  await page.getByTestId('wallet-option-binance-injected').click();
  if (authorize) {
    await page.getByRole('button', { name: '啟用主網交易', exact: true }).click();
    await expect(page.getByTestId('trade-session')).toContainText('會話可用至');
  } else {
    await page.getByRole('button', { name: '關閉帳戶面板', exact: true }).click();
  }
  await expect(page.getByRole('button', { name: '更新帳戶 / 查詢恢復' })).toBeEnabled({
    timeout: 15000,
  });
}
export async function review(page: Page, price = '58000', size = '0.0002') {
  await page.getByLabel('Limit price', { exact: true }).fill(price);
  await page.getByLabel('Size', { exact: true }).fill(size);
  await page.getByRole('button', { name: '核對並預覽', exact: true }).click();
  await expect(page.getByTestId('trade-preview')).toBeVisible();
}
export async function submit(page: Page) {
  await page.getByRole('button', { name: '確認送出主網訂單', exact: true }).click();
  await expect(page.getByTestId('operation-feedback')).toHaveAttribute(
    'data-phase',
    /^(open|partially_filled|filled|canceled|rejected|failed|confirming)$/,
  );
}
export async function reviewBatch(page: Page, count: number) {
  await page.getByRole('button', { name: '批量下單', exact: true }).click();
  await page.getByText('貼上多筆訂單', { exact: true }).click();
  await page
    .getByLabel('Batch paste', { exact: true })
    .fill(Array.from({ length: count }, () => 'buy,58000,0.0002').join('\n'));
  await page.getByRole('button', { name: '套用訂單', exact: true }).click();
  await page.getByRole('button', { name: '預覽整批', exact: true }).click();
  await expect(page.getByTestId('batch-review')).toContainText(`${count} 筆`);
}

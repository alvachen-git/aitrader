import { EXECUTION_PROFILE } from '@stockperp/execution-profile';
export const isMainnet = EXECUTION_PROFILE.network === 'mainnet';
export const isPreviewBuild = EXECUTION_PROFILE.mode === 'preview';
const mainnetCopy: Record<string, string> = {
  '僅限測試網，不是轉帳授權。本站每單上限 100 測試 USD。':
    '僅限主網交易，不是轉帳授權。本站開倉每單上限 100 USD；減倉不受開倉金額上限限制。',
  'Testnet only, not a transfer approval. This app limits each order to 100 test USD.':
    'Mainnet trading only, not a transfer approval. Opening orders are capped at 100 USD; reductions have no opening notional cap.',
  'This test also requires reductions of at least 10 USD. Manage smaller residuals on the official testnet.':
    'Reductions below 10 USD are not supported here yet. Manage smaller residual positions on the official site.',
  '測試網可用資金不足。本頁按限價與標記價中較高者，預留整筆金額與費用。請先核對測試 USDC，再更新帳戶；主網餘額不能用於此頁。':
    '可用資金不足。本站按限價與標記價中較高者預留整筆金額及費用，請核對帳戶資金與佔用。',
  'Insufficient test funds. This page reserves the full amount at the higher of limit and mark, plus fees. Check your test USDC, then refresh the account; mainnet funds cannot be used here.':
    'Insufficient funds. This app reserves the full amount at the higher of limit and mark, plus fees. Check account funds and margin usage.',
  '此 DEX 可提取額為 0，未通過本站的新開倉資金條件。這不代表你的主網沒有資金。若已有測試幣，請到官方測試網核對資金所在帳戶與佔用情況。':
    '此 DEX 可提取額為 0，未通過本站的新開倉條件。請到官方頁面核對資金所在帳戶與佔用；這不是全帳戶資產總額。',
  'This DEX reports zero withdrawable funds, below this page’s requirement for new positions. This does not mean your mainnet balance is zero. If you already have test funds, check their account and margin usage on the official testnet.':
    'This DEX reports zero withdrawable funds. Check their account and margin usage on the official site; this is not your total account equity.',
  'Spot 未佔用 USDC 為 0，暫未通過本站的新開倉資金條件。已有測試幣時，請先核對佔用情況；不必重複領取。':
    'Spot 未佔用 USDC 為 0，請先核對帳戶資金與佔用。',
  '測試網標記價與預言機價格偏離超過 20%，暫停新開倉。這不是正式股票行情。':
    '標記價與預言機價格偏離超過 20%，暫停新開倉。',
  'Testnet mark and oracle differ by over 20%. Opening is paused. These are not live equity quotes.':
    'Mark and oracle differ by over 20%. Opening is paused.',
  '股票新開倉需通過雙邊報價、價格偏離、持倉上限、保證金模式與資金檢查；預覽及提交前均會重新核對。測試網報價可能與真實股票行情差異很大。':
    '股票永續新開倉需通過報價、價格偏離、持倉上限、保證金模式與資金檢查。永續合約報價不等於股票現貨報價。',
  'Stock opening requires two-sided quotes, price, open-interest, margin and funds checks at preview and submission. Testnet prices may differ greatly from real equities.':
    'Stock perpetual opening requires quote, price, open-interest, margin and funds checks. Perpetual prices are not spot equity quotes.',
  '僅使用測試 USDC。': '真實 USDC · 不收 Builder 附加費',
  'Test USDC only.': 'Real USDC · No builder surcharge',
  資金來源與測試幣: '資金來源',
  'Funds & test tokens': 'Funds source',
  'Test order notional is limited to 100 USD. Reduce the size.':
    'Opening order notional is limited to 100 USD. Reduce the size.',
};
/** All ordinary network labels flow through this function; funding instructions have explicit copies. */
export function networkText(text: string): string {
  if (!isMainnet) return text;
  return (mainnetCopy[text] ?? text)
    .replaceAll('StockPerpTest', 'StockPerpMain')
    .replaceAll('測試網', '主網')
    .replaceAll('測試 USDC', 'USDC')
    .replaceAll('測試 USD', 'USD')
    .replaceAll('測試幣', 'USDC')
    .replaceAll('每單測試名義額', '每筆開倉名義額')
    .replaceAll('TESTNET', 'MAINNET')
    .replaceAll('Testnet', 'Mainnet')
    .replaceAll('testnet', 'mainnet')
    .replaceAll('test USDC', 'USDC')
    .replaceAll('test USD', 'USD')
    .replaceAll('test funds', 'funds')
    .replaceAll('2–100', `2–${EXECUTION_PROFILE.maxBatchOrders}`);
}
export function translate(language: 'zh' | 'en', zh: string, en: string) {
  return networkText(language === 'zh' ? zh : en);
}

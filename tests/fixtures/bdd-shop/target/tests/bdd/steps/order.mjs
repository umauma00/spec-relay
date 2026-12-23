import { Given, When, Then, expect, at, adapter, outside } from '../support.mjs';

const yen = (text) => Number(String(text).replace(/,/g, ''));

Given(/^カートに単価 ([\d,]+) 円の「(.+)」が (\d+) 個入っている$/, async ({}, price, name, qty) => {
  await adapter.setCart([{ name, price: yen(price), qty: Number(qty) }]);
});
Given(/^「(.+)」の在庫は (\d+) 個である$/, async ({}, name, left) => {
  await adapter.setStock({ [name]: Number(left) });
});
When('注文確認へ進む', async ({ page }) => {
  await page.goto(at('/cart.php'));
  await page.getByRole('button', { name: '注文確認へ' }).click();
});
When('注文を確定する', async ({ page }) => {
  await page.getByRole('button', { name: '注文を確定する' }).click();
});
Then(/^送料は (.+) と表示される$/, async ({ page, evidence }, shipping) => {
  // The old page shows it in a table row, the new one in a list: the value right after the label.
  await expect(page.locator(':is(th, dt):text-is("送料") + :is(td, dd)')).toHaveText(shipping);
  await evidence.shot(page, '注文確認の画面');
});
Then(/^「(.+)」と表示される$/, async ({ page }, text) => {
  await expect(page.getByText(text)).toBeVisible();
});
Then(/^注文が (\d+) 件、合計 ([\d,]+) 円で残る$/, async ({ evidence }, count, total) => {
  const orders = await adapter.orders();
  evidence.table('注文', ['注文番号', '合計', '状態'], orders.map((o) => [o.no, o.total.toLocaleString('en-US'), o.status]));
  expect(orders).toHaveLength(Number(count));
  expect(orders[0].no).toBe('A-000001');
  expect(orders[0].total).toBe(yen(total));
});
Then('確定後のカートは空である', async ({}) => {
  expect(await adapter.cart()).toHaveLength(0);
});
Then(/^倉庫に注文番号「(.+)」、合計 ([\d,]+) 円の出荷の依頼が (\d+) 件送られる$/, async ({}, order, total, count) => {
  const calls = await outside.calls('warehouse');
  const shipments = calls.filter((c) => c.method === 'POST' && c.path === '/shipments');
  expect(shipments).toHaveLength(Number(count));
  expect(JSON.parse(shipments[0].body)).toMatchObject({ order, total: yen(total) });
});
Then(/^会員に件名「(.+)」のメールが届く$/, async ({}, subject) => {
  const mails = await outside.mails('mail');
  expect(mails.map((m) => [m.to, m.subject])).toEqual([[['member@example.com'], subject]]);
  expect(mails[0].body).toBe('注文番号：A-000001\nお支払い金額：3,700円');
});

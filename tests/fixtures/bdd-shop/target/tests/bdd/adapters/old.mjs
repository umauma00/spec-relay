import fs from 'node:fs';
import path from 'node:path';

const dir = () => process.env.SHOP_OLD_DATA;
export default {
  async setCart(items) { fs.writeFileSync(path.join(dir(), 'cart.json'), JSON.stringify(items)); },
  async setStock(stock) { fs.writeFileSync(path.join(dir(), 'stock.json'), JSON.stringify(stock)); },
  // The data both systems must keep the same, for comparing their runs.
  async snapshot() { return { orders: await this.orders() }; },
  async orders() {
    const file = path.join(dir(), 'orders.csv');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => { const [no, total, status] = line.split(','); return { no, total: Number(total), status }; });
  },
};

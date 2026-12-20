import fs from 'node:fs';
import path from 'node:path';

const dir = () => process.env.SHOP_OLD_DATA;
export default {
  async setCart(items) { fs.writeFileSync(path.join(dir(), 'cart.json'), JSON.stringify(items)); },
  async setStock(stock) { fs.writeFileSync(path.join(dir(), 'stock.json'), JSON.stringify(stock)); },
  // The data both systems must keep the same, for comparing their runs.
  async snapshot() { return { orders: await this.orders(), cart: await this.cart() }; },
  async cart() {
    try {
      const cart = JSON.parse(fs.readFileSync(path.join(dir(), 'cart.json'), 'utf8'));
      if (!Array.isArray(cart)) throw new Error('cart.json must contain an array');
      return cart;
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  },
  async orders() {
    const file = path.join(dir(), 'orders.csv');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => { const [no, total, status] = line.split(','); return { no, total: Number(total), status }; });
  },
  // The date the shop believes it is (it reads clock.txt in its data folder), or now again.
  async setNow(date) {
    const f = path.join(process.env.SHOP_OLD_DATA, 'clock.txt');
    if (date) fs.writeFileSync(f, date.toISOString()); else fs.rmSync(f, { force: true });
  },
  // Signs in for the kit's step 「…」としてログインしている: the shop keeps its member in a cookie.
  async signIn({ context, user }) {
    await context.addCookies([{ name: 'member', value: encodeURIComponent(user), url: process.env.SPEC_RELAY_BASE_URL }]);
  },
};

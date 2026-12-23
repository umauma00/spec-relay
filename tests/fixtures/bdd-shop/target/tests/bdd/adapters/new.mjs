import fs from 'node:fs';
import path from 'node:path';

const file = () => path.join(process.env.SHOP_NEW_DATA, 'state.json');
const read = (forWrite = false) => {
  try {
    const state = JSON.parse(fs.readFileSync(file(), 'utf8'));
    if (!forWrite && (!Array.isArray(state.cart) || !Array.isArray(state.orders))) throw new Error('state.json must contain cart and orders arrays');
    return state;
  } catch (error) {
    if (forWrite || error.code === 'ENOENT') return { cart: [], stock: {}, orders: [] };
    throw error;
  }
};
const write = (change) => fs.writeFileSync(file(), JSON.stringify({ ...read(true), ...change }));
export default {
  async setCart(cart) { write({ cart }); },
  async setStock(stock) { write({ stock }); },
  async orders() { return read().orders; },
  async cart() { return read().cart; },
  async snapshot() {
    const { orders, cart } = read();
    return { orders, cart };
  },
  // The date the shop believes it is (it reads clock.txt in its data folder), or now again.
  async setNow(date) {
    const f = path.join(process.env.SHOP_NEW_DATA, 'clock.txt');
    if (date) fs.writeFileSync(f, date.toISOString()); else fs.rmSync(f, { force: true });
  },
  // Signs in for the kit's step 「…」としてログインしている: the shop keeps its member in a cookie.
  async signIn({ context, user }) {
    await context.addCookies([{ name: 'member', value: encodeURIComponent(user), url: process.env.SPEC_RELAY_BASE_URL }]);
  },
};

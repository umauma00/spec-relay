import fs from 'node:fs';
import path from 'node:path';

const file = () => path.join(process.env.SHOP_NEW_DATA, 'state.json');
const read = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return { cart: [], stock: {}, orders: [] }; } };
const write = (change) => fs.writeFileSync(file(), JSON.stringify({ ...read(), ...change }));
export default {
  async setCart(cart) { write({ cart }); },
  async setStock(stock) { write({ stock }); },
  async orders() { return read().orders; },
  async snapshot() { return { orders: read().orders }; },
};
